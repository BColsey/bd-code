import { useAtomValue } from "@effect/atom-react";
import { T, Var } from "gt-react";
import { Link } from "@tanstack/react-router";

import { describeReceiver } from "../settings/TraceExportSettings";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { primaryServerSettingsAtom } from "../../state/server";

/**
 * bd/specs/trace.md: while a receiver is set, the export is visible on every screen. The badge
 * names the host and links to the setting; the status dot is a warning colour on purpose.
 */
export function SidebarTraceExportBadge() {
  const receiver = useAtomValue(primaryServerSettingsAtom).traceExportReceiver ?? "";
  const state = describeReceiver(receiver);
  if (state.kind !== "on") return null;
  return (
    <div className="ml-1 flex h-7 items-center">
      <Tooltip>
        <TooltipTrigger
          render={
            <Link to="/settings/diagnostics" hash="trace-export">
              <Badge data-trace-export="on" size="sm" variant="warning">
                <span className="mr-1 size-1.5 rounded-full bg-warning" aria-hidden="true" />
                <T>Trace export on</T>
              </Badge>
            </Link>
          }
        />
        <TooltipPopup side="bottom">
          <T>
            Span records go to <Var>{state.host}</Var>. Change or clear it under Trace export.
          </T>
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}
