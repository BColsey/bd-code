/**
 * BD Code's inert server mode (bd/specs/rehearsal-isolation.md): a server that starts on a copy
 * of an install, migrates it and serves reads, and does nothing else. On only by `bdcode serve
 * --inert`, by `BDCODE_INERT=1`, or by the marker the cutover rehearsal leaves in a copy it made.
 */
import {
  INERT_FLAG,
  INERT_INTERRUPT_ENV,
  INERT_LOG_LINE,
  INERT_MARKER,
  INERT_REFUSAL_MESSAGE,
} from "@bdcode/kit/inert/shared";
import {
  AuthEnvironmentScope,
  EnvironmentAuthorizationError,
  ORCHESTRATION_V2_WS_METHODS,
  RpcScopeAuthorization,
  WS_METHODS,
} from "@t3tools/contracts";
// @effect-diagnostics nodeBuiltinImport:off -- the guards wrap the FileSystem service itself and run before it exists.
import * as NodeFS from "node:fs";
import * as ConnectReachability from "../../cloud/ConnectReachability.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as CommandLine from "effect/process/CommandLine";
import { HttpRouter } from "effect/http";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { LEDGER_FILE } from "@bdcode/kit/inert/shared";
import * as ServerConfig from "../../config.ts";
import * as ResourceMonitorBinary from "../../resourceMonitor/ResourceMonitorBinary.ts";
import { requiredScopeForRpcMethod } from "../../auth/RpcAuthorization.ts";
import { ledger, open as openLedger, refusalStack } from "./ledger.ts";
import { installFileGuard, selfTestFileGuard } from "./fileGuard.ts";
import { installNetworkGuard, selfTestNetworkGuard } from "./networkGuard.ts";
import { installProcessGuard, selfTestProcessGuard } from "./processGuard.ts";

export class InertGuardError extends Schema.TaggedError<InertGuardError>()("InertGuardError", {
  guard: Schema.String,
  detail: Schema.String,
}) {
  override get message(): string {
    return `The inert mode cannot be kept on this runtime: its ${this.guard} guard failed its self-test. ${this.detail}`;
  }
}

const isInertGuardError = Schema.is(InertGuardError);

export type InertModeSource = "flag" | "environment" | "marker";

export interface InertModeState {
  readonly enabled: boolean;
  /** How the mode was switched on; undefined when it is off. */
  readonly source: InertModeSource | undefined;
  /** The home, resolved: no file outside it is written. */
  readonly home: string | undefined;
  /** Counts parked background fibers that were not started. */
  readonly noteParked: () => void;
  readonly parked: () => number;
  /** The cutover's release step: on stop, write what a shutdown writes, with no restart continuation. */
  readonly interruptOnStop: boolean;
}

export const disabledMode: InertModeState = {
  enabled: false,
  source: undefined,
  home: undefined,
  noteParked: () => {},
  parked: () => 0,
  interruptOnStop: false,
};

/**
 * The mode the server runs in. Off unless the command enabled it; `runServerCommand` resolves
 * it from the flag, the environment and the home's marker and provides it to the layers.
 */
export class InertMode extends Context.Reference<InertModeState>("bdcode/inert/InertMode", {
  defaultValue: () => disabledMode,
}) {}

const isReadScope = (scope: string) => scope.endsWith(":read");

/**
 * Read-scoped methods that still reach out: they run git in a project, start the resource
 * monitor, ask a forge or a registry with the user's credentials, or probe for servers. A method
 * upstream adds later is caught by the spawner, network and file guards instead, and recorded.
 */
