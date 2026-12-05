/** A path inside the thread's workspace: relative, without `..`, a drive or a home folder. */
export function workspaceRelativePath(path: string): string | null {
  if (/[\u0000-\u001f\\]/.test(path)) return null;
  if (path.startsWith("/") || path.startsWith("~") || /^[A-Za-z]:/.test(path)) return null;
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0) return path === "." ? "." : null;
  if (parts.includes("..")) return null;
  return parts.join("/");
}
