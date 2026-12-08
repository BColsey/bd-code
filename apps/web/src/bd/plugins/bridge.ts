// The host side of the plugin bridge (guide 5.5, bd/specs/plugin-host-v2.md). A message is from the
// plugin whose frame posted it: `event.source` is looked up among the frames the host made, and
// nothing in the message can name another plugin. Every command is checked with `decideCommand`
// before it runs, and every event with `decideEvent` before it is sent.
import {
  decideCommand,
  decideEvent,
  type PluginGrant,
} from "@bdcode/kit/plugin-policy/permissions";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";

import { readJailNotice } from "./jail";
import {
  BRIDGE_PREFIXES,
  type BridgeCommand,
  type BridgeOutcome,
  type BridgePrefix,
  bridgeEvent,
  bridgeResponse,
  isRecord,
  parseBridgeCommand,
} from "./protocol";

export interface BridgePlugin {
  readonly id: string;
  readonly name: string;
  readonly apiVersion: 1 | 2;
  readonly grant: PluginGrant;
  readonly network: ReadonlyArray<string>;
}

export interface ThreadRequest {
  readonly text: string;
  readonly provider?: string;
  readonly mode?: "default" | "plan";
}

export interface FileRequest {
  readonly path: string;
  readonly line?: number;
}

/** What the bridge does for a plugin once a command is allowed and its payload is valid. */
export interface BridgeOperations {
  readonly context: (plugin: BridgePlugin) => Record<string, unknown>;
  readonly theme: () => Record<string, unknown>;
  readonly injectPrompt: (plugin: BridgePlugin, text: string) => Promise<unknown>;
  readonly createThread: (plugin: BridgePlugin, request: ThreadRequest) => Promise<unknown>;
  readonly sendToThread: (plugin: BridgePlugin, text: string) => Promise<unknown>;
  readonly openFile: (plugin: BridgePlugin, request: FileRequest) => Promise<unknown>;
  readonly storageGet: (plugin: BridgePlugin, key: string) => Promise<unknown>;
  readonly storageSet: (plugin: BridgePlugin, key: string, value: unknown) => Promise<unknown>;
  readonly toast: (plugin: BridgePlugin, title: string, description: string | undefined) => void;
  readonly listPlugins: () => unknown;
}

export interface BridgeFrame {
  readonly plugin: BridgePlugin;
  /** A version 2 panel inside its jail. Full-trust plugins post directly. */
  readonly jailed: boolean;
  /** The panel tried to leave its document. The bridge has already dropped the frame. */
  readonly onNavigated: () => void;
}

export interface PluginBridge {
  /** Registers the window the host made for a plugin. Returns the unregister function. */
  readonly register: (source: Window, frame: BridgeFrame) => () => void;
  /** Settles once the message is answered or dropped. */
  readonly handleMessage: (event: MessageEvent) => Promise<void>;
  /** Sends an event to every frame `decideEvent` allows; `payload` says whether text may go. */
  readonly emit: (event: string, payload: (content: boolean) => Record<string, unknown>) => void;
  readonly hasFrames: () => boolean;
}

const MAX_PROMPT_LENGTH = 65_536;
const MAX_PATH_LENGTH = 1_024;
const MAX_KEY_LENGTH = 256;
const MAX_TOAST_TITLE = 200;
const MAX_TOAST_DESCRIPTION = 1_000;

/**
 * Message text goes only to plugins that could send it out anyway. In Firefox, Safari and Chromium
 * before 152 a panel without `network` can still reach a server of its choice over WebRTC from a
 * srcdoc child (attack test 8), so "no network" does not mean "cannot send" there, and giving it
 * message text would break the promise the consent screen makes.
 */
const mayReceiveContent = (plugin: BridgePlugin) =>
  plugin.grant.legacy || plugin.network.length > 0;

class PayloadError extends Schema.TaggedError<PayloadError>()("BdPluginPayloadError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

const payloadError = (reason: string) => new PayloadError({ reason });

const text = (payload: Readonly<Record<string, unknown>>, max: number, required: boolean) => {
  const value = payload.text ?? payload.prompt;
  if (value === undefined && !required) return "";
  if (typeof value !== "string") throw payloadError(m(msg("Send the text as a string.")));
  if (required && value.trim().length === 0) throw payloadError(m(msg("The text is empty.")));
  if (value.length > max) throw payloadError(m(msg("The text is too long.")));
  return value;
};

const key = (payload: Readonly<Record<string, unknown>>) => {
  const value = payload.key;
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_KEY_LENGTH) {
    throw payloadError(m(msg("Send a storage key of 1 to 256 characters.")));
  }
  return value;
};

const optionalString = (value: unknown, max: number) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;

function threadRequest(payload: Readonly<Record<string, unknown>>): ThreadRequest {
  const provider = optionalString(payload.provider, 64);
  const mode = payload.mode === "plan" || payload.mode === "default" ? payload.mode : undefined;
  return {
    text: text(payload, MAX_PROMPT_LENGTH, false),
    ...(provider === undefined ? {} : { provider }),
    ...(mode === undefined ? {} : { mode }),
  };
}

