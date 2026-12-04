import { afterEach, describe, expect, it } from "bun:test";
import { invokeDesktopCommand, isDesktopServer, isDesktopShell } from "./desktop";

const globals = globalThis as Record<string, unknown>;
const originalWindow = globals.window;

afterEach(() => {
  if (originalWindow === undefined) delete globals.window;
  else globals.window = originalWindow;
});

describe("desktop detection", () => {
  it("reports neither while rendering on the server", () => {
    delete globals.window;
    expect(isDesktopShell()).toBe(false);
    expect(isDesktopServer()).toBe(false);
  });

  it("does not take a hosted server shown in the shell for the local one", () => {
    globals.window = {
      __TAURI_INTERNALS__: {},
      __NOCTUA_RUNTIME_CONFIG__: { appEnvironmentLabel: "", desktopMode: false }
    };
    expect(isDesktopShell()).toBe(true);
    expect(isDesktopServer()).toBe(false);
  });

  it("recognises the local server in the shell and in a browser", () => {
    globals.window = {
      __TAURI_INTERNALS__: {},
      __NOCTUA_RUNTIME_CONFIG__: { appEnvironmentLabel: "", desktopMode: true }
    };
    expect(isDesktopShell()).toBe(true);
    expect(isDesktopServer()).toBe(true);

    globals.window = { __NOCTUA_RUNTIME_CONFIG__: { desktopMode: true } };
    expect(isDesktopShell()).toBe(false);
    expect(isDesktopServer()).toBe(true);
  });

  it("treats a page without runtime config as a hosted server", () => {
    globals.window = { __TAURI_INTERNALS__: {} };
    expect(isDesktopServer()).toBe(false);
  });
});

describe("desktop shell commands", () => {
  it("passes a command and its arguments to the shell", async () => {
    const calls: unknown[][] = [];
    globals.window = {
      __TAURI_INTERNALS__: {
        invoke: async (...call: unknown[]) => {
          calls.push(call);
          return "done";
        }
      }
    };
    expect(await invokeDesktopCommand("set_window_title", { title: "Inbox" })).toBe("done");
    expect(calls).toEqual([["set_window_title", { title: "Inbox" }]]);
  });

  it("rejects outside the shell, where callers only handle a rejection", async () => {
    globals.window = {};
    const inBrowser = invokeDesktopCommand("set_window_title", { title: "Inbox" });
    await expect(inBrowser).rejects.toThrow("Not in the desktop shell");

    delete globals.window;
    const onServer = invokeDesktopCommand("set_window_title", { title: "Inbox" });
    await expect(onServer).rejects.toThrow("Not in the desktop shell");
  });
});
