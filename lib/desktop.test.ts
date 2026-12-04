import { afterEach, describe, expect, it } from "bun:test";
import { isDesktopServer, isDesktopShell } from "./desktop";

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
