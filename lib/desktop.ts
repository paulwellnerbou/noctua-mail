import { useSyncExternalStore } from "react";
import { readRuntimeConfig } from "@/lib/runtimeConfig";

/**
 * Returns true when the page runs inside the Tauri desktop shell, whichever
 * server it was loaded from. Decides how windows are opened and titled and how
 * notifications are shown.
 * Safe to call during SSR (returns false on the server).
 */
export function isDesktopShell(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

type TauriInternals = {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
};

/**
 * Calls a command of the desktop shell (`src-tauri/src/main.rs`). Rejects
 * outside the shell, so check `isDesktopShell()` first wherever a browser
 * takes another path.
 */
export async function invokeDesktopCommand(
  command: string,
  args?: Record<string, unknown>
): Promise<unknown> {
  if (!isDesktopShell()) throw new Error(`Not in the desktop shell: cannot call ${command}`);
  const { __TAURI_INTERNALS__: internals } = window as unknown as {
    __TAURI_INTERNALS__: TauriInternals;
  };
  return internals.invoke(command, args);
}

/**
 * Calls `handler` with the detail of every DOM event `name`. The desktop shell
 * raises such events in the page to report what happened outside it. Returns
 * the function that stops listening.
 */
export function onDesktopEvent<Detail>(
  name: string,
  handler: (detail: Detail) => void
): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<Detail>).detail);
  window.addEventListener(name, listener);
  return () => window.removeEventListener(name, listener);
}

/**
 * Returns true when the server is the desktop app's own local one, which has
 * a single user and no invite codes. The shell can also show a hosted server,
 * and a browser can open the local one, so this is not `isDesktopShell()`.
 * Safe to call during SSR (returns false on the server).
 *
 * Prefer `useIsDesktopServer()` in React components to avoid SSR hydration
 * mismatches — the runtime config is loaded before React hydrates, so calling
 * this synchronously during render produces server/client tree differences
 * and broken Radix UI IDs.
 */
export function isDesktopServer(): boolean {
  return readRuntimeConfig()?.desktopMode === true;
}

function subscribeDesktopStatus() {
  return () => {};
}

/**
 * React hook version of `isDesktopServer()`. Always returns `false` on the
 * first render (matching the server HTML), then updates to the real value
 * after mount. Use this in any component that conditionally renders UI based
 * on desktop mode.
 */
export function useIsDesktopServer(): boolean {
  return useSyncExternalStore(subscribeDesktopStatus, isDesktopServer, () => false);
}
