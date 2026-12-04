import { expect } from "e2e";
import {
  CommandId,
  MessageId,
  ProjectSnapshot,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const smokeDelegation = Effect.fn("scenario.smokeDelegation")(function* (origin: string) {
  const issued = yield* makeState(T3_HOME).cli(["auth", "session", "issue", "--token-only"]);
  const { projects } = yield* HttpClient.execute(
    HttpClientRequest.get(`${origin}/api/projects`).pipe(
      HttpClientRequest.bearerToken(issued.stdout.trim()),
    ),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(ProjectSnapshot)),
    Effect.provide(FetchHttpClient.layer),
  );
  const client = yield* rpcClient(T3_HOME, origin);
  yield* client["server.updateSettings"]({
    patch: {
      delegation: { enabled: true, implementationConcurrency: 2, implementationTaskBudget: 2 },
    },
  });
  const owner = ThreadId.make("bd-delegation-smoke");
  const modelSelection = { instanceId: ProviderInstanceId.make("devReplay"), model: "approval" };
  yield* client["orchestration.dispatchCommand"]({
    type: "thread.create",
    commandId: CommandId.make("smoke:create"),
    threadId: owner,
    projectId: projects.find((project) => project.title === "delegation-demo")!.id,
    title: "Delegation smoke",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  // Hold the coordinator before its provider starts; its real child runs use the free Replay agent.
  yield* client["orchestration.dispatchCommand"]({
    type: "message.dispatch",
    commandId: CommandId.make("smoke:parent"),
    threadId: owner,
    messageId: MessageId.make("message:smoke:parent"),
    text: "Coordinate two writers",
    attachments: [],
    dispatchMode: { type: "defer_start", workspaceStrategy: { type: "root" } },
    createdBy: "user",
    creationSource: "web",
  });
  const parent = yield* client["orchestration.getThreadProjection"]({ threadId: owner });
  const run = parent.runs[0]!;
  for (const title of ["First writer", "Waiting writer"])
    yield* client["orchestration.dispatchCommand"]({
      type: "delegated_task.request",
      commandId: CommandId.make(`smoke:${title}`),
      parentThreadId: owner,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId!,
      task: title,
      title,
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
    });
  yield* client["orchestration.subscribeThread"]({ threadId: owner }).pipe(
    Stream.filter((frame) =>
      frame.kind === "snapshot"
        ? frame.projection.subagents.some((task) => task.progress?.includes("workspace is owned"))
        : frame.kind === "event" &&
          frame.event.type === "subagent.updated" &&
          Boolean(frame.event.payload.progress?.includes("workspace is owned")),
    ),
    Stream.runHead,
  );
  const queued = yield* client["orchestration.getThreadProjection"]({ threadId: owner });
  const admitted = queued.subagents.find((task) => task.delegation?.state === "admitted")!;
  const childId = admitted.childThreadId!;
  yield* client["orchestration.subscribeThread"]({ threadId: childId }).pipe(
    Stream.filter((frame) =>
      frame.kind === "snapshot"
        ? frame.projection.runtimeRequests.some((request) => request.status === "pending")
        : frame.kind === "event" &&
          frame.event.type === "runtime-request.updated" &&
          frame.event.payload.status === "pending",
    ),
    Stream.runHead,
  );
  return { threadId: owner };
}, Effect.scoped);

test(
  "delegation limits save independently and survive reloading the real app",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("delegation-demo");
    await t3.open("/settings/providers");
    const toggle = browser.locator('[role="switch"][aria-label="Queue delegated tasks"]');
    await screen.getByRole("heading", "Providers", { exact: true }).waitFor();
    await browser.evaluate(() => {
      document
        .querySelector('[aria-label="Queue delegated tasks"]')
        ?.scrollIntoView({ block: "center" });
      return null;
    });
    await toggle.click();
    const assessments = browser.locator('input[aria-label="Concurrent assessments"]');
    await assessments.fill("3");
    await assessments.press("Enter");
    const implementations = browser.locator('input[aria-label="Implementation task budget"]');
    await implementations.fill("0");
    await implementations.press("Enter");
    await app.screenshot("delegation-settings-desktop");
    await t3.open("/settings/providers");
    await browser.locator('input[aria-label="Concurrent assessments"]').click();
    await expect(screen.getByRole("switch", "Queue delegated tasks")).toBeChecked();
    await expect(screen.getByRole("textbox", "Concurrent assessments")).toHaveValue("3");
    await expect(screen.getByRole("textbox", "Concurrent implementations")).toHaveValue("2");
    await expect(screen.getByRole("textbox", "Implementation task budget")).toHaveValue("0");
    await browser.setViewport({ width: 390, height: 844 });
    await browser.locator('input[aria-label="Concurrent assessments"]').click();
    await app.screenshot("delegation-settings-phone");
    const owner = await runPromise(smokeDelegation(app.baseUrl ?? ""));
    await browser.setViewport({ width: 1280, height: 800 });
    await t3.open(owner);
    await screen.getByRole("button", "2 subagents", { exact: true }).tap();
    await expect(screen.getByText("Queued: workspace is owned", { exact: false })).toBeVisible();
    await app.screenshot("delegation-queue-ownership");
  },
);
