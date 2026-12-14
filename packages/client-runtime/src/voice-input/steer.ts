// oxlint-disable effecttsgo/global-date -- Thread ids are made in React handlers on web and mobile, outside Effect.
// Hands-free steering: a pinned "Maeve" thread runs T3 Code for the developer by voice.
// Desktop Live mode and the mobile voice screen both talk to the same thread.

import type { ModelSelection } from "@t3tools/contracts";

/** Every brain thread's id starts with this, so each client finds the same one. */
const MAEVE_BRAIN_PREFIX = "maeve-brain";
export const MAEVE_BRAIN_TITLE = "Maeve";

export const MAEVE_BRAIN_MODEL = {
  instanceId: "claudeAgent",
  model: "claude-opus-5-5",
  options: [{ id: "effort", value: "medium" }],
} as unknown as ModelSelection;

export const isMaeveBrainThread = (threadId: string) => threadId.startsWith(MAEVE_BRAIN_PREFIX);

export const newMaeveBrainThreadId = (now = Date.now()) =>
  `${MAEVE_BRAIN_PREFIX}-${now.toString(36)}`;

/** The fields steering reads from a thread shell; web and mobile shells both have them. */
export interface SteerThread {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly archivedAt: string | null;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly runtime: { readonly activeRunId: string | null } | null;
  readonly lineage: { readonly relationshipToParent: "fork" | "subagent" | null };
  readonly latestUserMessageAt: string | null;
  readonly updatedAt: string;
}

export type SteerThreadStatus = "idle" | "working" | "approval" | "question";

function steerThreadStatus(thread: SteerThread): SteerThreadStatus {
  if (thread.hasPendingApprovals) return "approval";
  if (thread.hasPendingUserInput) return "question";
  return thread.runtime?.activeRunId ? "working" : "idle";
}

/** The newest live brain thread, if one exists. */
export function findMaeveBrain<T extends SteerThread>(threads: readonly T[]): T | undefined {
  return threads
    .filter((thread) => thread.archivedAt === null && isMaeveBrainThread(thread.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/** Threads worth a spoken update: the developer's own, not Maeve or the helpers it starts. */
const watched = (thread: SteerThread) =>
  thread.archivedAt === null &&
  !isMaeveBrainThread(thread.id) &&
  thread.lineage.relationshipToParent !== "subagent";

/** The status of each thread worth a spoken update. */
export interface SteerEntry {
  readonly id: string;
  readonly title: string;
  readonly status: SteerThreadStatus;
}

export function steerEntries(threads: readonly SteerThread[]): SteerEntry[] {
  return threads
    .filter(watched)
    .map((thread) => ({ id: thread.id, title: thread.title, status: steerThreadStatus(thread) }));
}

/** What changed since the last look, as short sentences to speak. */
export function steerNotices(
  before: ReadonlyMap<string, SteerThreadStatus>,
  entries: readonly SteerEntry[],
): Array<SteerEntry & { readonly text: string }> {
  const notices: Array<SteerEntry & { readonly text: string }> = [];
  for (const entry of entries) {
    const was = before.get(entry.id);
    if (was === undefined || was === entry.status) continue;
    const name = `The "${entry.title || "untitled"}" thread`;
    const text =
      entry.status === "approval"
        ? `${name} needs your approval.`
        : entry.status === "question"
          ? `${name} has a question for you.`
          : entry.status === "idle" && was === "working"
            ? `${name} just finished.`
            : undefined;
    if (text) notices.push({ ...entry, text });
  }
  return notices;
}

export const steerStatusMap = (entries: readonly SteerEntry[]) =>
  new Map(entries.map((entry) => [entry.id, entry.status] as const));

const BRAIN_ROLE = `You are Maeve, the developer's hands-free assistant for T3 Code. They talk to you by voice: every message is a transcript of what they said, and a small voice model reads your reply aloud. Your job is to run T3 Code for them so they never touch the keyboard or mouse.

How to work:
- Use the T3 Code tools (load them with ToolSearch, for example "select:mcp__t3-code__t3_thread_list,mcp__t3-code__t3_thread_read,mcp__t3-code__t3_thread_send,mcp__t3-code__t3_thread_launch,mcp__t3-code__t3_thread_interrupt,mcp__t3-code__t3_pending_request,mcp__t3-code__t3_project_list") to see and act on projects, threads, approvals, worktrees, pull requests and previews.
- You make the decisions. Hand the work to others instead of doing it yourself: send project work to the thread it belongs to, or start a new thread for it. For research, reading, summarising and other grunt work, use delegate_task with GPT 6.2 Sol (providerInstanceId "codex", model "gpt-6.2-sol") or Gemini 4 (providerInstanceId "antigravity", model "gemini-4-hydrogen"). Never edit project files yourself.
- Do not wait for long work to finish. Say it has started; the developer hears when a thread finishes and can ask you for the result.
- Before anything destructive or outward-facing (deleting, merging, pushing, publishing, approving a risky command), say exactly what you will do and wait for a spoken yes.
- Speech recognition makes mistakes. Read names generously, and ask a short question when a request is truly unclear.

How to reply:
- One to three short spoken sentences. No markdown, lists, code, ids, links or file paths. Say thread and project titles, never ids.
- To put a thread on the developer's screen, add a line [[show:THREAD_ID]] with its real id. It is not read aloud.`;

const SHOW_TAG = /\[\[show:([^\]\s]+)\]\]/g;

/** A brain reply split into what to say and the thread to show, if any. */
export function steerReply(text: string): { speech: string; show: string | undefined } {
  let show: string | undefined;
  const speech = text.replace(SHOW_TAG, (_, id: string) => {
    show = id;
    return "";
  });
  return { speech: speech.trim(), show };
}

const MAX_LISTED = 12;

/** What the developer said, with what is on screen so the brain needs fewer tool calls. */
export function steerMessage(input: {
  readonly spoken: string;
  readonly first: boolean;
  readonly open: { readonly id: string; readonly title: string } | null;
  readonly threads: readonly SteerThread[];
  readonly surface: "desktop" | "mobile";
}): string {
  const lines: string[] = [];
  if (input.first) lines.push(BRAIN_ROLE, "");
  const busy: string[] = [];
  for (const thread of input.threads) {
    if (!watched(thread)) continue;
    const status = steerThreadStatus(thread);
    if (status === "idle") continue;
    const label = status === "working" ? "working" : `waiting for ${status}`;
    busy.push(`"${thread.title}" (${thread.id}): ${label}`);
    if (busy.length >= MAX_LISTED) break;
  }
  const context = [
    `Spoken on ${input.surface}.`,
    input.open ? `On screen: "${input.open.title}" (${input.open.id}).` : "No thread on screen.",
    busy.length > 0 ? `Active threads: ${busy.join("; ")}.` : "No thread is working right now.",
  ];
  lines.push(`[${context.join(" ")} Reply for the ear.]`, "", input.spoken.trim());
  return lines.join("\n");
}
