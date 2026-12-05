// Settings > Plugins (guide 5.7): the plugin list, the two-step install with its consent screen, and
// the helper-process switch. Every change goes to this computer's server, which decides again.
import * as Schema from "effect/Schema";
import { T, Var, useGT, useMessages } from "gt-react";
import { type FormEvent, useEffect, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";

import {
  getAppModalReturnThreadTarget,
  useCloseAppModal,
} from "~/components/sidebar/mainAppLocation";
import { type BdPluginRecord, PluginApiError, type PrepareInput, type PrepareResult } from "./api";
import {
  CONTENT_NOTE,
  CONTENT_WITHOUT_NETWORK_NOTE,
  PERMISSION_LABELS,
  SEALED_FRAME_NOTE,
  STATE_LABELS,
  TRUST_DESCRIPTIONS,
  TRUST_LABELS,
} from "./labels";
import { openPluginPanel } from "./openPluginPanel";
import { canLoad, pluginApi, usePluginConnectionKey, usePluginStore } from "./store";

const isApiError = Schema.is(PluginApiError);

const refresh = () => usePluginStore.getState().refresh(pluginApi);

/** A refusal for want of `terminal:operate` names what the session is missing. */
function useErrorText() {
  const gt = useGT();
  return (error: unknown) =>
    isApiError(error) && error.status === 403
      ? gt(
          "This needs a session that may run programs on this computer. Helper processes and full-trust plugins run code with your user rights. ({reason})",
          { reason: error.reason },
        )
      : error instanceof Error
        ? error.message
        : String(error);
}

const hasPanel = (plugin: BdPluginRecord) =>
  plugin.manifest.slots.some((slot) => slot !== "thread-toolbar");

export function PluginSettings() {
  const gt = useGT();
  const connectionKey = usePluginConnectionKey();
  const plugins = usePluginStore((state) => state.plugins);
  const pluginsDir = usePluginStore((state) => state.pluginsDir);
  const loaded = usePluginStore((state) => state.loaded);
  const listError = usePluginStore((state) => state.error);
  const [prepared, setPrepared] = useState<PrepareResult | null>(null);
  const errorText = useErrorText();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the plugin list from the server when the page opens, so changes on disk show up
  useEffect(() => {
    if (connectionKey !== null) void refresh();
  }, [connectionKey]);

  const prepare = async (input: PrepareInput) => {
    try {
      setPrepared(await pluginApi.prepare(input));
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt("BD Code could not read the plugin"),
        description: errorText(error),
      });
    }
  };

  return (
    <SettingsPageContainer>
      <SettingsSection id="plugins-install" title={gt("Install a plugin")}>
        <InstallRow onPrepared={setPrepared} />
        <HelperProcessesRow />
      </SettingsSection>
      <SettingsSection id="plugins" title={gt("Plugins")}>
        {listError !== null ? (
          <p role="alert" className="px-4 py-3 text-sm text-destructive">
            <T>
              BD Code could not read the plugin list: <Var>{listError}</Var>
            </T>
          </p>
        ) : !loaded ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Loading plugins…</T>
          </p>
        ) : plugins.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            {pluginsDir === null ? (
              <T>No plugins yet. Install one above.</T>
            ) : (
              <T>
                No plugins yet. Install one above. Plugins are kept in{" "}
                <code>
                  <Var>{pluginsDir}</Var>
                </code>
                .
              </T>
            )}
          </p>
        ) : (
          plugins.map((plugin) => (
            <PluginRow key={plugin.manifest.id} plugin={plugin} onPrepare={prepare} />
          ))
        )}
      </SettingsSection>
      {prepared === null ? null : (
        <ConsentDialog prepared={prepared} onClose={() => setPrepared(null)} />
      )}
    </SettingsPageContainer>
  );
}

