// The plugin bridge's wire format (bd/specs/plugin-host-v2.md). Messages are `bd:` names; version 1's
// `m3:` names still work, and a plugin is answered in the names it used. A message's `pluginId` is
// never read: the host knows the sender by its frame.

const BRIDGE_VERSION = 1;

export const BRIDGE_PREFIXES = ["bd", "m3"] as const;
export type BridgePrefix = (typeof BRIDGE_PREFIXES)[number];

export interface BridgeCommand {
  readonly prefix: BridgePrefix;
  readonly id: string;
  readonly command: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export type BridgeOutcome =
  | { readonly ok: true; readonly result?: unknown }
  | { readonly ok: false; readonly error: string };

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const MAX_ID_LENGTH = 128;
const MAX_COMMAND_LENGTH = 64;

export function parseBridgeCommand(data: unknown): BridgeCommand | null {
  if (!isRecord(data) || data.version !== BRIDGE_VERSION) return null;
  const prefix = BRIDGE_PREFIXES.find((candidate) => data.type === `${candidate}:command`);
  if (prefix === undefined) return null;
  const { id, command, payload } = data;
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_LENGTH) return null;
  if (typeof command !== "string" || command.length === 0 || command.length > MAX_COMMAND_LENGTH) {
    return null;
  }
  if (payload !== undefined && !isRecord(payload)) return null;
  return { prefix, id, command, payload: payload ?? {} };
}

export const bridgeResponse = (prefix: BridgePrefix, id: string, outcome: BridgeOutcome) => ({
  version: BRIDGE_VERSION,
  type: `${prefix}:response` as const,
  id,
  ...outcome,
});

export const bridgeEvent = (
  prefix: BridgePrefix,
  event: string,
  payload: Readonly<Record<string, unknown>>,
) => ({
  version: BRIDGE_VERSION,
  type: `${prefix}:event` as const,
  event,
  payload,
  timestamp: new Date().toISOString(),
});
