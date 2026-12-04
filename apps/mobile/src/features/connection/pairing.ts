import {
  getPairingServerKeyFromUrl,
  readHostedPairingRequest,
  readPairingAppLink,
  setPairingServerKeyOnUrl,
} from "@t3tools/shared/remote";
import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";

function isIpLiteral(host: string): boolean {
  try {
    const hostname = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "");
    if (hostname.includes(":")) return true;

    const octets = hostname.split(".");
    return (
      octets.length === 4 &&
      octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
    );
  } catch {
    return false;
  }
}

export class PairingQrPayloadEmptyError extends Schema.TaggedError<PairingQrPayloadEmptyError>()(
  "PairingQrPayloadEmptyError",
  {},
) {
  override get message(): string {
    return m(msg("Scanned QR code did not contain a pairing URL."));
  }
}

/** The fields a pairing link fills in. `serverIdentityKey` is the host's E2EE key the link carries. */
export interface ParsedPairingUrl {
  readonly host: string;
  readonly code: string;
  readonly serverIdentityKey?: string;
}

/** A typed key rides in the link's hash with the code, where the host's own links put it. */
export function buildPairingUrl(host: string, code: string, serverIdentityKey?: string): string {
  const h = host.trim();
  const c = code.trim();
  if (!h) return "";
  if (!c) return h;
  const key = serverIdentityKey?.trim() ?? "";

  try {
    const url = new URL(h.includes("://") ? h : `${isIpLiteral(h) ? "http" : "https"}://${h}`);
    // The code goes to the address shown, so a query cannot name another destination.
    url.search = "";
    url.hash = new URLSearchParams([["token", c]]).toString();
    return key ? setPairingServerKeyOnUrl(url, key).toString() : url.toString();
  } catch {
    return `${h}#token=${c}${key ? `&pk=${encodeURIComponent(key)}` : ""}`;
  }
}

export function parsePairingUrl(url: string): ParsedPairingUrl {
  const trimmed = url.trim();
  if (!trimmed) return { host: "", code: "" };

  try {
    const parsed = new URL(trimmed);
    const serverIdentityKey = getPairingServerKeyFromUrl(parsed) ?? undefined;
    const hostedPairingRequest = readHostedPairingRequest(parsed);
    if (hostedPairingRequest) {
      return {
        host: hostedPairingRequest.host.replace(/\/$/, ""),
        code: hostedPairingRequest.token,
        ...(serverIdentityKey ? { serverIdentityKey } : {}),
      };
    }

    const hashParams = new URLSearchParams(parsed.hash.slice(1));
    const hashToken = hashParams.get("token");
    const queryToken = parsed.searchParams.get("token");
    const code = hashToken || queryToken || "";

    parsed.hash = "";
    parsed.search = "";
    parsed.pathname = "/";
    return {
      host: parsed.toString().replace(/\/$/, ""),
      code,
      ...(serverIdentityKey ? { serverIdentityKey } : {}),
    };
  } catch {
    return { host: trimmed, code: "" };
  }
}

/** A QR code carries a pairing URL, or an app link that wraps one on one of this app's channels. */
export function extractPairingUrlFromQrPayload(payload: string): string {
  const trimmed = payload.trim();
  if (!trimmed) {
    throw new PairingQrPayloadEmptyError({});
  }
  return readPairingAppLink(trimmed) ?? trimmed;
}
