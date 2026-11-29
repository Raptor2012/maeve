import type {
  DesktopVoiceActivity,
  DesktopVoiceBridge,
  DesktopVoiceDelivery,
  DesktopVoiceState,
  DesktopVoiceThread,
  ProjectId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  findMaeveBrain,
  MAEVE_BRAIN_MODEL,
  MAEVE_BRAIN_TITLE,
  newMaeveBrainThreadId,
  steerEntries,
  steerMessage,
  steerNotices,
  steerStatusMap,
  type SteerEntry,
  type SteerThreadStatus,
} from "@t3tools/client-runtime/voice-input/steer";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useEffect, useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useStableCallback } from "../../hooks/useStableCallback";
import { composeDictatedPrompt } from "@t3tools/client-runtime/voice-input/dictatedPrompt";
import {
  dispatchVoiceDictation,
  focusedTextField,
  measureVoiceDock,
  ReplyOpenGate,
} from "../../lib/desktopVoice";
import { newMessageId } from "../../lib/utils";
import {
  useAssistantMessageText,
  useThreadShell,
  useThreadVisibleTurnItems,
  useVisibleThreadShells,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";

const MAX_THREADS = 40;
const DOCK_POLL_MS = 250;

function voiceBridge(): DesktopVoiceBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge?.voice;
}

/** Desktop voice: tells the orb which threads exist and what the agent says, and takes dictations. */
export function VoiceCoordinator() {
  const bridge = voiceBridge();
  return bridge ? <VoiceCoordinatorWithBridge bridge={bridge} /> : null;
}