export const REFUSED_READ_METHODS: ReadonlySet<string> = new Set([
  WS_METHODS.serverRefreshProviders,
  WS_METHODS.serverGetNpmRelease,
  WS_METHODS.localEnginesList,
  WS_METHODS.localEnginesGetLogs,
  WS_METHODS.providerInstallSubscribe,
  WS_METHODS.serverRetryResourceMonitor,
  WS_METHODS.subscribeResourceMonitor,
  WS_METHODS.serverGetHostResources,
  WS_METHODS.serverGetProcessResourceHistory,
  WS_METHODS.serverGetResourceMonitorHistory,
  WS_METHODS.serverRefreshUsageRates,
  WS_METHODS.serverDiscoverSourceControl,
  WS_METHODS.serverSearchAcpRegistry,
  WS_METHODS.serverListAcpRegistrySessions,
  WS_METHODS.serverListAcpRegistryProviders,
  WS_METHODS.sourceControlLookupRepository,
  WS_METHODS.sourceControlAppAccess,
  WS_METHODS.sourceControlStarred,
  WS_METHODS.gitResolvePullRequest,
  WS_METHODS.vcsRefreshStatus,
  WS_METHODS.vcsRefreshBranch,
  WS_METHODS.vcsListRefs,
  WS_METHODS.subscribeVcsStatus,
  WS_METHODS.subscribeVcsBranch,
  WS_METHODS.subscribeWorktreeSetup,
  WS_METHODS.subscribeProjectClones,
  WS_METHODS.subscribeDiscoveredLocalServers,
  WS_METHODS.deviceList,
  WS_METHODS.deviceDetail,
  WS_METHODS.subscribeDeviceState,
  WS_METHODS.peerLinksSubscribeThread,
  WS_METHODS.peerLinksThreadHistoryPage,
  WS_METHODS.peerLinksThreadItem,
  ...[
    "pullRequestsList",
    "pullRequestsListStats",
    "pullRequestsFilterOptions",
    "pullRequestsSummary",
    "pullRequestsRouting",
    "pullRequestsRoutingIdentity",
    "pullRequestsStack",
    "pullRequestsLinkedThreads",
    "pullRequestsDetail",
    "pullRequestsPreview",
    "pullRequestsChecks",
    "pullRequestsActivity",
    "pullRequestsReviewGuide",
    "pullRequestsThreadComments",
    "pullRequestsDiffFileContents",
    "pullRequestsFilesViewed",
    "pullRequestsChangeBreakdown",
    "pullRequestsInvalidate",
    "pullRequestsReportState",
    "pullRequestsSubscribeRefreshes",
    "pullRequestsSubscribeLinkedThreadRefreshes",
    "pullRequestsReviewerCandidates",
    "pullRequestsLabelCandidates",
    "issuesList",
    "issuesDetail",
    "issuesComments",
    "issuesTemplates",
    "issuesCandidates",
    "issuesLinkedThreads",
  ].map((name) => WS_METHODS[name as keyof typeof WS_METHODS]),
  ORCHESTRATION_V2_WS_METHODS.getTurnDiff,
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  WS_METHODS.reviewGetBranchCommits,
  WS_METHODS.reviewGetDiffPreview,
  WS_METHODS.reviewGetDiffFileContents,
]);

const declaredScope = (method: string): string => {
  try {
    return requiredScopeForRpcMethod(method);
  } catch {
    return "";
  }
};

/** Whether the mode refuses this RPC: it asks for something other than a read, or a read that reaches out. */
export const refusesMethod = (method: string): boolean =>
  REFUSED_READ_METHODS.has(method) || !isReadScope(declaredScope(method));

const rpcRefusal = (method: string) => {
  ledger().record("work", method, refusalStack());
  const requiredScope = (declaredScope(method) || "orchestration:operate") as AuthEnvironmentScope;
  return new EnvironmentAuthorizationError({
    message: `${INERT_REFUSAL_MESSAGE} (${method})`,
    requiredScope,
    requiredPermission: "server-inert",
  });
};

/**
 * Wraps the ordinary scope check: a request that would start or read out is refused with a
 * message naming the mode; anything else goes through the scopes as usual. Off, it is the
 * ordinary check and nothing else.
 */
export const rpcScopeAuthorization = (
  inner: Layer.Layer<RpcScopeAuthorization>,
): Layer.Layer<RpcScopeAuthorization> =>
  Layer.effect(
    RpcScopeAuthorization,
    Effect.gen(function* () {
      const authorize: RpcScopeAuthorization["Service"] = yield* RpcScopeAuthorization;
      const inert = yield* InertMode;
      if (!inert.enabled) return authorize;
      const guarded: RpcScopeAuthorization["Service"] = (effect, request) =>
        refusesMethod(request.rpc._tag)
          ? Effect.fail(rpcRefusal(request.rpc._tag))
          : authorize(effect, request);
      return guarded;
    }),
  ).pipe(Layer.provideMerge(inner));

