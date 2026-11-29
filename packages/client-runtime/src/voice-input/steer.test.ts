import { describe, expect, it } from "@effect/vitest";

import {
  findMaeveBrain,
  newMaeveBrainThreadId,
  type SteerThread,
  steerMessage,
  steerEntries,
  steerNotices,
  steerReply,
  steerStatusMap,
} from "./steer.ts";

const thread = (overrides: Partial<SteerThread> & { id: string }): SteerThread => ({
  projectId: "project",
  title: overrides.id,
  archivedAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  runtime: null,
  lineage: { relationshipToParent: null },
  latestUserMessageAt: null,
  updatedAt: "2026-11-29T10:00:00.000Z",
  ...overrides,
});

const working = { activeRunId: "run-1" };

describe("findMaeveBrain", () => {
  it("picks the newest live brain thread and ignores archived ones", () => {
    const older = thread({ id: newMaeveBrainThreadId(1), updatedAt: "2026-11-29T09:00:00.000Z" });
    const newer = thread({ id: newMaeveBrainThreadId(2), updatedAt: "2026-11-29T11:00:00.000Z" });
    const archived = thread({
      id: newMaeveBrainThreadId(3),
      updatedAt: "2026-11-29T12:00:00.000Z",
      archivedAt: "2026-11-29T12:00:00.000Z",
    });
    expect(findMaeveBrain([older, thread({ id: "work" }), newer, archived])?.id).toBe(newer.id);
    expect(findMaeveBrain([thread({ id: "work" })])).toBeUndefined();
  });
});

describe("steerNotices", () => {
  it("reports threads that finish or start waiting, but not Maeve or its helpers", () => {
    const before = steerStatusMap(
      steerEntries([
        thread({ id: "auth", runtime: working }),
        thread({ id: "deploy", runtime: working }),
        thread({ id: "docs" }),
        thread({ id: newMaeveBrainThreadId(1), runtime: working }),
        thread({ id: "helper", runtime: working, lineage: { relationshipToParent: "subagent" } }),
      ]),
    );
    const notices = steerNotices(
      before,
      steerEntries([
        thread({ id: "auth", title: "Fix auth" }),
        thread({ id: "deploy", title: "Deploy", runtime: working, hasPendingApprovals: true }),
        thread({ id: "docs", runtime: working }),
        thread({ id: newMaeveBrainThreadId(1) }),
        thread({ id: "helper", lineage: { relationshipToParent: "subagent" } }),
        thread({ id: "new", hasPendingUserInput: true }),
      ]),
    );
    expect(notices.map((notice) => notice.text)).toEqual([
      'The "Fix auth" thread just finished.',
      'The "Deploy" thread needs your approval.',
    ]);
  });
});

describe("steerReply", () => {
  it("takes the thread to show out of what is spoken", () => {
    expect(steerReply("The auth thread is done.\n[[show:thread-9]]")).toEqual({
      speech: "The auth thread is done.",
      show: "thread-9",
    });
    expect(steerReply("Nothing to show.")).toEqual({ speech: "Nothing to show.", show: undefined });
  });
});

describe("steerMessage", () => {
  it("adds the role only to the first message and lists active threads", () => {
    const threads = [
      thread({ id: "auth", title: "Fix auth", runtime: working }),
      thread({ id: "deploy", title: "Deploy", hasPendingApprovals: true }),
      thread({ id: "idle" }),
    ];
    const first = steerMessage({
      spoken: " run the tests ",
      first: true,
      open: { id: "auth", title: "Fix auth" },
      threads,
      surface: "desktop",
    });
    expect(first).toContain("You are Maeve");
    expect(first).toContain('On screen: "Fix auth" (auth).');
    expect(first).toContain('"Deploy" (deploy): waiting for approval');
    expect(first).not.toContain('"idle"');
    expect(first.endsWith("run the tests")).toBe(true);

    const later = steerMessage({
      spoken: "thanks",
      first: false,
      open: null,
      threads: [],
      surface: "mobile",
    });
    expect(later).not.toContain("You are Maeve");
    expect(later).toContain(
      "Spoken on mobile. No thread on screen. No thread is working right now.",
    );
  });
});
