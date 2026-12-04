import { Link } from "@tanstack/react-router";
import { T, msg, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  CalendarClockIcon,
  ChartNoAxesColumnIcon,
  type LucideIcon,
  MessageSquareTextIcon,
} from "lucide-react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { SidebarInset } from "~/components/ui/sidebar";
import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { usePullRequestsSupported } from "~/state/environments";

interface ServiceRow {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly to: "/board" | "/usage" | "/pull-requests" | "/settings/scheduled-tasks";
  readonly icon: LucideIcon;
}

/** Each service, with where its page is. Labels resolve where they render. */
export const SERVICES: ReadonlyArray<ServiceRow> = [
  {
    id: "board",
    title: msg("Board"),
    description: msg(
      "What the agents in this environment's threads are doing, posted for each other.",
    ),
    to: "/board",
    icon: MessageSquareTextIcon,
  },
  {
    id: "usage",
    title: msg("Usage"),
    description: msg("Token use and rate limits across providers."),
    to: "/usage",
    icon: ChartNoAxesColumnIcon,
  },
  {
    id: "pull-requests",
    title: msg("Pull requests"),
    description: msg("Open, review and merge this machine's pull requests."),
    to: "/pull-requests",
    icon: PullRequestGlyph.pullRequest,
  },
  {
    id: "scheduled-tasks",
    title: msg("Scheduled tasks"),
    description: msg("Prompts that run on a timer or from a webhook."),
    to: "/settings/scheduled-tasks",
    icon: CalendarClockIcon,
  },
];

const ROW_CLASS =
  "flex items-start gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** One row per service this environment offers, each opening its page. */
export function ServicesPage() {
  const gt = useGT();
  const resolve = useMessages();
  const pullRequestsSupported = usePullRequestsSupported();
  return (
    <SidebarInset
      className="scrollbar-gutter-both h-dvh min-h-0 overflow-y-auto overscroll-y-none"
      {...workspaceAreaProps("services", 1, gt("Services"))}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt("Services breadcrumb")} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Services</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 sm:p-6">
          <p className="text-sm text-muted-foreground">
            <T>Each page shows one part of what this environment does.</T>
          </p>
          <ul className="flex flex-col gap-2" aria-label={gt("Services")}>
            {SERVICES.map((row) => {
              const Icon = row.icon;
              return (
                <li key={row.id}>
                  {row.id === "pull-requests" && !pullRequestsSupported ? (
                    <div
                      className={`${ROW_CLASS} cursor-not-allowed opacity-60`}
                      aria-disabled="true"
                    >
                      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-sm font-medium">{resolve(row.title)}</span>
                        <span className="text-xs text-muted-foreground">
                          {gt("This environment does not offer pull requests.")}
                        </span>
                      </span>
                    </div>
                  ) : (
                    <Link to={row.to} className={ROW_CLASS}>
                      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-sm font-medium">{resolve(row.title)}</span>
                        <span className="text-xs text-muted-foreground">
                          {resolve(row.description)}
                        </span>
                      </span>
                      <ArrowUpRightIcon
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      />
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </SidebarInset>
  );
}
