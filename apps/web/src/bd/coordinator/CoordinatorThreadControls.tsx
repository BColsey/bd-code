import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthSourceControlWriteScope,
  type CoordinatorSkillCheck,
  type MergeApproval,
  type ScopedThreadRef,
  type ThreadStartedBy,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { TriangleAlertIcon, UserIcon } from "lucide-react";
import { useState } from "react";

import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { coordinatorThreadStatus, decideCoordinatorMerge } from "./state";

/** The thread header's coordinator parts: who started it, held merges, and the skill check. */
export function CoordinatorThreadControls({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const startedBy = useQuietThreadShell(threadRef)?.startedBy ?? null;
  const status = useEnvironmentQuery(
    coordinatorThreadStatus({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  ).data;
  const approvals = status?.mergeApprovals ?? [];
  const skill = status?.skill ?? null;
  return (
    <>
      {startedBy !== null ? <StartedByBadge startedBy={startedBy} /> : null}
      {approvals.length > 0 ? <MergeApprovals threadRef={threadRef} approvals={approvals} /> : null}
      {skill !== null && skill.status !== "same" ? <SkillWarning skill={skill} /> : null}
    </>
  );
}

function StartedByBadge({ startedBy }: { readonly startedBy: ThreadStartedBy }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="info" size="sm" className="shrink-0" />}>
        <T>
          Started by <Var>{startedBy.label}</Var>
        </T>
      </TooltipTrigger>
      <TooltipPopup side="top">
        {startedBy.kind === "thread" ? (
          <T>
            Started through MCP by the thread <Var>{startedBy.label}</Var>.
          </T>
        ) : (
          <T>
            Started through MCP by the outside agent signed in as <Var>{startedBy.label}</Var>.
          </T>
        )}
      </TooltipPopup>
    </Tooltip>
  );
}

/** For the sidebar's thread hover card. */
export function StartedByDetail({
  startedBy,
}: {
  readonly startedBy: ThreadStartedBy | null | undefined;
}) {
  if (startedBy == null) return null;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <UserIcon className="size-3 shrink-0 stroke-muted-foreground" />
      <div className="min-w-0 truncate text-foreground/75">
        <T>
          Started by <Var>{startedBy.label}</Var>
        </T>
      </div>
    </div>
  );
}

function MergeApprovals({
  threadRef,
  approvals,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly approvals: ReadonlyArray<MergeApproval>;
}) {
  const gt = useGT();
  const pending = approvals.filter((approval) => approval.status === "pending").length;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Badge variant={pending > 0 ? "warning" : "outline"} size="sm" render={<button />} />
        }
      >
        <PullRequestGlyph.merged aria-hidden />
        {pending > 0
          ? gt("{count, plural, =1 {Merge waits for you} other {{count} merges wait for you}}", {
              count: pending,
            })
          : gt("Merge approved")}
      </PopoverTrigger>
      <PopoverPopup width="md" align="end" padding="compact">
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-xs text-muted-foreground">
            <T>
              The coordinator cannot merge until you approve here. An approval covers this head and
              merge method once; a new push needs a new approval.
            </T>
          </p>
          {approvals.map((approval) => (
            <MergeApprovalRow key={approval.id} threadRef={threadRef} approval={approval} />
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function MergeApprovalRow({
  threadRef,
  approval,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly approval: MergeApproval;
}) {
  const gt = useGT();
  const canDecide = useEnvironmentScope(threadRef.environmentId, AuthSourceControlWriteScope);
  const decide = useAtomCommand(decideCoordinatorMerge, { reportFailure: false });
  const [saving, setSaving] = useState(false);
  const refresh = useEnvironmentQuery(
    coordinatorThreadStatus({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  ).refresh;
  const send = async (decision: "approve" | "decline") => {
    setSaving(true);
    const result = await decide({
      environmentId: threadRef.environmentId,
      input: { approvalId: approval.id, decision },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not save the decision"),
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
    refresh();
  };
  const name = `${approval.repository}#${approval.number}`;
  const head = approval.headSha.slice(0, 7);
  return (
    <div className="flex flex-col gap-1.5">
      <a
        className="truncate font-medium underline-offset-2 hover:underline"
        href={approval.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {name}
      </a>
      <span className="text-xs text-muted-foreground">
        {approval.method === null
          ? gt("At {head}, default merge method", { head })
          : gt("At {head}, {method} merge", { head, method: approval.method })}
      </span>
      <div className="flex items-center gap-2">
        {approval.status === "pending" ? (
          <>
            <Button size="xs" disabled={!canDecide || saving} onClick={() => send("approve")}>
              <T>Approve merge</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canDecide || saving}
              onClick={() => send("decline")}
            >
              <T>Decline</T>
            </Button>
          </>
        ) : (
          <>
            <span className="text-xs text-muted-foreground">
              <T>Approved. The coordinator can merge it once.</T>
            </span>
            <Button
              size="xs"
              variant="outline"
              disabled={!canDecide || saving}
              onClick={() => send("decline")}
            >
              <T>Take back</T>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function SkillWarning({ skill }: { readonly skill: CoordinatorSkillCheck }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="warning" size="sm" className="shrink-0" />}>
        <TriangleAlertIcon aria-hidden />
        {skill.status === "unverifiable" ? <T>Skill not checked</T> : <T>Skill differs</T>}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {skill.status === "missing" ? (
          <T>
            The bd-coordinator skill is missing at <Var>{skill.installedPath}</Var>. Install the
            reviewed copy before trusting this coordinator.
          </T>
        ) : skill.status === "differs" ? (
          <T>
            The bd-coordinator skill at <Var>{skill.installedPath}</Var> differs from the copy BD
            Code reviewed. Reinstall it, or review the change.
          </T>
        ) : (
          <T>
            This build of BD Code has no reviewed copy of the bd-coordinator skill to compare with{" "}
            <Var>{skill.installedPath}</Var>.
          </T>
        )}
      </TooltipPopup>
    </Tooltip>
  );
}
