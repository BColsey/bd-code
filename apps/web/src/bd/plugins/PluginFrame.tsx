import { useEffect, useState } from "react";
import { T, msg } from "gt-react";

import { m } from "~/i18n/messages";

import type { PluginPermission } from "@bdcode/kit/plugin-policy/manifest";
import type { BdPluginRecord, PluginApi } from "./api";
import type { BridgePlugin, PluginBridge } from "./bridge";
import { jailDocument } from "./jail";

/** A frame token lasts a few minutes; renewing each minute keeps an open panel's assets loading. */
const RENEW_EVERY_MS = 60_000;

export function bridgePluginOf(record: BdPluginRecord): BridgePlugin {
  return {
    id: record.manifest.id,
    name: record.manifest.name,
    apiVersion: record.bd.apiVersion,
    grant: {
      legacy: record.bd.grant.legacy,
      permissions: record.bd.grant.permissions as ReadonlyArray<PluginPermission>,
      subscriptions: record.manifest.subscriptions,
    },
    network: record.bd.network,
  };
}

type JailState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly document: string }
  | { readonly status: "failed"; readonly message: string };

/**
 * One plugin's panel. A version 2 panel loads inside its jail (see `jail.ts`), as `srcdoc` text or
 * from a short-lived frame URL. A version 1 plugin is full trust and loads in the app's origin, as it always did.
 */
export function PluginFrame({
  plugin,
  api,
  bridge,
  onNavigated,
  className,
}: {
  readonly plugin: BdPluginRecord;
  readonly api: PluginApi;
  readonly bridge: PluginBridge;
  readonly onNavigated: (pluginId: string) => void;
  readonly className?: string;
}) {
  const pluginId = plugin.manifest.id;
  const delivery = plugin.bd.delivery;
  // A frame URL that could not be renewed gets a new one, and the panel loads again.
  const [generation, setGeneration] = useState(0);
  const loadKey = `${pluginId}\u0000${delivery}\u0000${generation}`;
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly jail: JailState } | null>(
    null,
  );
  const jail: JailState = loaded?.key === loadKey ? loaded.jail : { status: "loading" };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the panel from the plugin server and keeps its frame token alive until unmount
  useEffect(() => {
    if (delivery !== "srcdoc" && delivery !== "frame") return;
    let cancelled = false;
    let token: string | null = null;
    let renew: ReturnType<typeof setInterval> | undefined;
    const settle = (state: JailState) => {
      if (!cancelled) setLoaded({ key: loadKey, jail: state });
    };
    const fail = (error: unknown) =>
      settle({ status: "failed", message: error instanceof Error ? error.message : String(error) });
    const show = (document: string | null) =>
      settle(
        document === null
          ? { status: "failed", message: m(msg("The panel's address cannot be confined.")) }
          : { status: "ready", document },
      );
    if (delivery === "srcdoc") {
      api.srcdoc(pluginId).then((html) => show(jailDocument({ kind: "srcdoc", html })), fail);
    } else {
      api.mintFrame(pluginId).then((minted) => {
        if (cancelled) {
          api.revokeFrame(minted.token).catch(() => {});
          return;
        }
        token = minted.token;
        renew = setInterval(() => {
          api.renewFrame(minted.token).catch(() => {
            if (!cancelled) setGeneration((value) => value + 1);
          });
        }, RENEW_EVERY_MS);
        show(jailDocument({ kind: "src", url: minted.url }));
      }, fail);
    }
    return () => {
      cancelled = true;
      clearInterval(renew);
      if (token !== null) api.revokeFrame(token).catch(() => {});
    };
  }, [api, pluginId, delivery, loadKey]);

  const register = (jailed: boolean) => (element: HTMLIFrameElement | null) => {
    const target = element?.contentWindow;
    if (!target) return;
    return bridge.register(target, {
      plugin: bridgePluginOf(plugin),
      jailed,
      onNavigated: () => onNavigated(pluginId),
    });
  };

  if (delivery === "full-trust") {
    const src = plugin.entryUrl === null ? null : api.resolve(plugin.entryUrl);
    if (src === null) return <FrameProblem />;
    return (
      <iframe
        ref={register(false)}
        title={plugin.manifest.name}
        src={src}
        // oxlint-disable-next-line react/iframe-missing-sandbox -- full trust: a version 1 plugin runs in the app's origin, as it always did, after the full-trust warning
        sandbox="allow-scripts allow-forms allow-same-origin"
        data-bd-plugin-frame={pluginId}
        className={className}
      />
    );
  }
  if (delivery === null || jail.status === "failed") {
    return <FrameProblem message={jail.status === "failed" ? jail.message : undefined} />;
  }
  if (jail.status === "loading") return null;
  return (
    <iframe
      key={generation}
      ref={register(true)}
      title={plugin.manifest.name}
      srcDoc={jail.document}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      allow="clipboard-write"
      data-bd-plugin-frame={pluginId}
      className={className}
    />
  );
}

function FrameProblem({ message }: { readonly message?: string | undefined }) {
  return (
    <div role="alert" className="p-4 text-sm text-muted-foreground">
      <T>This plugin's panel did not load.</T>
      {message === undefined ? null : <p className="mt-1 text-xs">{message}</p>}
    </div>
  );
}
