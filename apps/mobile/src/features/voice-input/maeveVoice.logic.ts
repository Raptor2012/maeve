import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { SAMPLE_RATE } from "@t3tools/client-runtime/voice-input/turnTaking";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type ActivityThread = Pick<
  EnvironmentThreadShell,
  "archivedAt" | "createdAt" | "latestUserMessageAt" | "latestRun" | "updatedAt"
>;
type ReplyMessage = Pick<
  OrchestrationV2ConversationMessage,
  "id" | "role" | "createdAt" | "text" | "streaming"
>;

export function mostRecentlyActiveThread<T extends ActivityThread>(threads: readonly T[]) {
  let latest: T | undefined;
  let latestAt = "";
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const activityAt = resolveThreadActivityTimestamp(thread) ?? thread.createdAt;
    if (activityAt > latestAt) {
      latest = thread;
      latestAt = activityAt;
    }
  }
  return latest;
}

export function latestMaeveReply(
  messages: readonly ReplyMessage[],
  openedAt: number,
  sent: ReadonlySet<string>,
  seen: ReadonlySet<string>,
) {
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  if (lastUser < 0) return undefined;
  const reply = messages.findLast(
    (message, index) => index > lastUser && message.role === "assistant",
  );
  if (!reply || reply.streaming || !reply.text.trim() || seen.has(reply.id)) return undefined;
  if (DateTime.toEpochMillis(reply.createdAt) < openedAt && !sent.has(messages[lastUser]!.id))
    return undefined;
  return reply;
}

export function pcmWave(chunks: readonly Uint8Array[]) {
  const size = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const output = new Uint8Array(44 + size);
  const header = new DataView(output.buffer);
  const ascii = new TextEncoder();
  output.set(ascii.encode("RIFF"), 0);
  header.setUint32(4, 36 + size, true);
  output.set(ascii.encode("WAVEfmt "), 8);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, SAMPLE_RATE, true);
  header.setUint32(28, SAMPLE_RATE * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  output.set(ascii.encode("data"), 36);
  header.setUint32(40, size, true);
  let offset = 44;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}
