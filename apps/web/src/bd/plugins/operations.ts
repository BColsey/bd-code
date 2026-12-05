// What the bridge's commands do in this app. Each reads the app's state when it runs, through the same
// stores and commands the composer, sidebar and file links use.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { resolvePromptLinkModelSelection } from "@t3tools/client-runtime/prompt-links";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { type LinkedPrompt, sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { m } from "~/i18n/messages";
import { newMessageId } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readProjects, readThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { environmentPresentations } from "~/state/presentation";
import { readEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { resolveThreadRouteTarget } from "~/threadRoutes";

import type { PluginApi } from "./api";
import type { BridgeOperations, BridgePlugin } from "./bridge";
import { workspaceRelativePath } from "./paths";
import { usePluginStore } from "./store";

const THEME_VARIABLES = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--border",
  "--input",
  "--ring",
  "--radius",
];

/** The thread or draft the user is looking at, if any. */
function shownThread(router: AnyRouter) {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  if (target === null) return null;
  if (target.kind === "server") {
    const shell = readThreadShell(target.threadRef);
    if (shell === null) return null;
    return {
      environmentId: shell.environmentId,
      projectId: shell.projectId,
      composer: target.threadRef as ComposerThreadTarget,
      thread: { ref: target.threadRef, shell },
    };
  }
  const draft = useComposerDraftStore.getState().getDraftSession(target.draftId);
  if (draft === null) return null;
  return {
    environmentId: draft.environmentId,
    projectId: draft.projectId,
    composer: target.draftId as ComposerThreadTarget,
    thread: null,
  };
}

function refuseHiddenCharacters(prompt: LinkedPrompt) {
  if (prompt.hiddenCharacters > 0) {
    throw new Error(m(msg("The text has hidden characters, so BD Code will not send it.")));
  }
}

/** Puts a plugin's text in the composer, never over a draft the user has not agreed to replace. */
function placePluginPrompt(target: ComposerThreadTarget, plugin: BridgePlugin, text: string) {
  const prompt = sanitizeLinkedPrompt(text);
  if (prompt.hiddenCharacters > 0) {
    toastManager.add({
      type: "warning",
      title: m(msg("This prompt had hidden characters, it may be malicious")),
      description: m(
        msg(
          "{count, plural, one {BD Code removed {count} hidden character from {plugin}'s prompt. Read it before you send it.} other {BD Code removed {count} hidden characters from {plugin}'s prompt. Read it before you send it.}}",
          { count: prompt.hiddenCharacters, plugin: plugin.name },
        ),
      ),
      timeout: 0,
    });
  }
  const place = () => {
    useComposerDraftStore.getState().setPrompt(target, prompt.text);
    toastManager.add({
      type: "info",
      title: m(msg("Prompt added by {plugin}", { plugin: plugin.name })),
      description: m(msg("Read it before you send.")),
    });
  };
  const existing = useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? "";
  if (existing.trim().length === 0 || existing === prompt.text) {
    place();
    return { placed: true };
  }
  const id = toastManager.add({
    type: "info",
    title: m(msg("{plugin} has a prompt ready", { plugin: plugin.name })),
    description: m(msg("This thread already has a draft. Replace it with the plugin's prompt?")),
    timeout: 0,
    actionProps: {
      children: m(msg("Replace draft")),
      onClick: () => {
        toastManager.close(id);
        place();
      },
    },
  });
  return { placed: false };
}

