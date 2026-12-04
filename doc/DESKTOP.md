# Noctua Mail — Desktop App

Native desktop app via [Tauri v2](https://tauri.app). It shows the mail app either from a server it runs itself — the Next.js app as a bundled sidecar (Bun binary + standalone output) — or from a Noctua Mail server that is already running elsewhere. Web deploy is unaffected.

## Connection

On first launch the packaged app shows a start page (`src-tauri/start-page/`) that asks where the mail is kept:

- **On this computer** starts the bundled server and keeps all data locally.
- **On a server** loads the mail app from the address entered. No local server is started.

The choice is saved as `connection.json` in the app's config directory and can be changed later via **Connection…** in the application menu (the **File** menu on Windows and Linux). On later launches the start page opens the saved connection by itself; if that fails, it says why and asks again.

The window commands (`open_detached_window`, `set_window_title`) are granted to the origin the app is connected to and to nothing else; only the start page may read or change the connection.

## Prerequisites (one-time)

```bash
# Rust toolchain (1.92 or newer)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh && source ~/.cargo/env

# Copy Bun binary for Tauri's sidecar (required even for dev)
TARGET=$(rustc -vV | grep '^host:' | awk '{print $2}')
mkdir -p src-tauri/binaries && cp "$(which bun)" "src-tauri/binaries/bun-${TARGET}"
```

## Dev mode

```bash
bun run desktop:dev
```

Starts the Next.js dev server and the Tauri shell together. HMR works as normal. The shell always shows that dev server; the start page and the menu entry exist in the packaged app only.

## Build

```bash
bun run desktop:build
```

Output: `src-tauri/target/release/bundle/` (`.dmg` on macOS, `.AppImage`/`.deb` on Linux, `.msi`/`.exe` on Windows).

## Environment variables

Desktop-specific vars are injected automatically by the Rust shell when it starts the bundled server:

| Variable | Value | Effect |
|---|---|---|
| `NOCTUA_DESKTOP_MODE` | `true` | No invite code required on signup |
| `IMAP_CREDENTIALS_STORAGE` | `db` | IMAP/SMTP passwords stored in local DB |

Both modes set these automatically — the packaged app via the Rust sidecar, dev mode via the `desktop:dev-server` script that `bun run desktop:dev` starts.

The packaged app also sets `IMAP_SECRET_KEY` (encrypts the stored passwords) and `SESSION_SEAL_KEY` (seals session cookies). It creates both on first launch and keeps them in `server-keys.json` in the data directory. The stored passwords can only be decrypted with that file, so back it up together with the data. Dev mode reads the two keys from `.env.local`.

The frontend tells two things apart (`lib/desktop.ts`):

- `isDesktopShell()` — the page runs inside the Tauri shell (`window.__TAURI_INTERNALS__`), whichever server it came from. Decides how windows are opened and titled.
- `isDesktopServer()` — the server runs with `NOCTUA_DESKTOP_MODE=true`. Decides whether signup asks for an invite code and whether storage paths are shown. The browser learns this from `public/runtime-config.js`, which `build-scripts/generateRuntimeConfig.ts` writes from the same variable.

## Data storage

Paths are shown in **Account Settings → Storage**. Controlled by `NOCTUA_DATA_DIR` (default: `../noctua-data`).
