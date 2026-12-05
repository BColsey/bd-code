import { assert, describe, it } from "@effect/vitest";

import { mergeDeclinedMessage, mergeWaitMessage, refusalMessage } from "./messages.ts";
import {
  callerTree,
  decideSend,
  decideStart,
  delegateTarget,
  inTree,
  isCoordinatorInstance,
  mergeGate,
  type MergeRequest,
  type RecordedApproval,
} from "./policy.ts";

const limits = { maxDepth: 1, maxActiveThreads: 3, maxThreadsPerHour: 10, maxTokensPerDay: 100 };
const idle = { active: 0, startedLastHour: 0, tokensLastDay: 0 };
const root = { key: "thread:coordinator", depth: 0 };

describe("isCoordinatorInstance", () => {
  it("knows Hermes by agent id or command name, and anything listed", () => {
    const acp = (config: unknown) => ({ driver: "acpRegistry", config });
    assert.isTrue(isCoordinatorInstance("a", acp({ agentId: "hermes-agent" }), []));
    assert.isTrue(isCoordinatorInstance("a", acp({ commandPath: "/usr/bin/hermes" }), []));
    assert.isTrue(isCoordinatorInstance("a", acp({ commandPath: "C:\\bin\\Hermes.exe" }), []));
    assert.isTrue(
      isCoordinatorInstance("wrapped", acp({ commandPath: "/opt/brain" }), ["wrapped"]),
    );
    assert.isFalse(isCoordinatorInstance("a", acp({ commandPath: "/opt/brain" }), []));
    assert.isFalse(
      isCoordinatorInstance("a", { driver: "codex", config: { agentId: "hermes-agent" } }, []),
    );
    assert.isFalse(isCoordinatorInstance("a", undefined, []));
  });
});

describe("callerTree", () => {
  it("puts sign-ins and coordinator threads at the root, and ordinary threads nowhere", () => {
    assert.deepStrictEqual(callerTree({ kind: "sign-in", sessionId: "s" }), {
      key: "session:s",
      depth: 0,
    });
    assert.deepStrictEqual(
      callerTree({ kind: "thread", threadId: "t", isCoordinator: true, recorded: undefined }),
      { key: "thread:t", depth: 0 },
    );
    assert.isNull(
      callerTree({ kind: "thread", threadId: "t", isCoordinator: false, recorded: undefined }),
    );
  });

  it("keeps a recorded worker in its first tree even on a coordinator provider", () => {
    const recorded = { key: "thread:first", depth: 1 };
    assert.deepStrictEqual(
      callerTree({ kind: "thread", threadId: "w", isCoordinator: true, recorded }),
      recorded,
    );
  });
});

describe("decideStart", () => {
  const start = (count: number, usage = idle, tree = root, targetsCoordinator = false) =>
    decideStart(tree, { count, targetsCoordinator }, usage, limits);

  it("admits up to the active limit and refuses past it, all or nothing", () => {
    assert.isNull(start(3));
    assert.deepStrictEqual(start(4), { kind: "active", limit: 3, active: 0, requested: 4 });
    assert.deepStrictEqual(start(1, { ...idle, active: 3 }), {
      kind: "active",
      limit: 3,
      active: 3,
      requested: 1,
    });
  });

  it("refuses past the hourly limit even when nothing runs", () => {
    assert.isNull(start(1, { ...idle, startedLastHour: 9 }));
    assert.deepStrictEqual(start(1, { ...idle, startedLastHour: 10 }), {
      kind: "hourly",
      limit: 10,
      started: 10,
      requested: 1,
    });
  });

  it("refuses at the daily token limit, for starts and sends", () => {
    assert.isNull(decideSend({ ...idle, tokensLastDay: 99 }, limits, false));
    assert.deepStrictEqual(start(1, { ...idle, tokensLastDay: 100 }), {
      kind: "daily",
      limit: 100,
      tokens: 100,
    });
    assert.deepStrictEqual(decideSend({ ...idle, tokensLastDay: 100 }, limits, true), {
      kind: "daily",
      limit: 100,
      tokens: 100,
    });
  });

  it("refuses waking an idle thread at the active limit, but not steering a live one", () => {
    const full = { ...idle, active: 3 };
    assert.isNull(decideSend(full, limits, true));
    assert.deepStrictEqual(decideSend(full, limits, false), {
      kind: "active",
      limit: 3,
      active: 3,
      requested: 1,
    });
  });

  it("refuses a worker below the depth limit, and a loop before anything else", () => {
    const worker = { key: root.key, depth: 1 };
    assert.deepStrictEqual(start(1, idle, worker), { kind: "depth", limit: 1 });
    assert.deepStrictEqual(start(1, { ...idle, active: 3 }, worker, true), { kind: "loop" });
    assert.isNull(
      decideStart(worker, { count: 1, targetsCoordinator: false }, idle, {
        ...limits,
        maxDepth: 2,
      }),
    );
  });
});