/** HTTP requests that change something are refused; only the sign-in a connecting client needs stays. */
const ALLOWED_WRITE_PATHS = [
  "/api/auth/browser-session",
  "/api/auth/websocket-ticket",
  "/api/auth/pairing-token",
] as const;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const writePathAllowed = (path: string) =>
  ALLOWED_WRITE_PATHS.some((allowed) => path === allowed || path.startsWith(`${allowed}/`));

/**
 * Plugin routes, whatever the method: a read starts an enabled helper process or proxies to one
 * (bd/plugin-host/BdPluginHost.ts), and a frame is a plugin's own code talking to the host.
 */
const REFUSED_PATH_PREFIXES = [
  "/api/m3-plugins",
  "/api/bd-plugins",
  "/api/bd-plugin-frames",
] as const;

const pathRefused = (path: string) =>
  REFUSED_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

/** Refuses every HTTP request that is not a read while the mode is on; only the sign-in a connecting client needs stays. */
export const httpGuard = HttpRouter.middleware(
  (httpEffect) =>
    Effect.gen(function* () {
      if (!(yield* InertMode).enabled) return yield* httpEffect;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const path = (request.url ?? "").split("?")[0] ?? "";
      if (pathRefused(path)) {
        ledger().record("work", `${request.method} ${path}`, refusalStack());
        return HttpServerResponse.jsonUnsafe(
          { code: "SERVER_INERT", message: INERT_REFUSAL_MESSAGE, method: request.method, path },
          { status: 403 },
        );
      }
      if (SAFE_METHODS.has(request.method) || writePathAllowed(path)) return yield* httpEffect;
      ledger().record("work", `${request.method} ${path}`, refusalStack());
      return HttpServerResponse.jsonUnsafe(
        { code: "SERVER_INERT", message: INERT_REFUSAL_MESSAGE, method: request.method, path },
        { status: 403 },
      );
    }),
  { global: true },
);

/**
 * The spawner the server keeps in the mode: every start is refused, as a missing executable
 * would be. The launcher process and the worker threads are never started from here either.
 */
const commandDisplay = (command: ChildProcess.Command): string =>
  command._tag === "StandardCommand"
    ? CommandLine.display([command.command, ...command.args], { format: "posix" })
    : `${commandDisplay(command.left)} | ${commandDisplay(command.right)}`;

export const refusingSpawner = ChildProcessSpawner.make((command) => {
  const display = commandDisplay(command);
  ledger().record("process", display, refusalStack());
  const name = command._tag === "StandardCommand" ? command.command : "a pipe";
  const syscall = `spawn ${name}`;
  return Effect.fail(
    PlatformError.systemError({
      _tag: "PermissionDenied",
      module: "ChildProcess",
      method: "spawn",
      pathOrDescriptor: display,
      syscall,
      cause: Object.assign(
        new Error(`${syscall} EPERM: the server is in the inert mode (${INERT_FLAG})`),
        { code: "EPERM", errno: -13, syscall, path: name },
      ),
    }),
  );
});

/**
 * A parked fiber in the mode: started, done, nothing run. Callers hold the fiber for shutdown
 * and never join it, so a finished fiber reads as "ran and did nothing", which is what happened.
 */
export const parkedFiber = Effect.fn("InertMode.parkedFiber")(function* <A, E>(): Effect.fn.Return<
  Fiber.Fiber<A, E>,
  never,
  Scope.Scope
> {
  (yield* InertMode).noteParked();
  return yield* Effect.forkScoped(Effect.void as unknown as Effect.Effect<A, E>);
});

/** The marker the rehearsal leaves in a copy it made; while it is there the home is inert however it is started. */
export const markerPath = (stateDir: string) => `${stateDir.replace(/\/+$/, "")}/${INERT_MARKER}`;

