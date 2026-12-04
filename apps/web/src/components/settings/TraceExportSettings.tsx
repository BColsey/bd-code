import { useState } from "react";
import { T, useGT, Var } from "gt-react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export type ReceiverState =
  | { readonly kind: "off" }
  | { readonly kind: "invalid" }
  | { readonly kind: "on"; readonly host: string };

/** The server's reading of the address (`@bdcode/otel`), repeated here so the web bundle stays small. */
export function describeReceiver(raw: string | undefined): ReceiverState {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return { kind: "off" };
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "invalid" };
    if (url.username !== "" || url.password !== "") return { kind: "invalid" };
    return { kind: "on", host: url.host };
  } catch {
    return { kind: "invalid" };
  }
}

export function TraceExportSettings() {
  const receiver = useScopedSettings((settings) => settings.traceExportReceiver) ?? "";
  const mixed = useScopedSettingsMixed(["traceExportReceiver"]);
  // The field starts over on a scope switch or when the saved value changes from elsewhere.
  return <TraceExportFields key={mixed ? "mixed" : receiver} receiver={receiver} mixed={mixed} />;
}

function TraceExportFields({ receiver, mixed }: { receiver: string; mixed: boolean }) {
  const gt = useGT();
  const updateSettings = useUpdateScopedSettings();
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const value = mixed ? "" : (draft ?? receiver);
  const state = describeReceiver(mixed ? "" : (draft ?? receiver));

  const save = (next: string) => {
    const trimmed = next.trim();
    if (describeReceiver(trimmed).kind === "invalid") {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(null);
    if (!mixed && trimmed === receiver) return;
    void updateSettings({ traceExportReceiver: trimmed });
  };

  return (
    <SettingsSection id="trace-export" title={gt("Trace export")}>
      <SettingsRow
        serverScoped
        settingKeys={["traceExportReceiver"]}
        title={gt("Receiver address")}
        description={gt(
          "An http or https address of an OpenTelemetry (OTLP/HTTP) traces receiver, such as a collector you run. While it is set, BD Code sends the same span records it writes to its local trace log: operations that failed or took 250 ms or more, with their timing, attributes and error messages. Credentials are removed before a record exists. Nothing is sent while this is empty.",
        )}
        status={
          state.kind === "on" ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
              <T>
                Exporting to <Var>{state.host}</Var>
              </T>
            </span>
          ) : state.kind === "invalid" ? (
            <span className="text-xs text-destructive">
              <T>Not exporting: the address is not http or https.</T>
            </span>
          ) : undefined
        }
        control={
          <Input
            aria-label={gt("Receiver address")}
            aria-invalid={invalid || state.kind === "invalid"}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            inputMode="url"
            placeholder={gt("https://collector.example:4318")}
            disabled={mixed}
            value={value}
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
            }}
            onBlur={(event) => save(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                save((event.target as HTMLInputElement).value);
              }
            }}
            className="w-full"
          />
        }
      >
        <p className={cn("text-xs text-muted-foreground", invalid && "text-destructive")}>
          {invalid ? (
            <T>
              Enter an http or https address, without a user name or password, or leave it empty to
              stop exporting.
            </T>
          ) : (
            <T>Empty means off. Clear the address to stop; the last records leave when you save.</T>
          )}
        </p>
      </SettingsRow>
      <SettingsRow
        title={gt("Local trace log")}
        description={gt(
          "BD Code always keeps this log on the machine that runs the server, in userdata/logs/trace.log, rotated at 5 MiB. Read it with bdcode trace show in a terminal, follow it with bdcode trace tail, or copy it for a bug report with bdcode trace export.",
        )}
        control={
          <Badge variant="secondary" size="sm">
            <T>Always on</T>
          </Badge>
        }
      />
    </SettingsSection>
  );
}
