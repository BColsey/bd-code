/**
 * `process.binding`, the one way to the `fs` and `spawn_sync` binding objects that `node:fs`
 * and `node:child_process` call into (bd/specs/rehearsal-isolation.md). It is deprecated and
 * may go; the guards' self-tests fail the start if it does, rather than running unguarded.
 */
export const nodeBinding = (name: "fs" | "spawn_sync"): Record<PropertyKey, unknown> =>
  (process as unknown as { binding: (name: string) => Record<PropertyKey, unknown> }).binding(name);
