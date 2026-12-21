import type { DurableEvent, Thread } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { applyEvent, emptyView } from "./state.js";

const AT = "2026-12-21T00:00:00.000Z";
const wt = {
  repo: "/r",
  path: "/w/r-1/x",
  branch: "harness/x-1",
  baseBranch: "main",
  baseCommit: "abc1234",
  subdir: "",
  state: "active" as const,
};
const thread: Thread = {
  id: "t1",
  title: "x",
  cwd: "/w/r-1/x",
  model: "m",
  createdAt: AT,
  updatedAt: AT,
  archived: false,
  worktree: wt,
};

describe("UI: worktree треда (P2-09)", () => {
  it("thread/worktreeChanged + thread/archived после «слить»", () => {
    const ev = (seq: number, e: Record<string, unknown>) =>
      ({ seq, threadId: "t1", at: AT, ...e }) as DurableEvent;
    let v = emptyView(thread);
    v = applyEvent(v, ev(1, { type: "thread/worktreeChanged", worktree: { ...wt, state: "merged" } }));
    v = applyEvent(v, ev(2, { type: "thread/archived" }));
    expect(v.thread.worktree?.state).toBe("merged");
    expect(v.thread.archived).toBe(true);
  });
});