function InstallRow({ onPrepared }: { readonly onPrepared: (result: PrepareResult) => void }) {
  const gt = useGT();
  const errorText = useErrorText();
  const [source, setSource] = useState("");
  const [link, setLink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = source.trim();
    if (trimmed.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      onPrepared(await pluginApi.prepare({ source: trimmed, ...(link ? { link: true } : {}) }));
      setSource("");
    } catch (caught) {
      setError(errorText(caught));
    }
    setBusy(false);
  };
  return (
    <SettingsRow
      title={gt("Source")}
      description={gt(
        "github:owner/repo, an https or ssh git address, or a folder on this computer. You see what the plugin asks for before anything is installed.",
      )}
    >
      <form className="mt-2 grid gap-2" onSubmit={(event) => void submit(event)}>
        <div className="flex gap-2">
          <Input
            value={source}
            onChange={(event) => setSource(event.target.value)}
            placeholder={gt("github:owner/repo or /path/to/plugin")}
            aria-label={gt("Plugin source")}
            disabled={busy}
          />
          <Button type="submit" disabled={busy || source.trim().length === 0}>
            <T>Continue</T>
          </Button>
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Checkbox checked={link} onCheckedChange={(checked) => setLink(checked === true)} />
          <T>
            Link a local folder instead of copying it (for plugin development; its files are not
            checked)
          </T>
        </label>
        {error === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </form>
    </SettingsRow>
  );
}

function HelperProcessesRow() {
  const gt = useGT();
  const errorText = useErrorText();
  const connectionKey = usePluginConnectionKey();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the helper-process setting from the plugin host's own file on the server
  useEffect(() => {
    if (connectionKey === null) return;
    let cancelled = false;
    pluginApi.settings().then(
      (settings) => !cancelled && setEnabled(settings.helperProcesses),
      (caught: unknown) => !cancelled && setError(errorText(caught)),
    );
    return () => {
      cancelled = true;
    };
  }, [connectionKey, errorText]);

  const change = async (next: boolean) => {
    setError(null);
    try {
      setEnabled((await pluginApi.setSettings({ helperProcesses: next })).helperProcesses);
      await refresh();
    } catch (caught) {
      setError(errorText(caught));
    }
  };
  return (
    <SettingsRow
      title={gt("Helper processes")}
      description={gt(
        "Some plugins start a program on this computer, with your user rights. While this is off, none of them run. Off by default.",
      )}
      status={error === null ? undefined : <span className="text-destructive">{error}</span>}
      control={
        <Switch
          checked={enabled === true}
          disabled={enabled === null}
          onCheckedChange={(checked) => void change(Boolean(checked))}
          aria-label={gt("Allow helper processes")}
        />
      }
    />
  );
}

function PluginRow({
  plugin,
  onPrepare,
}: {
  readonly plugin: BdPluginRecord;
  readonly onPrepare: (input: PrepareInput) => Promise<void>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const errorText = useErrorText();
  const closeAppModal = useCloseAppModal();
  const misbehaving = usePluginStore((state) => state.misbehaving);
  const [removing, setRemoving] = useState(false);
  const { manifest, bd } = plugin;
  const id = manifest.id;
  const act = (run: () => Promise<unknown>) => async () => {
    try {
      await run();
      await refresh();
    } catch (error) {
      toastManager.add({ type: "error", title: manifest.name, description: errorText(error) });
    }
  };
  // Opens the panel on the thread Settings opened over, then leaves Settings so the panel is seen.
  const open = () => {
    const target = getAppModalReturnThreadTarget();
    openPluginPanel(plugin, target?.kind === "server" ? target.threadRef : null);
    closeAppModal();
  };
  const reviewable = bd.state === "needs-consent" || bd.state === "changed-on-disk";
  const updatable = bd.install !== undefined && bd.install.kind !== "link";
  return (
    <SettingsRow
      title={
        <span className="flex flex-wrap items-center gap-2">
          {manifest.name}
          <span className="text-xs font-normal text-muted-foreground">{manifest.version}</span>
          <Badge variant={bd.trust === "full-trust" ? "warning" : "outline"}>
            {messages(TRUST_LABELS[bd.trust])}
          </Badge>
          {bd.state === "ready" ? null : (
            <Badge variant="error">{messages(STATE_LABELS[bd.state])}</Badge>
          )}
          {misbehaving.has(id) ? (
            <Badge variant="error">
              <T>Closed: tried to leave its page</T>
            </Badge>
          ) : null}
        </span>
      }
      description={manifest.description}
      control={
        <Switch
          checked={plugin.enabled}
          onCheckedChange={(checked) =>
            void act(() => pluginApi.setEnabled(id, Boolean(checked)))()
          }
          aria-label={gt("Enable {plugin}", { plugin: manifest.name })}
        />
      }
    >
      <div className="mt-2 grid gap-1 text-xs text-muted-foreground">
        {bd.problem === undefined ? null : <p className="text-destructive">{bd.problem}</p>}
        <p>{messages(TRUST_DESCRIPTIONS[bd.trust])}</p>
        <PermissionList permissions={bd.grant.legacy ? [] : bd.grant.permissions} />
        {bd.network.length > 0 ? (
          <p>
            <T>
              Web addresses: <Var>{bd.network.join(", ")}</Var>
            </T>
          </p>
        ) : null}
        <SourceLine plugin={plugin} />
        <div className="mt-1 flex flex-wrap gap-2">
          {canLoad(plugin, new Set()) && hasPanel(plugin) ? (
            <Button size="xs" variant="outline" onClick={open}>
              <T>Open</T>
            </Button>
          ) : null}
          {reviewable ? (
            <Button size="xs" variant="outline" onClick={() => void onPrepare({ review: id })}>
              <T>Review</T>
            </Button>
          ) : null}
          {updatable ? (
            <Button size="xs" variant="ghost" onClick={() => void onPrepare({ update: id })}>
              <T>Check for update</T>
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={() => setRemoving(true)}>
            <T>Remove</T>
          </Button>
        </div>
      </div>
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{manifest.name}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Its files, its saved settings and your consent are deleted from this computer.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setRemoving(false);
                void act(() => pluginApi.uninstall(id))();
              }}
            >
              <T>Remove plugin</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsRow>
  );
}

function PermissionList({ permissions }: { readonly permissions: ReadonlyArray<string> }) {
  const messages = useMessages();
  if (permissions.length === 0) return null;
  return (
    <ul className="list-inside list-disc">
      {permissions.map((permission) => (
        <li key={permission}>
          {PERMISSION_LABELS[permission] === undefined
            ? permission
            : messages(PERMISSION_LABELS[permission])}
        </li>
      ))}
    </ul>
  );
}

function SourceLine({ plugin }: { readonly plugin: BdPluginRecord }) {
  const { install, generatedBy } = plugin.bd;
  return (
    <>
      {install === undefined ? null : install.kind === "git" ? (
        <p>
          <T>
            From <Var>{install.source}</Var> at commit{" "}
            <Var>{install.commit?.slice(0, 12) ?? "?"}</Var>
          </T>
        </p>
      ) : install.kind === "link" ? (
        <p>
          <T>
            Linked to <Var>{install.source}</Var>, for development. Its files are not checked.
          </T>
        </p>
      ) : (
        <p>
          <T>
            Copied from <Var>{install.source}</Var>
          </T>
        </p>
      )}
      {generatedBy === undefined ? null : (
        <p>
          <T>
            Made by <Var>{generatedBy.tool}</Var> <Var>{generatedBy.version}</Var>
          </T>
        </p>
      )}
    </>
  );
}

/** The consent screen: what the user agrees to, from `prepare`, sent back as its digest. */
export function ConsentDialog({
  prepared,
  onClose,
}: {
  readonly prepared: PrepareResult;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { terms, plugin, install } = prepared;
  const sealed = terms.trust === "panel" || terms.trust === "connected-panel";
  const content = terms.permissions.includes("events:content") && terms.apiVersion === 2;

  const cancel = () => {
    void pluginApi.cancel(prepared.stagingId).catch(() => {});
    onClose();
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await pluginApi.confirm(prepared.stagingId, prepared.termsDigest);
      await refresh();
      onClose();
    } catch (caught) {
      setError(errorText(caught));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && cancel()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {prepared.mode === "install" ? (
              <T>
                Install <Var>{plugin.name}</Var> <Var>{plugin.version}</Var>?
              </T>
            ) : prepared.mode === "update" ? (
              <T>
                Update <Var>{plugin.name}</Var> to <Var>{plugin.version}</Var>?
              </T>
            ) : (
              <T>
                Allow <Var>{plugin.name}</Var> <Var>{plugin.version}</Var> as it is now?
              </T>
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3 text-sm">
            <div className="flex items-center gap-2">
              <Badge variant={terms.trust === "full-trust" ? "warning" : "outline"}>
                {messages(TRUST_LABELS[terms.trust])}
              </Badge>
              {plugin.author === undefined ? null : (
                <span className="text-muted-foreground">
                  <T>
                    by <Var>{plugin.author}</Var>
                  </T>
                </span>
              )}
            </div>
            <p
              className={
                terms.trust === "full-trust" || terms.trust === "helper-process"
                  ? "font-medium text-warning-foreground"
                  : undefined
              }
            >
              {messages(TRUST_DESCRIPTIONS[terms.trust])}
            </p>
            {terms.apiVersion === 2 ? (
              terms.permissions.length === 0 ? (
                <p className="text-muted-foreground">
                  <T>It asks for no permissions.</T>
                </p>
              ) : (
                <div>
                  <p className="font-medium">
                    <T>It may:</T>
                  </p>
                  <PermissionList permissions={terms.permissions} />
                </div>
              )
            ) : null}
            {terms.network.length > 0 ? (
              <div>
                <p className="font-medium">
                  <T>It may make web requests to:</T>
                </p>
                <ul className="list-inside list-disc">
                  {terms.network.map((origin) => (
                    <li key={origin}>
                      <code>{origin}</code>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {terms.helper === null ? null : (
              <div>
                <p className="font-medium">
                  <T>The program it runs:</T>
                </p>
                <code className="block break-all">
                  {[terms.helper.command, ...terms.helper.args].join(" ")}
                </code>
                {terms.helper.envNames.length > 0 ? (
                  <p className="text-muted-foreground">
                    <T>
                      With these variables set: <Var>{terms.helper.envNames.join(", ")}</Var>
                    </T>
                  </p>
                ) : null}
              </div>
            )}
            {content ? (
              <p>
                {messages(terms.network.length > 0 ? CONTENT_NOTE : CONTENT_WITHOUT_NETWORK_NOTE)}
              </p>
            ) : null}
            {sealed ? <p className="text-muted-foreground">{messages(SEALED_FRAME_NOTE)}</p> : null}
            <p className="text-muted-foreground">
              {install.commit === undefined ? (
                <T>
                  Source: <Var>{install.source}</Var>
                </T>
              ) : (
                <T>
                  Source: <Var>{install.source}</Var> at commit{" "}
                  <Var>{install.commit.slice(0, 12)}</Var>
                </T>
              )}
            </p>
            {prepared.consent.reasons.length > 0 && prepared.mode !== "install" ? (
              <ul className="list-inside list-disc text-muted-foreground">
                {prepared.consent.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ) : null}
            {error === null ? null : (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={cancel}>
            <T>Cancel</T>
          </Button>
          <Button
            variant={terms.trust === "full-trust" ? "destructive" : "default"}
            disabled={busy}
            onClick={() => void confirm()}
          >
            {prepared.mode === "install"
              ? gt("Install")
              : prepared.mode === "update"
                ? gt("Update")
                : gt("Allow")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
