import { CommandId, EventId, TurnItemId, type OrchestrationV2Run } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as EventSink from "./EventSink.ts";

export const writeCooldownNotice = Effect.fn("ProviderCooldown.writeNotice")(function* (
  run: OrchestrationV2Run,
) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  yield* sink.commitCommand({
    commandId: CommandId.make(`command:provider-cooldown:${run.id}`),
    commandType: "provider-cooldown.wait",
    threadId: run.threadId,
    acceptedAt: now,
    effects: [],
    events: [
      {
        id: EventId.make(`event:provider-cooldown:${run.id}`),
        type: "turn-item.updated",
        threadId: run.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make(`turn-item:provider-cooldown:${run.id}`),
          threadId: run.threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          providerThreadId: run.providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          status: "completed",
          title: "Waiting for provider",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "system_notice",
          level: "info",
          message: `${run.providerInstanceId} is temporarily rate-limited. This request will start when the provider cooldown expires.`,
        },
      },
    ],
  });
});
