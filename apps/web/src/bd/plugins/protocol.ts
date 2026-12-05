// The plugin bridge's wire format (bd/specs/plugin-host-v2.md). It keeps version 1's `m3:` messages so
// version 1 plugins and the compiled runtime work unchanged. A message's `pluginId` is never read: the
// host knows the sender by its frame.

const BRIDGE_VERSION = 1;

export interface BridgeCommand {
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
  if (!isRecord(data) || data.version !== BRIDGE_VERSION || data.type !== "m3:command") return null;
  const { id, command, payload } = data;
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_LENGTH) return null;
  if (typeof command !== "string" || command.length === 0 || command.length > MAX_COMMAND_LENGTH) {
    return null;
  }
  if (payload !== undefined && !isRecord(payload)) return null;
  return { id, command, payload: payload ?? {} };
}

export const bridgeResponse = (id: string, outcome: BridgeOutcome) => ({
  version: BRIDGE_VERSION,
  type: "m3:response" as const,
  id,
  ...outcome,
});

export const bridgeEvent = (event: string, payload: Readonly<Record<string, unknown>>) => ({
  version: BRIDGE_VERSION,
  type: "m3:event" as const,
  event,
  payload,
  timestamp: new Date().toISOString(),
});
