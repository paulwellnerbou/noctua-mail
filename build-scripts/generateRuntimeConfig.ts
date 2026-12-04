import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

function readEnvFileValue(envFilePath: string, name: string) {
  if (!envFilePath || !existsSync(envFilePath)) return "";
  const content = readFileSync(envFilePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match || match[1] !== name) continue;
    const value = match[2]?.trim() ?? "";
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      return value.slice(1, -1).trim();
    }
    return value;
  }
  return "";
}

const envFilePath = process.env.ENV_FILE?.trim() || ".env.local";

// The server takes these from its environment, which the env file feeds too.
function readSetting(name: string) {
  return (process.env[name] ?? readEnvFileValue(envFilePath, name)).trim();
}

const envLabel = readSetting("APP_ENV_LABEL");
const desktopMode = readSetting("NOCTUA_DESKTOP_MODE") === "true";

const runtimeConfig = {
  appEnvironmentLabel: envLabel,
  desktopMode
};
const runtimeConfigJson = JSON.stringify(runtimeConfig, null, 2).replace(/\n/g, "\n  ");

const fileContent =
  "(function () {\n" +
  `  var config = ${runtimeConfigJson};\n` +
  "  window.__NOCTUA_RUNTIME_CONFIG__ = config;\n" +
  "})();\n";

const outputPath = resolve(process.cwd(), "public/runtime-config.js");
writeFileSync(outputPath, fileContent, "utf8");

console.log(
  `[runtime-config] wrote ${outputPath} (label: "${envLabel || "<empty>"}", desktop mode: ${desktopMode})`
);
