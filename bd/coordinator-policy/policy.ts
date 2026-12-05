/**
 * Pure decisions for the coordinator policy (bd/specs/coordinator-policy.md). The server reads
 * settings, rows and projections, and asks these functions what to do.
 */

export interface CoordinatorLimits {
  readonly maxDepth: number;
  readonly maxActiveThreads: number;
  readonly maxThreadsPerHour: number;
  readonly maxTokensPerDay: number;
}

export interface ProviderInstanceView {
  readonly driver: string;
  readonly config?: unknown;
}

const HERMES_COMMANDS = new Set(["hermes", "hermes-agent"]);

const configString = (config: unknown, key: string): string | undefined => {
  if (typeof config !== "object" || config === null || !(key in config)) return undefined;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
};

/** Hermes says who it is only in its ACP initialize reply, so a wrapper must be listed. */
export const isCoordinatorInstance = (
  instanceId: string,
  instance: ProviderInstanceView | undefined,
  listed: ReadonlyArray<string>,
): boolean => {
  if (listed.includes(instanceId)) return true;
  if (instance?.driver !== "acpRegistry") return false;
  if (configString(instance.config, "agentId") === "hermes-agent") return true;
  const commandPath = configString(instance.config, "commandPath")?.trim() ?? "";
  const name = (commandPath.split(/[\\/]/).pop() ?? "").replace(/\.(exe|cmd|bat)$/iu, "");
  return HERMES_COMMANDS.has(name.toLowerCase());
};

/** A coordinator's tree: everything it started, at any depth, counts against it. */
export interface Tree {
  readonly key: string;
  readonly depth: number;
}

export const treeKeyOfThread = (threadId: string) => `thread:${threadId}`;
export const treeKeyOfSignIn = (sessionId: string) => `session:${sessionId}`;

/**
 * The tree a caller belongs to, or null when no coordinator is involved. A recorded start wins,
 * so a worker switched to a coordinator provider still answers to its first coordinator.
 */
export const callerTree = (
  caller:
    | {
        readonly kind: "thread";
        readonly threadId: string;
        readonly isCoordinator: boolean;
        readonly recorded: Tree | undefined;
      }
    | { readonly kind: "sign-in"; readonly sessionId: string },
): Tree | null => {
  if (caller.kind === "sign-in") return { key: treeKeyOfSignIn(caller.sessionId), depth: 0 };
  if (caller.recorded !== undefined) return caller.recorded;
  return caller.isCoordinator ? { key: treeKeyOfThread(caller.threadId), depth: 0 } : null;
};

export interface TreeUsage {
  /** Tree threads with a live run, plus starts still in flight. */
  readonly active: number;
  readonly startedLastHour: number;
  readonly tokensLastDay: number;
}

export type Refusal =
  | { readonly kind: "loop" }
  | { readonly kind: "ambiguous-target"; readonly driver: string }
  | { readonly kind: "indirect"; readonly what: string }
  | { readonly kind: "outside-tree" }
  | { readonly kind: "auto-merge" }
  | { readonly kind: "depth"; readonly limit: number }
  | { readonly kind: "daily"; readonly limit: number; readonly tokens: number }
  | {
      readonly kind: "active";
      readonly limit: number;
      readonly active: number;
      readonly requested: number;
    }
  | {
      readonly kind: "hourly";
      readonly limit: number;
      readonly started: number;
      readonly requested: number;
    };

/** Whether `count` new threads may start; all or none. Cheapest refusal to act on comes first. */
export const decideStart = (
  tree: Tree,
  request: { readonly count: number; readonly targetsCoordinator: boolean },
  usage: TreeUsage,
  limits: CoordinatorLimits,
): Refusal | null => {
  if (request.targetsCoordinator) return { kind: "loop" };
  if (tree.depth + 1 > limits.maxDepth) return { kind: "depth", limit: limits.maxDepth };
  if (usage.tokensLastDay >= limits.maxTokensPerDay)
    return { kind: "daily", limit: limits.maxTokensPerDay, tokens: usage.tokensLastDay };
  if (usage.active + request.count > limits.maxActiveThreads)
    return {
      kind: "active",
      limit: limits.maxActiveThreads,
      active: usage.active,
      requested: request.count,
    };
  if (usage.startedLastHour + request.count > limits.maxThreadsPerHour)
    return {
      kind: "hourly",
      limit: limits.maxThreadsPerHour,
      started: usage.startedLastHour,
      requested: request.count,
    };
  return null;
};

/** A tree may change only its own threads, so it cannot have another thread start or merge. */
export const inTree = (tree: Tree, threadId: string, recorded: Tree | undefined): boolean =>
  recorded?.key === tree.key || treeKeyOfThread(threadId) === tree.key;

/** A send to an idle thread starts a run, so it needs room under the active limit too. */
export const decideSend = (
  usage: TreeUsage,
  limits: CoordinatorLimits,
  targetLive: boolean,
): Refusal | null => {
  if (usage.tokensLastDay >= limits.maxTokensPerDay)
    return { kind: "daily", limit: limits.maxTokensPerDay, tokens: usage.tokensLastDay };
  if (!targetLive && usage.active + 1 > limits.maxActiveThreads)
    return { kind: "active", limit: limits.maxActiveThreads, active: usage.active, requested: 1 };
  return null;
};

/**
 * The provider a `delegate_task` child could get, as the server resolves it: the named instance;
 * a driver kind no coordinator uses is safe, one a coordinator uses is ambiguous; else the caller's.
 */
export const delegateTarget = (
  target:
    | {
        readonly providerInstanceId?: string | undefined;
        readonly driverKind?: string | undefined;
      }
    | undefined,
  callerInstanceId: string,
  coordinatorDrivers: ReadonlySet<string>,
):
  | { readonly kind: "instance"; readonly instanceId: string }
  | { readonly kind: "not-coordinator" }
  | { readonly kind: "ambiguous"; readonly driver: string } => {
  if (target?.providerInstanceId !== undefined)
    return { kind: "instance", instanceId: target.providerInstanceId };
  if (target?.driverKind !== undefined)
    return coordinatorDrivers.has(target.driverKind)
      ? { kind: "ambiguous", driver: target.driverKind }
      : { kind: "not-coordinator" };
  return { kind: "instance", instanceId: callerInstanceId };
};

export interface MergeRequest {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly headSha: string;
  readonly method: string | null;
  readonly stack: boolean;
}

export interface RecordedApproval extends MergeRequest {
  readonly id: string;
  readonly status: "pending" | "approved" | "declined" | "used";
}

const sameRequest = (a: MergeRequest, b: MergeRequest) =>
  a.host === b.host &&
  a.repository === b.repository &&
  a.number === b.number &&
  a.headSha === b.headSha &&
  a.method === b.method &&
  a.stack === b.stack;

export type MergeGate =
  | { readonly kind: "run"; readonly approvalId: string }
  | { readonly kind: "wait"; readonly approvalId: string }
  | { readonly kind: "declined"; readonly approvalId: string }
  | { readonly kind: "ask" };

/** What a coordinator's merge does given the approvals on record; a used one never runs again. */
export const mergeGate = (
  request: MergeRequest,
  approvals: ReadonlyArray<RecordedApproval>,
): MergeGate => {
  const open = approvals.find(
    (approval) => approval.status !== "used" && sameRequest(approval, request),
  );
  if (open === undefined) return { kind: "ask" };
  if (open.status === "approved") return { kind: "run", approvalId: open.id };
  if (open.status === "declined") return { kind: "declined", approvalId: open.id };
  return { kind: "wait", approvalId: open.id };
};