function fileRequest(payload: Readonly<Record<string, unknown>>): FileRequest {
  const path = payload.path;
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_PATH_LENGTH) {
    throw payloadError(m(msg("Send a file path.")));
  }
  const line = payload.line;
  if (line !== undefined && !(Number.isSafeInteger(line) && (line as number) > 0)) {
    throw payloadError(m(msg("A line number is a whole number from 1.")));
  }
  return { path, ...(typeof line === "number" ? { line } : {}) };
}

export function createPluginBridge(
  operations: BridgeOperations,
  options: {
    /** Told about every message the bridge drops, so tests can wait for it. */
    readonly onIgnored?: (reason: "unknown-source" | "not-a-command") => void;
  } = {},
): PluginBridge {
  const frames = new Map<MessageEventSource, BridgeFrame>();
  // The names each frame last spoke. Until it speaks, it hears events in both.
  const prefixes = new WeakMap<BridgeFrame, BridgePrefix>();

  const run = async (frame: BridgeFrame, request: BridgeCommand): Promise<BridgeOutcome> => {
    const { plugin } = frame;
    const { payload } = request;
    const decision = decideCommand(plugin.grant, request.command);
    if (!decision.allowed) return { ok: false, error: decision.reason };
    switch (request.command) {
      case "plugin:ready":
        return {
          ok: true,
          result: plugin.grant.legacy
            ? {
                apiVersion: 1,
                url: globalThis.location?.href ?? "",
                pathname: globalThis.location?.pathname ?? "",
              }
            : {
                apiVersion: 2,
                permissions: plugin.grant.permissions,
                theme: operations.theme(),
                context: operations.context(plugin),
              },
        };
      case "context:get":
        return { ok: true, result: operations.context(plugin) };
      case "theme:get":
        return { ok: true, result: operations.theme() };
      case "prompt:inject":
        return {
          ok: true,
          result: await operations.injectPrompt(plugin, text(payload, MAX_PROMPT_LENGTH, true)),
        };
      case "thread:create":
        return { ok: true, result: await operations.createThread(plugin, threadRequest(payload)) };
      case "threads:send":
        return {
          ok: true,
          result: await operations.sendToThread(plugin, text(payload, MAX_PROMPT_LENGTH, true)),
        };
      case "file:open":
        return { ok: true, result: await operations.openFile(plugin, fileRequest(payload)) };
      case "storage:get":
        return { ok: true, result: await operations.storageGet(plugin, key(payload)) };
      case "storage:set":
        await operations.storageSet(plugin, key(payload), payload.value ?? null);
        return { ok: true };
      case "toast:show": {
        const title = optionalString(payload.title, MAX_TOAST_TITLE) ?? plugin.name;
        operations.toast(plugin, title, optionalString(payload.description, MAX_TOAST_DESCRIPTION));
        return { ok: true };
      }
      case "plugins:list":
        return { ok: true, result: operations.listPlugins() };
    }
    return {
      ok: false,
      error: m(msg('Unknown command "{command}".', { command: request.command })),
    };
  };

  const handleMessage = async (event: MessageEvent) => {
    const source = event.source;
    const frame = source === null ? undefined : frames.get(source);
    if (source === null || frame === undefined) {
      options.onIgnored?.("unknown-source");
      return;
    }
    let data: unknown = event.data;
    if (frame.jailed) {
      const notice = readJailNotice(data);
      if (notice?.kind === "navigated") {
        frames.delete(source);
        frame.onNavigated();
        return;
      }
      data = notice?.kind === "message" ? notice.data : undefined;
    }
    const request = parseBridgeCommand(data);
    if (request === null) {
      options.onIgnored?.("not-a-command");
      return;
    }
    prefixes.set(frame, request.prefix);
    await run(frame, request)
      .catch((error: unknown): BridgeOutcome => ({
        ok: false,
        error: error instanceof Error ? error.message : m(msg("The command failed.")),
      }))
      .then((outcome) => {
        // A frame removed while its command ran gets no answer.
        if (frames.get(source) !== frame) return;
        (source as Window).postMessage(bridgeResponse(request.prefix, request.id, outcome), "*");
      });
  };

  return {
    register: (source, frame) => {
      frames.set(source, frame);
      return () => {
        if (frames.get(source) === frame) frames.delete(source);
      };
    },
    handleMessage,
    emit: (event, payload) => {
      for (const [source, frame] of frames) {
        const decision = decideEvent(frame.plugin.grant, event);
        if (!decision.deliver) continue;
        const body = payload(decision.content && mayReceiveContent(frame.plugin));
        if (!isRecord(body)) continue;
        const spoken = prefixes.get(frame);
        for (const prefix of spoken === undefined ? BRIDGE_PREFIXES : [spoken]) {
          (source as Window).postMessage(bridgeEvent(prefix, event, body), "*");
        }
      }
    },
    hasFrames: () => frames.size > 0,
  };
}
