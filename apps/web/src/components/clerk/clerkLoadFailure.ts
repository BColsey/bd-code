// oxlint-disable-next-line t3code/no-hookless-use-function -- Clerk stub; the hook name keeps upstream's call sites mergeable (bd/specs/implementation-guide.md §4.2).
export function useClerkLoadFailed() {
  return false;
}

export function retryClerkLoad() {
  window.location.reload();
}
