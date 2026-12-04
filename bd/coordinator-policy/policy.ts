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

export const decideSend = (usage: TreeUsage, limits: CoordinatorLimits): Refusal | null =>
  usage.tokensLastDay >= limits.maxTokensPerDay
    ? { kind: "daily", limit: limits.maxTokensPerDay, tokens: usage.tokensLastDay }
    : null;

/**
 * The provider a `delegate_task` child would get, as the server resolves it: the named instance,
 * else the caller's own. A driver kind alone may resolve to a coordinator, so it is refused.
 */
export const delegateTarget = (
  target: { readonly providerInstanceId?: string; readonly driverKind?: string } | undefined,
  callerInstanceId: string,
  coordinatorDrivers: ReadonlySet<string>,
):
  | { readonly kind: "instance"; readonly instanceId: string }
  | { readonly kind: "ambiguous"; readonly driver: string } => {
  if (target?.providerInstanceId !== undefined)
    return { kind: "instance", instanceId: target.providerInstanceId };
  if (target?.driverKind !== undefined && coordinatorDrivers.has(target.driverKind))
    return { kind: "ambiguous", driver: target.driverKind };
  return { kind: "instance", instanceId: callerInstanceId };
};

export interface MergeRequest {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly headSha: string;
  readonly method: string | null;
  readonly auto: boolean;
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
  a.auto === b.auto &&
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
