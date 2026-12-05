import type { RemoteTransportPolicy } from "@t3tools/contracts";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";

import {
  isLocalLoopbackHost,
  isSharedAddressSpaceHost,
  isTailnetHost,
} from "@t3tools/shared/hostClassification";

import { peerView } from "./trustedProxy.ts";

/**
 * How a request reached this server. SSH port-forwards present as loopback
 * traffic, so they count as `loopback`; the client labels them separately.
 */
export type RequestTransportKind = "loopback" | "tailscale" | "tunnel" | "lan-or-proxy";

const TUNNEL_HEADERS = ["cf-connecting-ip", "cf-ray"] as const;

const isTailscaleAddress = (address: string): boolean =>
  isSharedAddressSpaceHost(address) || isTailnetHost(address);

type TransportRequest = Pick<
  HttpServerRequest.HttpServerRequest,
  "remoteAddress" | "headers" | "source"
>;

/**
 * Classifies the request by transport origin. Forwarded headers count only
 * from a configured proxy (`trustedProxy.ts`): a loopback proxy is judged by the
 * client it forwards for, so a tunnel through it is still a tunnel and public
 * traffic it delivers from `127.0.0.1` is not this machine.
 */
export const classifyRequestTransport = (request: TransportRequest): RequestTransportKind => {
  const view = peerView({
    remoteAddress: Option.getOrUndefined(request.remoteAddress),
    headers: request.headers,
    source: request.source,
  });
  if (view.trusted) {
    for (const header of TUNNEL_HEADERS) {
      if (request.headers[header] !== undefined) return "tunnel";
    }
  }
  const peer = view.client;
  if (peer === undefined) return "lan-or-proxy";
  if (isTailscaleAddress(peer)) return "tailscale";
  if (isLocalLoopbackHost(peer)) return "loopback";
  return "lan-or-proxy";
};

/** Transports a `private-e2ee-only` server answers. */
export const isPrivateTransport = (kind: RequestTransportKind): boolean =>
  kind === "loopback" || kind === "tailscale";

export const transportAllowedByPolicy = (
  kind: RequestTransportKind,
  policy: RemoteTransportPolicy,
): boolean => policy === "any" || isPrivateTransport(kind);

/**
 * What a `private-e2ee-only` host answers a request that came any other way, before it is
 * authenticated: the policy describes how the peer reached the server, not who it claims to be.
 * Null when the policy allows the transport.
 */
export const transportPolicyRefusal = (
  transport: RequestTransportKind,
  policy: RemoteTransportPolicy,
): HttpServerResponse.HttpServerResponse | null => {
  if (transportAllowedByPolicy(transport, policy)) return null;
  return HttpServerResponse.jsonUnsafe(
    {
      code: "REMOTE_TRANSPORT_NOT_ALLOWED",
      message:
        "This host only accepts remote connections over private end-to-end-encrypted transports (Tailscale or SSH). Connect over one of those, or change the policy on the host.",
      transport,
    },
    { status: 403 },
  );
};
