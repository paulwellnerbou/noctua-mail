import { useSyncExternalStore } from "react";
import { readRuntimeConfig } from "@/lib/runtimeConfig";

/**
 * Returns true when the page runs inside the Tauri desktop shell, whichever
 * server it was loaded from. Decides how windows are opened and titled.
 * Safe to call during SSR (returns false on the server).
 */
export function isDesktopShell(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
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
