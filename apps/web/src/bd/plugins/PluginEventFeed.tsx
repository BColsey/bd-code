// Thread, agent, message and workspace events for plugin panels, derived from the same state the
// sidebar and the thread view read. The bridge filters each one with `decideEvent`.
import { useParams } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useEffect, useRef } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import {
  useProjects,
  useQuietThreadVisibleTurnItems,
  useThreadShell,
  useThreadShells,
} from "~/state/entities";
import { resolveThreadRouteTarget } from "~/threadRoutes";

import type { PluginBridge } from "./bridge";

interface ShellMark {
  readonly title: string;
  readonly archived: boolean;
  readonly status: string;
}

export function PluginEventFeed({ bridge }: { readonly bridge: PluginBridge }) {
  const target = resolveThreadRouteTarget(useParams({ strict: false }));
  const threadRef = target?.kind === "server" ? target.threadRef : null;
  const shownShell = useThreadShell(threadRef);
  const draft = useComposerDraftStore((state) =>
    target?.kind === "draft" ? state.getDraftSession(target.draftId) : null,
  );
  const shells = useThreadShells();
  const projects = useProjects();
  const items = useQuietThreadVisibleTurnItems(threadRef);

  const environmentId = shownShell?.environmentId ?? draft?.environmentId ?? null;
  const projectId = shownShell?.projectId ?? draft?.projectId ?? null;
  const threadId = shownShell?.id ?? null;
  const threadTitle = shownShell?.title ?? null;
  const projectName =
    projects.find((project) => project.id === projectId && project.environmentId === environmentId)
      ?.title ?? null;

  const shown = useRef<{ project: string | null; thread: string | null } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells plugin frames which thread and project the user moved to
  useEffect(() => {
    const projectKey = projectId === null ? null : `${environmentId}:${projectId}`;
    const threadKey = threadId === null ? null : `${environmentId}:${threadId}`;
    const previous = shown.current;
    shown.current = { project: projectKey, thread: threadKey };
    if (previous !== null && previous.project !== projectKey) {
      bridge.emit("workspace:changed", () => ({ environmentId, projectId, projectName }));
    }
    if (previous === null || previous.thread !== threadKey || previous.project !== projectKey) {
      bridge.emit("thread:selected", () => ({
        environmentId,
        projectId,
        threadId,
        title: threadTitle,
      }));
    }
  }, [bridge, environmentId, projectId, threadId, threadTitle, projectName]);

  const marks = useRef<Map<string, ShellMark> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells plugin frames about threads that start, change or change status
  useEffect(() => {
    const next = new Map<string, ShellMark>();
    const previous = marks.current;
    for (const shell of shells) {
      const key = `${shell.environmentId}:${shell.id}`;
      const mark = {
        title: shell.title,
        archived: shell.archivedAt !== null,
        status: shell.runtime?.status ?? "idle",
      };
      next.set(key, mark);
      if (previous === null) continue;
      const ids = {
        environmentId: shell.environmentId,
        projectId: shell.projectId,
        threadId: shell.id,
      };
      const before = previous.get(key);
      if (before === undefined) {
        bridge.emit("agent:spawned", () => ({ ...ids, title: mark.title, status: mark.status }));
        continue;
      }
      if (before.title !== mark.title || before.archived !== mark.archived) {
        bridge.emit("thread:updated", () => ({
          ...ids,
          title: mark.title,
          archived: mark.archived,
        }));
      }
      if (before.status !== mark.status) {
        bridge.emit("agent:status", () => ({ ...ids, status: mark.status }));
      }
    }
    marks.current = next;
  }, [bridge, shells]);

  const seen = useRef<{ thread: string; since: number; messages: Set<string> | null } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells plugin frames about messages sent in the thread on screen
  useEffect(() => {
    if (threadRef === null || shownShell === null) {
      seen.current = null;
      return;
    }
    const threadKey = `${threadRef.environmentId}:${threadRef.threadId}`;
    if (seen.current?.thread !== threadKey) {
      seen.current = { thread: threadKey, since: Date.now(), messages: null };
    }
    const watch = seen.current;
    if (items.length === 0) return;
    // The first items to load are the thread's history: only what was sent since it opened is new.
    const loading = watch.messages === null;
    const messages = watch.messages ?? new Set<string>();
    watch.messages = messages;
    for (const row of items) {
      const item = row.item;
      if (row.visibility !== "local" || item.type !== "user_message") continue;
      if (messages.has(item.messageId)) continue;
      messages.add(item.messageId);
      if (loading && DateTime.toEpochMillis(item.startedAt ?? item.updatedAt) < watch.since) {
        continue;
      }
      bridge.emit("message:sent", (content) => ({
        environmentId: shownShell.environmentId,
        projectId: shownShell.projectId,
        threadId: shownShell.id,
        messageId: item.messageId,
        ...(content && item.text.length > 0 ? { text: item.text } : {}),
      }));
    }
  }, [bridge, items, threadRef, shownShell]);

  return null;
}
