const globals = globalThis as Record<string, unknown>;
const originalWindow = globals.window;

export type ShellInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** Makes `window` a mail page inside the desktop shell, whose commands go to `invoke`. */
export function openShellPage(invoke: ShellInvoke = async () => null): EventTarget {
  const page = Object.assign(new EventTarget(), { __TAURI_INTERNALS__: { invoke } });
  globals.window = page;
  return page;
}

/** Puts back the `window` the tests started with. */
export function closeShellPage(): void {
  if (originalWindow === undefined) delete globals.window;
  else globals.window = originalWindow;
}

/**
 * Runs what the shell runs in the page to report an event
 * (`page_event_script` in `src-tauri/src/main.rs`).
 */
export function raiseShellEvent(page: EventTarget, name: string, detail: unknown): void {
  const script = `window.dispatchEvent(new CustomEvent(${JSON.stringify(name)}, { detail: ${JSON.stringify(detail)} }));`;
  new Function("window", script)(page);
}
