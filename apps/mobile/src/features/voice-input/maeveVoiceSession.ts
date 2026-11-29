import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveActiveThreadRun } from "@t3tools/client-runtime/state/thread-workflows";
import {
  findMaeveBrain,
  MAEVE_BRAIN_MODEL,
  MAEVE_BRAIN_TITLE,
  newMaeveBrainThreadId,
  steerEntries,
  steerMessage,
  steerNotices,
  steerReply,
  steerStatusMap,
} from "@t3tools/client-runtime/voice-input/steer";
import { TurnTaker } from "@t3tools/client-runtime/voice-input/turnTaking";
import { MessageId, ThreadId, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { voiceSpeechEnvironment } from "../../state/voiceSpeech";
import { createMaeveDictation } from "./maeveDictation";
import { latestMaeveReply, mostRecentlyActiveThread } from "./maeveVoice.logic";
import { playReplyAudio, speakWithPhoneVoice } from "./replyPlayback";
import { stopSpokenReply } from "./threadVoiceReplies";
import { openVoiceMicrophone } from "./voiceMicrophone";

export type MaeveVoicePhase =
  | "starting"
  | "listening"
  | "hearing"
  | "thinking"
  | "speaking"
  | "paused";

const INTERRUPT_LISTENING_MS = 500;

export function startMaeveVoiceSession(input: {
  readonly environmentId: EnvironmentId;
  readonly requestPermission: boolean;
  readonly onPhase: (phase: MaeveVoicePhase) => void;
  readonly onTranscript: (text: string) => void;
  readonly onReply: (text: string) => void;
  readonly onError: (text: string | null) => void;
  readonly onShow: (threadId: ThreadId) => void;
}) {
  const { environmentId } = input;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const openedAt = Date.now();
  const registry = appAtomRegistry;
  const commands = { reportFailure: false, reportDefect: false };
  const seen = new Set<string>();
  const sent = new Set<string>();
  let shells: readonly EnvironmentThreadShell[] = [];
  let statuses = steerStatusMap([]);
  let brainId: ThreadId | undefined;
  let createdBrainId: ThreadId | undefined;
  let unfollow: (() => void) | undefined;
  let brainActive = false;
  let waitingForMessage: MessageId | undefined;
  let mic: (() => void) | undefined;
  let openingMic = false;
  let dictation: ReturnType<typeof createMaeveDictation> | undefined;
  let finishing = false;
  let draining = false;
  let playback: AbortController | undefined;
  let resumeQuietly = false;
  let listeningWindow: ReturnType<typeof setTimeout> | undefined;
  const queue: { speech: string; show?: string | undefined; audio: Promise<string | null> }[] = [];
  const awakeTag = `voice-input:maeve:${uuidv4()}`;
  const awake = activateKeepAwakeAsync(awakeTag);
  void awake.catch(() => {});
  stopSpokenReply();

  function updatePhase() {
    if (signal.aborted) return;
    if (playback) input.onPhase("speaking");
    else if (openingMic) input.onPhase("starting");
    else if (draining && !mic) input.onPhase("thinking");
    else if (!mic) input.onPhase("paused");
    else if (dictation && !finishing) input.onPhase("hearing");
    else if (finishing || brainActive || waitingForMessage) input.onPhase("thinking");
    else input.onPhase("listening");
  }

  async function listen(requestPermission = false) {
    if (signal.aborted || openingMic || mic || playback) return;
    openingMic = true;
    updatePhase();
    try {
      const close = await openVoiceMicrophone(
        (pcm) => {
          if (!mic || finishing) return;
          const samples = new Float32Array(pcm.length / 2);
          const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
          for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
          turns.push(samples, playback !== undefined);
        },
        { signal, requestPermission },
      );
      if (!signal.aborted) mic = close;
    } catch (error) {
      if (!signal.aborted) {
        input.onError(errorDisplayMessage(error, m) ?? m(msg("Could not open the microphone.")));
      }
    } finally {
      openingMic = false;
      updatePhase();
      if (mic && resumeQuietly) {
        resumeQuietly = false;
        listeningWindow = setTimeout(() => {
          listeningWindow = undefined;
          void drain();
        }, INTERRUPT_LISTENING_MS);
      }
      void drain();
    }
  }

  function queueSpeech(speech: string, show?: string) {
    if (signal.aborted || (!speech && !show)) return;
    const audio = speech
      ? runAtomCommand(
          registry,
          voiceSpeechEnvironment.synthesize,
          { environmentId, input: { text: speech } },
          { ...commands, signal },
        ).then(
          (result) => (AsyncResult.isSuccess(result) ? result.value.wavBase64 : null),
          () => null,
        )
      : Promise.resolve(null);
    queue.push({ speech, show, audio });
    void drain();
  }

  async function drain() {
    if (draining || dictation || listeningWindow !== undefined || !mic || signal.aborted) return;
    const job = queue[0];
    if (!job) return;
    draining = true;
    try {
      const audio = await job.audio;
      if (signal.aborted || dictation) return;
      queue.shift();
      turns.reset();
      mic();
      mic = undefined;
      if (job.speech) {
        const current = new AbortController();
        playback = current;
        updatePhase();
        try {
          if (audio === null) await speakWithPhoneVoice(job.speech, current.signal);
          else
            await playReplyAudio(audio, current.signal).catch(() =>
              speakWithPhoneVoice(job.speech, current.signal),
            );
        } catch (error) {
          if (!signal.aborted && !current.signal.aborted)
            input.onError(errorDisplayMessage(error, m) ?? m(msg("Could not play Maeve’s reply.")));
        } finally {
          playback = undefined;
        }
        if (signal.aborted) return;
        if (current.signal.aborted) return;
      }
      if (job.show === undefined) return;
      updatePhase();
      const target = ThreadId.make(job.show);
      const exists = shells.some((thread) => thread.id === target) || (await findThread(target));
      if (exists && !signal.aborted) {
        stop();
        input.onShow(target);
      }
    } finally {
      draining = false;
      if (!signal.aborted) {
        if (mic) void drain();
        else void listen();
      }
    }
  }

  function findThread(threadId: ThreadId) {
    return Effect.runPromise(
      AtomRegistry.getResult(
        registry,
        orchestrationEnvironment.threadTitles({ environmentId, input: { threadIds: [threadId] } }),
      ).pipe(Effect.timeout("2 seconds")),
      { signal },
    ).then(
      (titles) => Object.hasOwn(titles, threadId),
      () => false,
    );
  }

  function reportError(text: string) {
    input.onError(text);
    queueSpeech(text);
  }

  function followBrain(threadId: ThreadId | undefined) {
    if (signal.aborted || brainId === threadId) return;
    brainId = threadId;
    brainActive = false;
    unfollow?.();
    unfollow = undefined;
    if (!threadId) {
      waitingForMessage = undefined;
      updatePhase();
      return;
    }
    let primed = false;
    unfollow = registry.subscribe(
      environmentThreadDetails.stateAtom({ environmentId, threadId }),
      (state) => {
        if (state.status === "deleted") {
          if (createdBrainId === threadId) createdBrainId = undefined;
          brainActive = false;
          waitingForMessage = undefined;
          updatePhase();
          return;
        }
        const projection = Option.getOrNull(state.data);
        if (!projection || state.status !== "live") return;
        if (!primed) {
          primed = true;
          // A cold subscription can arrive after the first send has already produced a reply.
          for (const message of projection.messages) {
            if (sent.has(message.id)) break;
            if (message.role === "assistant") seen.add(message.id);
          }
        }
        brainActive = resolveActiveThreadRun(projection) !== null;
        if (waitingForMessage && projection.messages.some((msg) => msg.id === waitingForMessage))
          waitingForMessage = undefined;
        updatePhase();
        if (brainActive) return;
        const reply = latestMaeveReply(projection.messages, openedAt, sent, seen);
        if (!reply) return;
        seen.add(reply.id);
        const { speech, show } = steerReply(reply.text);
        if (speech) input.onReply(speech);
        queueSpeech(speech, show);
      },
      { immediate: true },
    );
  }

  async function send(spoken: string) {
    const brain = findMaeveBrain(shells);
    const first = brain === undefined && createdBrainId === undefined;
    const projectId = first ? mostRecentlyActiveThread(shells)?.projectId : undefined;
    if (first && projectId === undefined) {
      reportError(m(msg("Open a project thread before talking to Maeve.")));
      return;
    }
    const threadId = brain?.id ?? createdBrainId ?? ThreadId.make(newMaeveBrainThreadId());
    const messageId = MessageId.make(uuidv4());
    const createdAt = new Date().toISOString();
    const brainSettings = {
      modelSelection: MAEVE_BRAIN_MODEL,
      runtimeMode: "full-access",
      interactionMode: "default",
    } as const;
    sent.add(messageId);
    waitingForMessage = messageId;
    const result = await runAtomCommand(
      registry,
      threadEnvironment.startTurn,
      {
        environmentId,
        input: {
          ...brainSettings,
          creationSource: "mobile",
          createdAt,
          threadId,
          message: {
            messageId,
            role: "user",
            text: steerMessage({ spoken, first, open: null, threads: shells, surface: "mobile" }),
            attachments: [],
          },
          dispatchMode: "queue",
          resendAfterSocketLoss: false,
          ...(projectId === undefined
            ? {}
            : {
                bootstrap: {
                  createThread: {
                    ...brainSettings,
                    projectId,
                    title: MAEVE_BRAIN_TITLE,
                    branch: null,
                    worktreePath: null,
                    createdAt,
                  },
                },
              }),
        },
      },
      commands,
    );
    if (AsyncResult.isFailure(result)) {
      waitingForMessage = undefined;
      if (!signal.aborted) reportError(m(msg("Could not send your message to Maeve.")));
      return;
    }
    if (first && !shells.some((thread) => thread.id === threadId)) createdBrainId = threadId;
    followBrain(threadId);
    if (brain?.pinnedAt == null) {
      const pinned = await runAtomCommand(
        registry,
        threadEnvironment.pin,
        {
          environmentId,
          input: { threadId, createdAt },
        },
        commands,
      );
      if (AsyncResult.isFailure(pinned) && !signal.aborted)
        input.onError(m(msg("Maeve’s thread could not be pinned.")));
    }
  }

  async function finishTurn(turn: ReturnType<typeof createMaeveDictation>) {
    try {
      const spoken = (await turn.finish()).trim();
      if (!spoken || signal.aborted) return;
      input.onTranscript(spoken);
      await send(spoken);
    } catch (error) {
      if (!signal.aborted) {
        waitingForMessage = undefined;
        reportError(errorDisplayMessage(error, m) ?? m(msg("Voice transcription failed.")));
      }
    } finally {
      dictation = undefined;
      finishing = false;
      turns.reset();
      updatePhase();
      void drain();
    }
  }

  const turns = new TurnTaker({
    start(preRoll, assistantAudible) {
      if (assistantAudible || playback || !mic || dictation || signal.aborted) return;
      dictation = createMaeveDictation(environmentId, signal);
      dictation.append(preRoll);
      input.onError(null);
      updatePhase();
    },
    audio(block) {
      if (!finishing) dictation?.append(block);
    },
    end() {
      if (!dictation || finishing) return;
      finishing = true;
      updatePhase();
      void finishTurn(dictation);
    },
  });

  const unfollowShells = registry.subscribe(
    environmentThreadShells.threadShellsAtom,
    (all) => {
      shells = all.filter((thread) => thread.environmentId === environmentId);
      const entries = steerEntries(shells);
      const notices = steerNotices(statuses, entries);
      statuses = steerStatusMap(entries);
      const brain = findMaeveBrain(shells);
      if (createdBrainId && shells.some((thread) => thread.id === createdBrainId))
        createdBrainId = undefined;
      followBrain(brain?.id ?? createdBrainId);
      for (const notice of notices) queueSpeech(notice.text);
    },
    { immediate: true },
  );

  function stop() {
    if (signal.aborted) return;
    playback?.abort();
    lifetime.abort();
    mic = undefined;
    dictation = undefined;
    queue.length = 0;
    clearTimeout(listeningWindow);
    turns.reset();
    unfollow?.();
    unfollowShells();
    void awake.then(() => deactivateKeepAwake(awakeTag)).catch(() => {});
  }

  void listen(input.requestPermission);
  return {
    stop,
    tap() {
      if (playback) {
        resumeQuietly = true;
        playback.abort();
      } else if (!mic && !openingMic && !draining) {
        input.onError(null);
        void listen(true);
      }
    },
  };
}