function VoiceCoordinatorWithBridge({ bridge }: { bridge: DesktopVoiceBridge }) {
  const { routeThreadRef } = useHandleNewThread();
  const shells = useVisibleThreadShells();
  const routeShell = useThreadShell(routeThreadRef);
  const navigate = useNavigate();
  const [voiceState, setVoiceState] = useState<DesktopVoiceState | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the desktop voice engine's state, outside React
  useEffect(() => bridge.onState(setVoiceState), [bridge]);
  const live = voiceState?.live === true;

  const threads = [...shells]
    .filter((shell) => shell.archivedAt === null)
    .sort((a, b) =>
      (b.latestUserMessageAt ?? b.updatedAt).localeCompare(a.latestUserMessageAt ?? a.updatedAt),
    )
    .slice(0, MAX_THREADS)
    .map((shell): DesktopVoiceThread => ({
      environmentId: shell.environmentId,
      threadId: shell.id,
      title: shell.title,
    }));
  const active: DesktopVoiceThread | null =
    routeThreadRef && routeShell
      ? {
          environmentId: routeThreadRef.environmentId,
          threadId: routeThreadRef.threadId,
          title: routeShell.title,
        }
      : null;
  const threadsKey = JSON.stringify([threads, active]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the thread list to the desktop voice orb, outside React
  useEffect(() => {
    const [nextThreads, nextActive] = JSON.parse(threadsKey) as [
      DesktopVoiceThread[],
      DesktopVoiceThread | null,
    ];
    bridge.reportThreads(nextThreads, nextActive);
  }, [bridge, threadsKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks where the message box is on screen for the desktop orb window, which React does not render
  useEffect(() => {
    let last = "";
    const measure = () => {
      const dock = measureVoiceDock();
      const key = JSON.stringify(dock);
      if (key === last) return;
      last = key;
      bridge.reportDock(dock);
    };
    measure();
    const timer = window.setInterval(measure, DOCK_POLL_MS);
    return () => window.clearInterval(timer);
  }, [bridge]);

  const activity: DesktopVoiceActivity = routeShell
    ? routeShell.hasPendingApprovals
      ? "approval"
      : routeShell.hasPendingUserInput
        ? "input"
        : routeShell.runtime?.activeRunId
          ? "thinking"
          : ""
    : "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the desktop voice orb whether the agent is working or waiting
  useEffect(() => {
    if (routeThreadRef) bridge.reportActivity(routeThreadRef, activity);
  }, [bridge, routeThreadRef, activity]);

  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const createThread = useOrchestrationCommand(threadEnvironment.create, { reportFailure: false });
  const pinThread = useOrchestrationCommand(threadEnvironment.pin, { reportFailure: false });

  // Open composer if the thread is showing, otherwise that thread's saved draft.
  const writeComposer = (delivery: DesktopVoiceDelivery, text: string) => {
    const { environmentId, threadId, replaces } = delivery;
    const live = delivery.mode === "live";
    if (dispatchVoiceDictation({ environmentId, threadId, text, replaces, live }).handled) {
      return true;
    }
    const ref = { environmentId, threadId } as ScopedThreadRef;
    const store = useComposerDraftStore.getState();
    store.setPrompt(
      ref,
      composeDictatedPrompt(store.getComposerDraft(ref)?.prompt ?? "", text, replaces, live),
    );
    return false;
  };

  // Live words only ever go in the message box; a final dictation handles any other field.
  const placeLiveWords = (delivery: DesktopVoiceDelivery) => {
    const field = focusedTextField();
    if (field && field.closest("[data-chat-composer-form]") == null) return;
    writeComposer(delivery, delivery.text);
  };

  const placeDictation = (delivery: DesktopVoiceDelivery) => {
    const field = focusedTextField();
    const inComposer = field?.closest("[data-chat-composer-form]") != null;
    if (field && !inComposer && document.execCommand("insertText", false, delivery.text)) return;
    writeComposer(delivery, delivery.text);
  };

  // Sends straight to the thread, like any agent message: it never depends on the thread being
  // open, on what the composer holds, or on the window being visible.
  const sendDictation = async (delivery: DesktopVoiceDelivery) => {
    const shell = shells.find(
      (candidate) =>
        candidate.environmentId === delivery.environmentId && candidate.id === delivery.threadId,
    );
    if (!shell) throw new Error("That thread is no longer available.");
    const result = await startTurn({
      environmentId: shell.environmentId,
      input: {
        threadId: shell.id,
        message: { messageId: newMessageId(), role: "user", text: delivery.text, attachments: [] },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  };

  // Found by its id prefix, so desktop and mobile share one brain; the first message carries its role.
  const steerToBrain = async (delivery: DesktopVoiceDelivery) => {
    const environmentId = delivery.environmentId as ScopedThreadRef["environmentId"];
    const here = shells.filter((shell) => shell.environmentId === environmentId);
    const existing = findMaeveBrain(here);
    let threadId = existing?.id;
    if (!threadId) {
      const projectId =
        (routeShell?.environmentId === environmentId ? routeShell.projectId : undefined) ??
        here
          .filter((shell) => shell.archivedAt === null)
          .toSorted((a, b) =>
            (b.latestUserMessageAt ?? b.updatedAt).localeCompare(
              a.latestUserMessageAt ?? a.updatedAt,
            ),
          )[0]?.projectId;
      if (!projectId) throw new Error("Open a project first so Maeve has somewhere to work.");
      threadId = newMaeveBrainThreadId() as ThreadId;
      const created = await createThread({
        environmentId,
        input: {
          threadId,
          projectId: projectId as ProjectId,
          title: MAEVE_BRAIN_TITLE,
          modelSelection: MAEVE_BRAIN_MODEL,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdAt: new Date().toISOString(),
        },
      });
      if (created._tag === "Failure") throw squashAtomCommandFailure(created);
      void pinThread({ environmentId, input: { threadId } });
    }
    const text = steerMessage({
      spoken: delivery.text,
      first: !existing || existing.latestUserMessageAt === null,
      open:
        active && active.environmentId === environmentId
          ? { id: active.threadId, title: active.title }
          : null,
      threads: here,
      surface: "desktop",
    });
    const result = await startTurn({
      environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdAt: new Date().toISOString(),
      },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  };

  const showThread = async (delivery: DesktopVoiceDelivery) => {
    const shell = shells.find(
      (candidate) =>
        candidate.environmentId === delivery.environmentId && candidate.id === delivery.threadId,
    );
    if (!shell) throw new Error("That thread is no longer available.");
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(shell.environmentId, shell.id)),
    });
  };

  const deliver = useStableCallback(async (delivery: DesktopVoiceDelivery) => {
    try {
      if (delivery.mode === "send") await sendDictation(delivery);
      else if (delivery.mode === "steer") await steerToBrain(delivery);
      else if (delivery.mode === "show") await showThread(delivery);
      else if (delivery.mode === "live") placeLiveWords(delivery);
      else placeDictation(delivery);
      bridge.completeDelivery(delivery.id, undefined);
      if (delivery.mode === "send" && delivery.replaces) writeComposer(delivery, "");
    } catch (error) {
      bridge.completeDelivery(delivery.id, error instanceof Error ? error.message : String(error));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to dictations from the desktop voice engine
  useEffect(() => bridge.onDelivery(deliver), [bridge, deliver]);

  const brain = live ? findMaeveBrain(shells) : undefined;
  const brainRef = brain ? scopeThreadRef(brain.environmentId, brain.id) : null;
  const brainIsRoute =
    brainRef !== null &&
    brainRef.environmentId === routeThreadRef?.environmentId &&
    brainRef.threadId === routeThreadRef?.threadId;
  const brainActivity: DesktopVoiceActivity = brain?.runtime?.activeRunId ? "thinking" : "";
  const brainKey = brainRef ? JSON.stringify([brainRef.environmentId, brainRef.threadId]) : "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the desktop voice engine when the Maeve brain finishes a turn
  useEffect(() => {
    if (!brainKey) return;
    const [environmentId, threadId] = JSON.parse(brainKey) as [string, string];
    bridge.reportActivity({ environmentId, threadId }, brainActivity);
  }, [bridge, brainKey, brainActivity]);

  return (
    <>
      {live ? <NoticeReporter bridge={bridge} /> : null}
      {routeThreadRef ? (
        <ReplyReporter
          key={`${routeThreadRef.environmentId}/${routeThreadRef.threadId}`}
          bridge={bridge}
          threadRef={routeThreadRef}
        />
      ) : null}
      {brainRef && !brainIsRoute ? (
        <ReplyReporter
          key={`brain/${brainRef.environmentId}/${brainRef.threadId}`}
          bridge={bridge}
          threadRef={brainRef}
        />
      ) : null}
    </>
  );
}

/** During a live conversation, reports threads that finish or start waiting on the developer. */
function NoticeReporter({ bridge }: { bridge: DesktopVoiceBridge }) {
  const shells = useVisibleThreadShells();
  const entriesKey = JSON.stringify(
    shells.flatMap((shell) =>
      steerEntries([shell]).map((entry) => ({ ...entry, environmentId: shell.environmentId })),
    ),
  );
  const seen = useRef<Map<string, SteerThreadStatus> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speaks thread status changes through the desktop voice engine; the first look only records what is known
  useEffect(() => {
    const entries = JSON.parse(entriesKey) as Array<SteerEntry & { environmentId: string }>;
    const before = seen.current;
    seen.current = steerStatusMap(entries);
    if (!before) return;
    for (const notice of steerNotices(before, entries)) {
      const entry = entries.find((candidate) => candidate.id === notice.id);
      if (!entry) continue;
      bridge.reportNotice({
        environmentId: entry.environmentId,
        threadId: notice.id,
        text: notice.text,
      });
    }
  }, [bridge, entriesKey]);
  return null;
}

/** Streams the open thread's latest agent reply to Maeve. */
function ReplyReporter({
  bridge,
  threadRef,
}: {
  bridge: DesktopVoiceBridge;
  threadRef: ScopedThreadRef;
}) {
  const items = useThreadVisibleTurnItems(threadRef);
  const latest = latestAssistantReply(items);
  const [gate] = useState(() => new ReplyOpenGate(Date.now()));
  const hasItems = items.length > 0;
  const liveText = useAssistantMessageText(latest?.streaming ? threadRef : null, latest?.id);
  const text = liveText ?? latest?.text ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- streams reply text to the desktop voice engine, outside React
  useEffect(() => {
    const live = gate.allows(
      hasItems,
      latest
        ? { messageId: latest.messageId, updatedAtMs: DateTime.toEpochMillis(latest.updatedAt) }
        : null,
    );
    if (!latest || !text || !live) return;
    bridge.reportReply({
      environmentId: threadRef.environmentId,
      threadId: threadRef.threadId,
      messageId: latest.messageId,
      text,
      final: !latest.streaming,
    });
  }, [bridge, threadRef, latest, text, gate, hasItems]);

  const lastUserMessage = latestUserMessageId(items);
  const seenUserMessage = useRef<string | null | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the desktop orb a message was sent, so it can close its draft; only messages after the thread loads count
  useEffect(() => {
    if (!hasItems) return;
    const seen = seenUserMessage.current;
    seenUserMessage.current = lastUserMessage;
    if (seen !== undefined && lastUserMessage !== null && lastUserMessage !== seen) {
      bridge.reportUserMessage(threadRef);
    }
  }, [bridge, threadRef, lastUserMessage, hasItems]);
  return null;
}

function latestUserMessageId(items: ReturnType<typeof useThreadVisibleTurnItems>) {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!.item;
    if (item.type === "user_message") return item.id as string;
  }
  return null;
}

function latestAssistantReply(items: ReturnType<typeof useThreadVisibleTurnItems>) {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!.item;
    if (item.type === "user_message") return null;
    if (item.type === "assistant_message") return item;
  }
  return null;
}
