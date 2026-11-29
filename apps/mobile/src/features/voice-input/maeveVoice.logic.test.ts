import { MessageId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { latestMaeveReply, mostRecentlyActiveThread, pcmWave } from "./maeveVoice.logic";

const message = (id: string, role: "user" | "assistant", at: number, streaming = false) => ({
  id: MessageId.make(id),
  role,
  text: id,
  createdAt: DateTime.makeUnsafe(at),
  streaming,
});

describe("latestMaeveReply", () => {
  it("skips history, interim replies, streaming text, and replies already spoken", () => {
    const oldUser = message("old-user", "user", 1);
    const oldReply = message("old-reply", "assistant", 2);
    const user = message("user", "user", 4);
    const interim = message("interim", "assistant", 5);
    const reply = message("reply", "assistant", 6);
    const messages = [oldUser, oldReply, user, interim, reply];
    const sent = new Set<string>();
    const seen = new Set<string>();

    expect(latestMaeveReply([oldUser, oldReply], 3, sent, seen)).toBeUndefined();
    expect(latestMaeveReply([oldUser, oldReply, user], 3, sent, seen)).toBeUndefined();
    expect(
      latestMaeveReply([...messages, { ...reply, streaming: true }], 3, sent, seen),
    ).toBeUndefined();
    expect(latestMaeveReply(messages, 3, sent, seen)).toBe(reply);
    expect(latestMaeveReply(messages, 3, sent, new Set([reply.id]))).toBeUndefined();
  });

  it("accepts a reply to this session's own turn when the host clock is behind", () => {
    const user = message("user", "user", 1);
    const reply = message("reply", "assistant", 2);
    expect(latestMaeveReply([user, reply], 3, new Set([user.id]), new Set())).toBe(reply);
  });
});

it("selects the latest non-archived activity rather than an administrative update", () => {
  const older = {
    createdAt: "2026-01-01T00:00:00.000Z",
    latestUserMessageAt: "2026-02-01T00:00:00.000Z",
    updatedAt: "2026-05-01T00:00:00.000Z",
    archivedAt: null,
    latestRun: null,
  };
  const recent = { ...older, latestUserMessageAt: "2026-03-01T00:00:00.000Z" };
  const archived = {
    ...older,
    latestUserMessageAt: "2026-04-01T00:00:00.000Z",
    archivedAt: "2026-05-01T00:00:00.000Z",
  };
  expect(mostRecentlyActiveThread([older, archived, recent])).toBe(recent);
  expect(mostRecentlyActiveThread([archived])).toBeUndefined();
});

it("writes mono 16 kHz little-endian PCM, preserving pre-roll and turn order", () => {
  const wave = pcmWave([Uint8Array.of(1, 2), Uint8Array.of(3, 4)]);
  const header = new DataView(wave.buffer);
  const ascii = new TextDecoder();
  expect(ascii.decode(wave.subarray(0, 4))).toBe("RIFF");
  expect(header.getUint32(4, true)).toBe(wave.length - 8);
  expect(ascii.decode(wave.subarray(8, 16))).toBe("WAVEfmt ");
  expect(header.getUint16(20, true)).toBe(1);
  expect(header.getUint16(22, true)).toBe(1);
  expect(header.getUint32(24, true)).toBe(16000);
  expect(header.getUint16(34, true)).toBe(16);
  expect(ascii.decode(wave.subarray(36, 40))).toBe("data");
  expect(header.getUint32(40, true)).toBe(4);
  expect([...wave.subarray(44)]).toEqual([1, 2, 3, 4]);
});
