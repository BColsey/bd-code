import type { MergeRequest, Refusal } from "./policy.ts";

const threads = (count: number) => (count === 1 ? "1 thread" : `${count} threads`);

/** What a coordinator reads when a limit stops it: the limit, the count, and what to do now. */
export const refusalMessage = (refusal: Refusal): string => {
  switch (refusal.kind) {
    case "loop":
      return "BD Code refused: a thread a coordinator starts cannot use a coordinator as its provider. Name another provider instance from `orchestrator_capabilities`.";
    case "ambiguous-target":
      return `BD Code refused: driver \`${refusal.driver}\` could resolve to the coordinator. Pass \`target.providerInstanceId\` from \`orchestrator_capabilities\`.`;
    case "indirect":
      return `BD Code refused: a coordinator and the threads it starts cannot ${refusal.what}. Start threads with \`delegate_task\`, \`create_threads\` or \`bd_thread_launch\`, or ask the person.`;
    case "outside-tree":
      return "BD Code refused: a coordinator and the threads it starts can change only threads it started. Ask the person to change other threads.";
    case "auto-merge":
      return "BD Code refused: auto-merge would also merge commits pushed after a person approves. When the checks pass, call `pull_request_merge` without `auto`.";
    case "depth":
      return `BD Code refused: delegation depth limit is ${refusal.limit}, so this thread cannot start threads. Report back to the coordinator instead.`;
    case "daily":
      return `BD Code refused: daily token limit reached (${refusal.tokens} of ${refusal.limit} in the last 24 hours). Stop and tell the person; do not retry.`;
    case "active":
      return `BD Code refused: at most ${threads(refusal.limit)} may run at once; ${refusal.active} running, ${refusal.requested} requested. Wait for one to finish, then start the next. Nothing was started.`;
    case "hourly":
      return `BD Code refused: at most ${threads(refusal.limit)} may start per hour; ${refusal.started} started, ${refusal.requested} requested. Wait, or ask the person to raise the limit. Nothing was started.`;
  }
};

const prName = (request: MergeRequest) => `${request.repository}#${request.number}`;

export const mergeWaitMessage = (request: MergeRequest) =>
  `BD Code: merging ${prName(request)} needs a person's approval in BD Code, and it is now waiting there. Tell the person; call \`pull_request_merge\` again with the same arguments only after they approve. Do not retry before that.`;

export const mergeDeclinedMessage = (request: MergeRequest) =>
  `BD Code refused: a person declined merging ${prName(request)} at this head. Do not retry; ask the person what to do.`;
