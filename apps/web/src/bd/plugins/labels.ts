import { msg } from "gt-react";

import type { TrustLevel } from "@bdcode/kit/plugin-policy/permissions";

import type { PluginState } from "./api";

export const TRUST_LABELS: Readonly<Record<TrustLevel, string>> = {
  panel: msg("Panel"),
  "connected-panel": msg("Connected panel"),
  "helper-process": msg("Helper process"),
  "full-trust": msg("Full trust"),
};

export const TRUST_DESCRIPTIONS: Readonly<Record<TrustLevel, string>> = {
  panel: msg("Runs in a sealed frame. It cannot read your sessions or make web requests."),
  "connected-panel": msg(
    "Runs in a sealed frame. It cannot read your sessions, and it can make web requests only to the addresses listed here.",
  ),
  "helper-process": msg("This plugin runs a program on this machine with your user rights."),
  "full-trust": msg(
    "An older plugin that runs inside BD Code itself. It can do anything you can do in BD Code, including reading your sessions and running commands. Install it only if you trust its author as much as BD Code.",
  ),
};

/** Why a panel that left its page stays closed, in the toast and in its tab. */
export const NAVIGATED_AWAY_NOTE = msg(
  "Its panel tried to leave the page BD Code gave it, which is how a plugin could send data out. It stays closed until you open it again from Settings.",
);

/**
 * Shown for every sealed frame: only what the tests showed (bd/specs/plugin-host-v2.md, "Not safe
 * yet"). Chromium 157 closed the last way out (tested in 158); the desktop app was not run; 152 to
 * 156 crash instead of sending; elsewhere a panel can reach a server of its choice.
 */
export const SEALED_FRAME_NOTE = msg(
  "BD Code blocks WebRTC from sealed frames in Chrome, Edge and other Chromium browsers from version 157; this was tested in 158. The desktop app is expected to block it too, but that has not been checked. In Chromium 152 to 156 a panel cannot open a WebRTC connection itself, though it may crash its own tab trying. In Firefox, Safari and older browsers a panel can still reach a server of its choice. Treat anything a panel can see as something it could send out.",
);

export const CONTENT_WITHOUT_NETWORK_NOTE = msg(
  "It asks to read your messages but has no web addresses, so BD Code tells it when you send a message and never what the message says.",
);

export const CONTENT_NOTE = msg("A panel that receives your message text could send it out.");

export const PERMISSION_LABELS: Readonly<Record<string, string>> = {
  "prompt:inject": msg("Put text in the message box"),
  "threads:create": msg("Open new threads with a prompt"),
  "threads:send": msg("Send messages to the thread on screen"),
  "files:open": msg("Open files from the thread's folder"),
  "events:thread": msg("See thread titles and agent status"),
  "events:content": msg("Read the messages you send"),
  storage: msg("Save its own settings"),
  sidecar: msg("Run a helper program"),
};

export const STATE_LABELS: Readonly<Record<Exclude<PluginState, "ready">, string>> = {
  "needs-consent": msg("Waiting for your review"),
  "changed-on-disk": msg("Its files changed outside BD Code"),
  "helpers-off": msg("Helper processes are off"),
  invalid: msg("Cannot be loaded"),
};
