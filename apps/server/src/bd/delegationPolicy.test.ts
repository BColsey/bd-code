import { it, expect } from "vite-plus/test";
import {
  DEFAULT_SERVER_SETTINGS,
  NodeId,
  ThreadId,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import {
  delegationBlocker,
  delegationRequestProblem,
  queuedWorkspaceStrategy,
} from "./delegationPolicy.ts";

const task = (
  id: string,
  kind: "assessment" | "implementation",
  state: "queued" | "admitted",
  owner = "owner",
  workspaceKey = "/repo",
) =>
  ({
    id: NodeId.make(id),
    threadId: ThreadId.make(owner),
    origin: "app_owned",
    status: "running",
    delegation: { kind, state, workspaceKey },
  }) as OrchestrationV2Subagent;
const settings = {
  ...DEFAULT_SERVER_SETTINGS.delegation,
  enabled: true,
  assessmentConcurrency: 2,
  implementationConcurrency: 1,
  assessmentTaskBudget: 2,
  implementationTaskBudget: 1,
};

it("holds the requested checkout, not the coordinator worktree", () => {
  const parent = { worktreePath: "/coordinator-worktree" };
  expect(queuedWorkspaceStrategy(parent, { type: "root" })).toEqual({ type: "root" });
  expect(
    queuedWorkspaceStrategy(parent, { type: "existing_worktree", worktreePath: "/target" }),
  ).toEqual({ type: "existing_worktree", worktreePath: "/target" });
  expect(queuedWorkspaceStrategy(parent, undefined)).toEqual({
    type: "existing_worktree",
    worktreePath: "/coordinator-worktree",
  });
  expect(queuedWorkspaceStrategy({ worktreePath: null }, undefined)).toEqual({ type: "root" });
});

const coordinator = { lineage: { relationshipToParent: null } };
it("counts lifetime task budgets separately, including cancelled tasks", () => {
  const assessment = task("a", "assessment", "queued");
  const cancelled = { ...task("b", "assessment", "admitted"), status: "cancelled" as const };
  expect(
    delegationRequestProblem("assessment", coordinator, [assessment, cancelled], settings),
  ).toContain("2/2");
  expect(
    delegationRequestProblem("implementation", coordinator, [assessment, cancelled], settings),
  ).toBeUndefined();
  expect(
    delegationRequestProblem("assessment", coordinator, [], {
      ...settings,
      assessmentTaskBudget: 0,
    }),
  ).toContain("0/0");
  expect(
    delegationRequestProblem(
      "assessment",
      { lineage: { relationshipToParent: "subagent" } },
      [],
      settings,
    ),
  ).toContain("leaf tasks");
});
it("separates concurrency by kind and coordinator", () => {
  const pending = task("c", "assessment", "queued");
  const active = [task("a", "assessment", "admitted"), task("b", "assessment", "admitted")];
  expect(delegationBlocker(pending, active, settings)).toContain("2/2");
  expect(
    delegationBlocker({ ...pending, threadId: ThreadId.make("another") }, active, settings),
  ).toBeUndefined();
  expect(
    delegationBlocker(task("writer", "implementation", "queued"), active, settings),
  ).toBeUndefined();
});
it("keeps shared writers exclusive across coordinators but permits isolated worktrees", () => {
  const writer = task("writer", "implementation", "admitted");
  const next = task("next", "implementation", "queued", "other");
  expect(delegationBlocker(next, [writer], settings)).toContain("owned by task writer");
  expect(
    delegationBlocker(
      task("nested", "implementation", "queued", "other", "/repo/packages/app"),
      [writer],
      settings,
    ),
  ).toContain("owned by task writer");
  expect(
    delegationBlocker(
      task("isolated", "implementation", "queued", "other", "worktree:isolated"),
      [writer],
      settings,
    ),
  ).toBeUndefined();
  expect(delegationBlocker(next, [{ ...writer, status: "failed" }], settings)).toBeUndefined();
  expect(
    delegationBlocker(
      task("windows-child", "implementation", "queued", "other", "C:\\repo\\nested"),
      [task("windows-owner", "implementation", "admitted", "owner", "C:\\repo")],
      settings,
    ),
  ).toContain("owned by task windows-owner");
  const provisioning = task("provisioning", "implementation", "admitted", "owner", "worktree:new");
  expect(delegationBlocker(next, [provisioning], settings)).toContain("owned by task provisioning");
  expect(
    delegationBlocker(
      task("isolated-two", "implementation", "queued", "other", "worktree:other"),
      [provisioning],
      settings,
    ),
  ).toBeUndefined();
});
