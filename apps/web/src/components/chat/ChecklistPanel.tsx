import type { OrchestrationV2PlanStep, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CircleCheckIcon, CircleDotIcon, CircleIcon, ListChecksIcon } from "lucide-react";
import { type ReactNode, memo } from "react";

import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Skeleton } from "../ui/skeleton";
import { useServerConfigs, useQuietThreadProjection } from "~/state/entities";
import { checklistProgress, currentChecklist } from "./checklist.logic";

function StateView({
  icon,
  title,
  description,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
}) {
  return (
    <Empty size="compact" className="scrollbar-gutter-both overflow-y-auto">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

const StepGlyph = memo(function StepGlyph({
  status,
}: {
  readonly status: OrchestrationV2PlanStep["status"];
}) {
  const gt = useGT();
  if (status === "completed") {
    return (
      <CircleCheckIcon
        aria-label={gt("Completed", { $context: "a checklist step" })}
        className="mt-0.5 size-4 shrink-0 text-success-foreground"
      />
    );
  }
  if (status === "running") {
    return (
      <CircleDotIcon
        aria-label={gt("In progress", { $context: "a checklist step" })}
        className="mt-0.5 size-4 shrink-0 text-primary"
      />
    );
  }
  return (
    <CircleIcon
      aria-label={gt("Pending", { $context: "a checklist step" })}
      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
    />
  );
});

const StepRow = memo(function StepRow({ step }: { readonly step: OrchestrationV2PlanStep }) {
  return (
    <li
      className="flex items-start gap-2 py-1"
      aria-current={step.status === "running" ? "step" : undefined}
    >
      <StepGlyph status={step.status} />
      <span
        className={
          step.status === "completed"
            ? "text-muted-foreground line-through"
            : step.status === "running"
              ? "font-medium"
              : undefined
        }
      >
        {step.text}
      </span>
    </li>
  );
});

function EnabledChecklistPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const structure = useQuietThreadProjection(threadRef);
  const projection = structure === null ? null : structure.projection;
  const checklist = projection === null ? null : currentChecklist(projection.plans);
  if (projection === null) {
    return (
      <div
        className="flex flex-col gap-2 p-3"
        role="status"
        aria-label={gt("Loading the checklist")}
      >
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }
  if (checklist === null) {
    return (
      <StateView
        icon={<ListChecksIcon />}
        title={gt("No checklist yet")}
        description={gt(
          "Ask the agent to outline its steps as a to-do list. It shows here as each step completes.",
        )}
      />
    );
  }
  const { steps } = checklist;
  const { done, total } = checklistProgress(steps);
  return (
    <div
      className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
      aria-label={gt("Checklist")}
    >
      <header className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium">
          <T>Checklist</T>
        </h2>
        <span className="text-xs text-muted-foreground tabular-nums">
          {gt("{done} of {total} done", { done, total })}
        </span>
      </header>
      {checklist.explanation ? (
        <p className="text-xs text-muted-foreground">{checklist.explanation}</p>
      ) : null}
      <ol className="flex flex-col text-sm">
        {steps.map((step) => (
          <StepRow key={step.id} step={step} />
        ))}
      </ol>
    </div>
  );
}

/** The Checklist tab: the thread's to-do list, from the same plans the timeline's task rows read. */
export function ChecklistPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const configs = useServerConfigs();
  if (configs.get(threadRef.environmentId) === undefined) {
    return (
      <StateView
        icon={<ListChecksIcon />}
        title={gt("Checklist unavailable")}
        description={gt("The thread's environment is not available.")}
      />
    );
  }
  return <EnabledChecklistPanel threadRef={threadRef} />;
}
