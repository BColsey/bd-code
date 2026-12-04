import {
  connectionErrorText,
  connectionSecurityBadge,
  connectionSecurityBadgeText,
  connectionStatusText,
  type EnvironmentConnectionPhase,
  type EnvironmentConnectionPresentation,
} from "@t3tools/client-runtime/connection";
import {
  BearerConnectionTarget,
  type ConnectionCatalogEntry,
  type ConnectionTarget,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";
import type { MarkedText } from "@t3tools/client-runtime/errors";

import { m, type MessageResolver } from "../../i18n/messages";

/** Connection error text from runtime state, in the current language when the error is marked. */
export function runtimeConnectionErrorText(
  state: { readonly connectionError: string | null; readonly i18nConnectionError?: MarkedText },
  resolve: MessageResolver = m,
): string | null {
  return connectionErrorText(
    {
      error: state.connectionError,
      ...(state.i18nConnectionError === undefined ? {} : { i18nError: state.i18nConnectionError }),
    },
    resolve,
  );
}

export function environmentStatusText(
  connection: EnvironmentConnectionPresentation,
  resolve: MessageResolver = m,
): string {
  const error = connectionErrorText(connection, resolve);
  return connection.phase === "unsupported" && error !== null
    ? error
    : connectionStatusText(connection, resolve);
}

/**
 * Security badge for a connected environment. With its catalog entry it says what the route in
 * use does, the app layer first: a route that pinned the host's key is end-to-end encrypted.
 * Without one it falls back to the address's transport.
 */
export function connectionSecuritySummaryText(
  input: {
    readonly connectionState: EnvironmentConnectionPhase;
    readonly isRelayManaged: boolean;
    readonly displayUrl: string;
    readonly entry?: ConnectionCatalogEntry | null;
    readonly connectedTarget?: ConnectionTarget | null;
  },
  resolve: MessageResolver = m,
): string | null {
  if (input.connectionState !== "connected") return null;
  if (input.entry != null) {
    const badge = connectionSecurityBadge({
      entry: input.entry,
      connectedTarget: input.connectedTarget ?? null,
    });
    return badge === null ? null : connectionSecurityBadgeText(badge, resolve);
  }
  const target = input.isRelayManaged
    ? null
    : input.displayUrl.startsWith("ws") || input.displayUrl.startsWith("http")
      ? new PrimaryConnectionTarget({
          environmentId: "mobile" as never,
          label: "",
          httpBaseUrl: input.displayUrl.replace(/^ws/, "http"),
          wsBaseUrl: input.displayUrl,
        })
      : new BearerConnectionTarget({
          environmentId: "mobile" as never,
          label: "",
          connectionId: "",
        });
  if (target === null) return connectionSecurityBadgeText({ kind: "tls-tunnel" }, resolve);
  const badge = connectionSecurityBadge({
    entry: { target, profile: Option.none(), enabled: true },
    connectedTarget: null,
  });
  return badge === null ? null : connectionSecurityBadgeText(badge, resolve);
}