export function createBridgeOperations(router: AnyRouter, api: PluginApi): BridgeOperations {
  return {
    context: (plugin) => {
      const shown = shownThread(router);
      const context = {
        projectId: shown?.projectId ?? null,
        threadId: shown?.thread?.shell.id ?? null,
      };
      // Titles come from what people wrote, so they go with the thread events and nothing less.
      if (!plugin.grant.legacy && !plugin.grant.permissions.includes("events:thread")) {
        return context;
      }
      const project = readProjects().find(
        (candidate) =>
          candidate.id === shown?.projectId && candidate.environmentId === shown.environmentId,
      );
      return {
        ...context,
        projectName: project?.title ?? null,
        threadTitle: shown?.thread?.shell.title ?? null,
      };
    },

    theme: () => {
      const root = document.documentElement;
      const style = getComputedStyle(root);
      const variables: Record<string, string> = {};
      for (const name of THEME_VARIABLES) {
        const value = style.getPropertyValue(name).trim();
        if (value.length > 0) variables[name] = value;
      }
      return { mode: root.classList.contains("dark") ? "dark" : "light", variables };
    },

    injectPrompt: async (plugin, text) => {
      const shown = shownThread(router);
      if (shown === null) throw new Error(m(msg("Open a thread first.")));
      return placePluginPrompt(shown.composer, plugin, text);
    },

    // Opens a draft and never sends it: the user reads the prompt first, as with a prompt link.
    createThread: async (plugin, request) => {
      const shown = shownThread(router);
      if (shown === null) throw new Error(m(msg("Open a project first.")));
      const opened = await createNewThreadHandler(router)(
        scopeProjectRef(shown.environmentId, shown.projectId),
      );
      if (opened === null) throw new Error(m(msg("BD Code could not open a new thread.")));
      const drafts = useComposerDraftStore.getState();
      let provider: string | null = null;
      if (request.provider !== undefined) {
        const providers =
          appAtomRegistry
            .get(environmentPresentations.providersByEnvironmentAtom)
            .get(shown.environmentId) ?? [];
        const resolved = resolvePromptLinkModelSelection(providers, {
          provider: request.provider,
          model: null,
        });
        if (resolved !== null) {
          drafts.setModelSelection(opened.draftId, resolved.selection, {
            explicit: true,
            replaceOptions: true,
          });
          provider = request.provider;
        }
      }
      if (request.mode !== undefined) drafts.setInteractionMode(opened.draftId, request.mode);
      const placed =
        request.text.trim().length === 0
          ? { placed: false }
          : placePluginPrompt(opened.draftId, plugin, request.text);
      return { opened: true, provider, ...placed };
    },

    // Sends to the thread on screen only, on this computer's own environment, when it is idle.
    sendToThread: async (_plugin, text) => {
      const shown = shownThread(router);
      if (shown?.thread == null) throw new Error(m(msg("Open a thread first.")));
      const { shell } = shown.thread;
      if (shell.environmentId !== readPrimaryEnvironmentId()) {
        throw new Error(m(msg("Plugins can send only to threads on this computer.")));
      }
      if (threadRuntimeIsActive(shell.runtime)) {
        throw new Error(m(msg("The thread is busy. Try again when it stops.")));
      }
      if (!readEnvironmentScope(shell.environmentId, AuthOrchestrationOperateScope)) {
        throw new Error(m(msg("This connection cannot change threads or projects.")));
      }
      const prompt = sanitizeLinkedPrompt(text);
      refuseHiddenCharacters(prompt);
      if (prompt.text.length === 0) throw new Error(m(msg("The text is empty.")));
      const result = await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.startTurn,
        {
          environmentId: shell.environmentId,
          input: {
            threadId: shell.id,
            message: {
              messageId: newMessageId(),
              role: "user",
              text: prompt.text,
              attachments: [],
            },
            runtimeMode: shell.runtimeMode,
            interactionMode: shell.interactionMode,
          },
        },
        { label: "bd-plugin:threads-send", reportFailure: false },
      );
      if (result._tag === "Failure") {
        throw new Error(
          thrownErrorMessage(squashAtomCommandFailure(result)) ??
            m(msg("BD Code could not send the message.")),
        );
      }
      return { sent: true };
    },

    openFile: async (_plugin, request) => {
      const shown = shownThread(router);
      if (shown?.thread == null) throw new Error(m(msg("Open a thread first.")));
      const path = workspaceRelativePath(request.path);
      if (path === null) {
        throw new Error(m(msg("Send a path inside the thread's folder, without `..`.")));
      }
      useRightPanelStore.getState().openFile(shown.thread.ref, path, request.line);
      return { opened: true };
    },

    storageGet: (plugin, key) => api.storageGet(plugin.id, key),
    storageSet: (plugin, key, value) => api.storageSet(plugin.id, key, value),

    toast: (plugin, title, description) => {
      toastManager.add({
        type: "info",
        title: `${plugin.name}: ${title}`,
        ...(description === undefined ? {} : { description }),
      });
    },

    listPlugins: () =>
      usePluginStore.getState().plugins.map((plugin) => ({
        id: plugin.manifest.id,
        name: plugin.manifest.name,
        version: plugin.manifest.version,
        enabled: plugin.enabled,
      })),
  };
}
