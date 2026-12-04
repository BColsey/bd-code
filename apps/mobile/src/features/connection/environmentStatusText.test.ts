import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  connectionSecurityBadge,
} from "@t3tools/client-runtime/connection";
import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";

import { connectionSecuritySummaryText } from "./environmentStatusText";

const ENVIRONMENT_ID = "environment-1" as never;

function bearerEntry(input: { readonly httpBaseUrl: string; readonly serverIdentityKey?: string }) {
  const wsBaseUrl = input.httpBaseUrl.replace(/^http/, "ws");
  return {
    target: new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      connectionId: `bearer:${input.httpBaseUrl}`,
      label: "Paired environment",
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: `bearer:${input.httpBaseUrl}`,
        environmentId: ENVIRONMENT_ID,
        label: "Paired environment",
        httpBaseUrl: input.httpBaseUrl,
        wsBaseUrl,
        ...(input.serverIdentityKey ? { serverIdentityKey: input.serverIdentityKey } : {}),
      }),
    ),
    enabled: true,
  };
}

const CONNECTED = { connectionState: "connected" as const, isRelayManaged: false };

describe("connectionSecuritySummaryText", () => {
  it("says E2EE for a route that pinned the host's key, over http or https alike", () => {
    const entry = bearerEntry({ httpBaseUrl: "http://192.168.1.50:3773/", serverIdentityKey: "k" });
    expect(connectionSecuritySummaryText({ ...CONNECTED, displayUrl: "", entry })).toBe("E2EE");
    expect(
      connectionSecuritySummaryText({
        ...CONNECTED,
        displayUrl: "",
        entry,
        connectedTarget: entry.target,
      }),
    ).toBe("E2EE");
  });

  it("keeps saying what the transport does for a route without a key", () => {
    expect(
      connectionSecuritySummaryText({
        ...CONNECTED,
        displayUrl: "http://192.168.1.50:3773",
        entry: bearerEntry({ httpBaseUrl: "http://192.168.1.50:3773/" }),
      }),
    ).toBe("Unencrypted");
    expect(
      connectionSecuritySummaryText({
        ...CONNECTED,
        displayUrl: "https://relay.example.test",
        entry: bearerEntry({ httpBaseUrl: "https://relay.example.test/" }),
      }),
    ).toBe("TLS only");
    expect(
      connectionSecuritySummaryText({ ...CONNECTED, displayUrl: "https://relay.example.test" }),
    ).toBe("TLS only");
  });

  it("matches the badge the web shows for the same route", () => {
    const entry = bearerEntry({
      httpBaseUrl: "https://relay.example.test/",
      serverIdentityKey: "k",
    });
    expect(connectionSecurityBadge({ entry, connectedTarget: entry.target })?.kind).toBe(
      "e2ee-app",
    );
  });

  it("says nothing while not connected", () => {
    expect(
      connectionSecuritySummaryText({
        connectionState: "reconnecting",
        isRelayManaged: false,
        displayUrl: "",
        entry: bearerEntry({ httpBaseUrl: "http://192.168.1.50:3773/", serverIdentityKey: "k" }),
      }),
    ).toBeNull();
  });
});