export const markerPresent = (stateDir: string): boolean => NodeFS.existsSync(markerPath(stateDir));

/**
 * Installs the guards, proves each on this runtime, and says so. A guard that cannot be kept
 * fails the start: an inert server that is not inert is worse than none.
 */
export const prepare = Effect.fn("InertMode.prepare")(function* (
  config: ServerConfig.ServerConfig["Service"],
  source: InertModeSource,
): Effect.fn.Return<InertModeState, InertGuardError> {
  const ledgerPath = `${config.logsDir}/${LEDGER_FILE}`;
  const home = yield* Effect.try({
    try: () => NodeFS.realpathSync.native(config.baseDir),
    catch: (cause) =>
      new InertGuardError({
        guard: "filesystem",
        detail: `the home could not be resolved: ${String(cause)}`,
      }),
  });
  let parked = 0;
  const interruptOnStop = config.inertInterrupt === true;
  const state: InertModeState = {
    enabled: true,
    source,
    home,
    noteParked: () => void (parked += 1),
    parked: () => parked,
    interruptOnStop,
  };
  yield* Effect.sync(() => openLedger(ledgerPath));
  yield* Effect.try({
    try: () => {
      installFileGuard(home);
      installProcessGuard();
      installNetworkGuard(home);
    },
    catch: (cause) => new InertGuardError({ guard: "install", detail: String(cause) }),
  });
  yield* Effect.tryPromise({
    try: async () => {
      await selfTestProcessGuard();
      await selfTestFileGuard(home);
      await selfTestNetworkGuard();
      ledger().setPhase("run");
    },
    catch: (cause) =>
      isInertGuardError(cause)
        ? cause
        : new InertGuardError({ guard: "self-test", detail: String(cause) }),
  });
  const selfTest = ledger().entries().length;
  yield* Effect.logWarning(
    `${INERT_LOG_LINE} Enabled by ${source}; home ${home}; guards proven by ${selfTest} refusals; ledger ${ledgerPath}.`,
  );
  if (interruptOnStop) {
    yield* Effect.logWarning(
      `Inert mode: ${INERT_INTERRUPT_ENV} is set, so when this server stops it writes what its own shutdown reconciliation writes, and no restart continuation.`,
    );
  }
  return state;
});

/**
 * T3 Connect reachability in the mode: nothing is probed and no connector is restarted; the
 * answer every surface shows is the one for a server that is not linked.
 */
const unreachable = Effect.fn("InertMode.connectReachability")(function* () {
  const now = yield* DateTime.now;
  return {
    status: "unreachable" as const,
    checkedAt: DateTime.formatIso(now),
    cause: "not_linked" as const,
    reason: "This server is inert and checks nothing.",
    hint: null,
    fix: "Start a server on a home that is not inert to use T3 Connect.",
  };
});

export const layerConnectReachability = Layer.unwrap(
  Effect.map(InertMode, (inert): typeof ConnectReachability.layer =>
    inert.enabled
      ? Layer.succeed(ConnectReachability.ConnectReachability, {
          check: unreachable(),
          latest: Effect.succeedNone,
        })
      : ConnectReachability.layer,
  ),
);

/**
 * In the mode the resource monitor is looked for nowhere, so its supervisor starts no process. Left
 * to the real lookup, a binary beside the executable or in a source checkout is tried at construction,
 * and each try is a refusal the rehearsal reports.
 */
export const layerResourceMonitorBinary = Layer.unwrap(
  Effect.all([
    Effect.serviceOption(InertMode),
    HostProcess.Platform,
    HostProcess.Architecture,
  ]).pipe(
    Effect.map(([mode, platform, architecture]): typeof ResourceMonitorBinary.layer =>
      Option.isSome(mode) && mode.value.enabled
        ? Layer.succeed(ResourceMonitorBinary.ResourceMonitorBinary, {
            resolve: Effect.fail(
              new ResourceMonitorBinary.ResourceMonitorBinaryNotFound({
                platform,
                architecture,
                candidates: [],
              }),
            ),
          })
        : ResourceMonitorBinary.layer,
    ),
  ),
);