describe("delegateTarget", () => {
  const drivers = new Set(["acpRegistry"]);
  it("uses the named instance, then the caller's own; only a coordinator's driver is ambiguous", () => {
    assert.deepStrictEqual(delegateTarget({ providerInstanceId: "codex" }, "hermes", drivers), {
      kind: "instance",
      instanceId: "codex",
    });
    assert.deepStrictEqual(delegateTarget(undefined, "hermes", drivers), {
      kind: "instance",
      instanceId: "hermes",
    });
    assert.deepStrictEqual(delegateTarget({ driverKind: "codex" }, "hermes", drivers), {
      kind: "not-coordinator",
    });
    assert.deepStrictEqual(delegateTarget({ driverKind: "acpRegistry" }, "hermes", drivers), {
      kind: "ambiguous",
      driver: "acpRegistry",
    });
  });
});
describe("inTree", () => {
  it("holds the root coordinator thread and the threads recorded in its tree", () => {
    assert.isTrue(inTree(root, "coordinator", undefined));
    assert.isTrue(inTree(root, "worker", { key: root.key, depth: 1 }));
    assert.isFalse(inTree(root, "someone-else", undefined));
    assert.isFalse(inTree(root, "other-worker", { key: "session:other", depth: 1 }));
  });
});

describe("mergeGate", () => {
  const request: MergeRequest = {
    host: "github.com",
    repository: "acme/app",
    number: 7,
    headSha: "abc",
    method: null,
    stack: false,
  };
  const recorded = (status: RecordedApproval["status"], change: Partial<MergeRequest> = {}) => ({
    ...request,
    ...change,
    id: status,
    status,
  });

  it("asks, waits, runs once approved, and stays declined", () => {
    assert.deepStrictEqual(mergeGate(request, []), { kind: "ask" });
    assert.deepStrictEqual(mergeGate(request, [recorded("pending")]), {
      kind: "wait",
      approvalId: "pending",
    });
    assert.deepStrictEqual(mergeGate(request, [recorded("approved")]), {
      kind: "run",
      approvalId: "approved",
    });
    assert.deepStrictEqual(mergeGate(request, [recorded("declined")]), {
      kind: "declined",
      approvalId: "declined",
    });
  });

  it("needs a new approval after use, for a moved head, or for different arguments", () => {
    assert.deepStrictEqual(mergeGate(request, [recorded("used")]), { kind: "ask" });
    assert.deepStrictEqual(mergeGate(request, [recorded("approved", { headSha: "def" })]), {
      kind: "ask",
    });
    assert.deepStrictEqual(mergeGate(request, [recorded("approved", { stack: true })]), {
      kind: "ask",
    });
  });

  it("tells the model to wait for a person and not to retry", () => {
    assert.include(mergeWaitMessage(request), "acme/app#7");
    assert.include(mergeWaitMessage(request), "only after they approve");
    assert.include(mergeDeclinedMessage(request), "Do not retry");
  });
});

describe("refusalMessage", () => {
  it("names the limit, the count, and says nothing started", () => {
    const message = refusalMessage({ kind: "active", limit: 3, active: 3, requested: 47 });
    assert.include(message, "at most 3 threads");
    assert.include(message, "47 requested");
    assert.include(message, "Nothing was started");
    assert.include(refusalMessage({ kind: "loop" }), "cannot use a coordinator");
  });
});
