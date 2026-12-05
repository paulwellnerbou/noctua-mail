# Noctua Mail — Desktop App

Native desktop app via [Tauri v2](https://tauri.app). It shows the mail app either from a server it runs itself — the Next.js app as a bundled sidecar (Bun binary + standalone output) — or from a Noctua Mail server that is already running elsewhere. Web deploy is unaffected.

## Connection

On first launch the packaged app shows a start page (`src-tauri/start-page/`) that asks where the mail is kept:

- **On this computer** starts the bundled server and keeps all data locally.
- **On a server** loads the mail app from the address entered. No local server is started.

The choice is saved as `connection.json` in the app's config directory and can be changed later via **Connection…** in the application menu (the **File** menu on Windows and Linux). On later launches the start page opens the saved connection by itself; if that fails, it says why and asks again.

The mail pages' commands (`open_detached_window`, `set_window_title`, `show_notification`, `reveal_download`) are granted to the origin the app is connected to and to nothing else; only the start page may read or change the connection.

## Notifications

The mail app's notifications (new mail, calendar reminders) are shown by the shell as system notifications, through [`tauri-plugin-notification`](https://v2.tauri.app/plugin/notification/). The page calls `show_notification` (`lib/ui/desktopNotifications.ts`) instead of the web Notification API: the webview has that API, but answers its permission request with "denied" without asking the user (at least on macOS).

A click on a notification brings the main window forward and raises the DOM event `noctua:notification-open` in its page, which opens the mail the same way a click on a browser notification does. The event reaches the page only while the app is still connected to the server that raised the notification.

On macOS, learning about the click has an idle cost: for every notification still in Notification Center, the notification library keeps a thread and checks twice per second whether it is still there. One pending notification costs next to nothing; five measured about 1% CPU. It ends when the notification is clicked or cleared.

In dev mode on macOS the notifications are posted in the name of Terminal, since the dev binary is not an app bundle.

## Downloads

The webview saves a download straight into the Downloads folder and shows nothing. The shell therefore watches the downloads of every window and, when one ends, raises the DOM event `noctua:download-finished` in the page that started it, with the file's name, whether it was saved, and an id. The mail app shows a notice for it (`useDesktopDownloadNotices`), once per window, with a button that shows the file in the file manager.

The page never learns the path, which would tell a server the name of the user's home folder. To show the file it passes the id to `reveal_download`, and the shell shows only files it saved itself in this run (the last 50), and only to a page of the server that started the download.

## Links

The mail app opens a link in a new window (`target="_blank"` or `window.open`), which a browser shows as a new tab. The shell has no such windows and hands the link to the system's default app instead: the browser for `http(s)` links, the mail and phone programs for `mailto:` and `tel:`. A link of any other kind does nothing, since mail decides where its links point and such a link could start a program.

Two things do this. A click on a link in the page itself is taken by a script that the shell plugin puts into every page; it asks the shell to open the link, and the mail pages are granted `shell:allow-open` for that. A link in an HTML mail, which is shown in a frame that this script does not reach, and `window.open` ask the webview for a new window, which the shell answers by opening the link (`on_new_window`).

That script opens any clicked link that asks for a new window, also one in editable text. The compose editor therefore drops `target` from the links of HTML it loads (`EditableLinksPlugin`), so that a click into a link's text only places the cursor.

The main window is built in `setup`, not from `tauri.conf.json` (`"create": false` there): only a window built in code can be given the download and link handlers (`watch_pages`).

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

- `isDesktopShell()` — the page runs inside the Tauri shell (`window.__TAURI_INTERNALS__`), whichever server it came from. Decides how windows are opened and titled and how notifications are shown.
- `isDesktopServer()` — the server runs with `NOCTUA_DESKTOP_MODE=true`. Decides whether signup asks for an invite code and whether storage paths are shown. The browser learns this from `public/runtime-config.js`, which `build-scripts/generateRuntimeConfig.ts` writes from the same variable.

## Data storage

Paths are shown in **Account Settings → Storage**. Controlled by `NOCTUA_DATA_DIR` (default: `../noctua-data`).
