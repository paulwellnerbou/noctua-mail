import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { RuntimeConfig } from "@/lib/runtimeConfig";

const SCRIPT = resolve(import.meta.dir, "generateRuntimeConfig.ts");
// Not a name Bun loads on its own, so the script's own reading of it is what
// gets tested.
const ENV_FILE = "settings.env";

const workDirs: string[] = [];

afterAll(() => {
  for (const dir of workDirs) rmSync(dir, { recursive: true, force: true });
});

/** Runs the script and returns what its output hands to a page. */
function generate(env: Record<string, string>, envFile?: string): RuntimeConfig | undefined {
  const cwd = mkdtempSync(join(tmpdir(), "noctua-runtime-config-"));
  workDirs.push(cwd);
  mkdirSync(join(cwd, "public"));
  if (envFile !== undefined) writeFileSync(join(cwd, ENV_FILE), envFile);

  const result = Bun.spawnSync([process.execPath, "--bun", SCRIPT], {
    cwd,
    env: { PATH: process.env.PATH ?? "", ENV_FILE, ...env },
    stdout: "pipe",
    stderr: "pipe"
  });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);

  const page: { __NOCTUA_RUNTIME_CONFIG__?: RuntimeConfig } = {};
  const source = readFileSync(join(cwd, "public/runtime-config.js"), "utf8");
  new Function("window", source)(page);
  return page.__NOCTUA_RUNTIME_CONFIG__;
}

describe("runtime config", () => {
  it("marks the pages of the desktop app's server", () => {
    expect(generate({ APP_ENV_LABEL: "", NOCTUA_DESKTOP_MODE: "true" })).toEqual({
      appEnvironmentLabel: "",
      desktopMode: true
    });
  });

  it("leaves desktop mode off for a hosted server", () => {
    expect(generate({ APP_ENV_LABEL: "DEV" })).toEqual({
      appEnvironmentLabel: "DEV",
      desktopMode: false
    });
    expect(generate({ NOCTUA_DESKTOP_MODE: "false" })?.desktopMode).toBe(false);
  });

  it("reads the env file for settings the environment does not carry", () => {
    const envFile = '# local setup\nAPP_ENV_LABEL="Local"\nNOCTUA_DESKTOP_MODE = true\n';
    expect(generate({}, envFile)).toEqual({ appEnvironmentLabel: "Local", desktopMode: true });
    expect(generate({ APP_ENV_LABEL: "", NOCTUA_DESKTOP_MODE: "false" }, envFile)).toEqual({
      appEnvironmentLabel: "",
      desktopMode: false
    });
  });
});
