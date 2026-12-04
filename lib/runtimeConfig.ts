export type RuntimeConfig = {
  appEnvironmentLabel?: string;
  /** The server is the desktop app's own: local, single-user, no invites. */
  desktopMode?: boolean;
};

/**
 * Server-only settings the browser needs, as `public/runtime-config.js`
 * carries them. Null on the server, which reads its environment instead.
 */
export function readRuntimeConfig(): RuntimeConfig | null {
  if (typeof window === "undefined") return null;
  return (
    (window as unknown as { __NOCTUA_RUNTIME_CONFIG__?: RuntimeConfig })
      .__NOCTUA_RUNTIME_CONFIG__ ?? null
  );
}
