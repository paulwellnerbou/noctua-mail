# Noctua Mail — Desktop App

Native desktop app via [Tauri v2](https://tauri.app). It shows the mail app either from a server it runs itself — the Next.js app as a bundled sidecar (Bun binary + standalone output) — or from a Noctua Mail server that is already running elsewhere. Web deploy is unaffected.

## Connection

On first launch the packaged app shows a start page (`src-tauri/start-page/`) that asks where the mail is kept:

- **On this computer** starts the bundled server and keeps all data locally.
- **On a server** loads the mail app from the address entered. No local server is started.

The choice is saved as `connection.json` in the app's config directory and can be changed later via **Connection…** in the application menu (the **File** menu on Windows and Linux). On later launches the start page opens the saved connection by itself; if that fails, it says why and asks again.

The mail pages' commands (`open_detached_window`, `close_detached_window`, `set_window_title`, `show_notification`, `reveal_download`, `can_open_file`, `open_after_download`) are granted to the origin the app is connected to and to nothing else; only the start page may read or change the connection.

## Windows

The mail app shows a message, a composer or the calendar in a window of its own. The webview cannot open or close such a window by itself, so the page asks the shell for both (`lib/ui/openDetachedWindow.ts`).

A composer closes its window as soon as its mail is sent. It has the server start to bring the mail into the Sent folder, and leaves the rest to the main window, in the desktop app as well as in a browser: the main window reports the mail as sent and shows it once it has arrived (`useDetachedComposeEvents`).

## Notifications

The mail app's notifications (new mail, calendar reminders) are shown by the shell as system notifications. The page calls `show_notification` (`lib/ui/desktopNotifications.ts`) instead of the web Notification API: the webview has that API, but answers its permission request with "denied" without asking the user (at least on macOS).

A click on a notification brings the main window forward and raises the DOM event `noctua:notification-open` in its page, which opens the mail the same way a click on a browser notification does. The event reaches the page only while the app is still connected to the server that raised the notification.

The packaged macOS app shows them itself (`src-tauri/src/mac_notifications.rs`): a notification carries what a click on it opens, and macOS reports every click to one delegate. A click therefore also opens the mail of a notification that was shown before the app was restarted, and a notification that stays in Notification Center costs nothing. A click that reaches no page, because the app is connected to another server by then, leaves the notification where it is.

Everywhere else the shell shows them through [`tauri-plugin-notification`](https://v2.tauri.app/plugin/notification/). On macOS that plugin keeps a thread for every notification still in Notification Center and asks the system twice per second whether it is still there, each time for the whole list, which is why the packaged app does not use it. Dev mode on macOS still does: the dev binary is not an app bundle and has no notification centre of its own, so the plugin posts in the name of Terminal.

## Downloads

The webview saves a download straight into the Downloads folder and shows nothing. The shell therefore watches the downloads of every window and, when one ends, raises the DOM event `noctua:download-finished` in the page that started it, with the file's name, whether it was saved, and an id. The mail app shows a notice for it (`useDesktopDownloadNotices`), once per window, with a button that shows the file in the file manager.

The webview reports the end of a download by its address alone. When a window runs several downloads of one address, for example after a double click, the shell cannot tell which of them an end belongs to, so it reports them together once all have ended. If some were saved and some failed, the saved ones are those with the most bytes on disk: a failed download leaves part of the file at most.

On macOS the webview writes a download straight into the file it is saved as and leaves the part it got there when the download fails. The shell removes that part, so that no broken file passes for the real one.

The webview also saves whatever a server answers, so an error message would be saved under the file's name and reported as a finished download. In the shell the mail app therefore fetches the file of a clicked download link itself (`fetchDownloadsForDesktopShell`, part of every page) and hands the webview what arrived; when the server refuses or the transfer breaks off, it raises `noctua:download-finished` for a failed download itself and nothing is saved. In a browser it does nothing: a browser tells a failed download from a saved one.

A failed download is reported through the window's error list where it has one (`reportError` in the main window), because a click on an error notice opens that list.

The page never learns the path, which would tell a server the name of the user's home folder. To show the file it passes the id to `reveal_download`, and the shell shows only files it saved itself in this run (the last 50), and only to a page of the server that started the download.

## Attachments

A browser shows a PDF with a print button of its own. The webview on macOS has none, and nothing in the shell prints. In the shell an attachment preview therefore opens in a page with a bar (`app/attachment/window`) above the preview a browser shows:

- **Download** is a download link like any other (see above).
- **Open in default app** hands the file to the computer's own program for it, which can print it. The page announces the file to the shell (`open_after_download`) and then downloads it. The shell has the webview save it in a new folder of its own in the temporary folder (on Linux and macOS readable by the user only) and opens it from there. The shell does not delete these files; that is left to the system.

A mail decides what its attachments are, so the shell opens only kinds of files that cannot run (`OPENABLE_EXTENSIONS`), which leaves out HTML and SVG. The page asks the shell (`can_open_file`) and shows the button only where it works; a shell older than the page does not know the command, and the button stays away.

## Links

The mail app opens a link in a new window (`target="_blank"` or `window.open`), which a browser shows as a new tab. The shell has no such windows and takes the link where it belongs instead (`follow_link`):

- A `mailto:` link goes to the mail app in the main window, which writes the mail itself: in the desktop app it is the mail program. The shell raises the DOM event `noctua:mail-link` there, and the mail app opens its composer for it (`onDesktopMailLink`), the same way it does for `/?mailto=…` in a browser. It takes the link by cancelling the event; the page of a server that is older than the shell does not, and the link then goes to the system's mail program.
- An `http(s)` or `tel:` link goes to the system's default app.
- A link of any other kind does nothing, since mail decides where its links point and such a link could start a program.

A link reaches the shell in one of three ways:

- A link in an HTML mail, which is shown in a frame, and `window.open` ask the webview for a new window (`on_new_window`).
- A page or frame can send itself to a `mailto:` or `tel:` address, as unsubscribing by mail does. A browser starts a program for it; the webview would only fail to load the address, so the shell follows the link and stops the navigation (`on_navigation`).
- A click on a web link in the page itself is taken by a script that the shell plugin puts into every page; it asks the shell to open the link, and the mail pages are granted `shell:allow-open` for that. That script would give a mail link to the system's mail program, so the mail app takes the clicks on its mail links first and passes them to the shell (`sendMailLinksToDesktopShell`, part of every page). In a browser it does nothing: there the browser decides which mail program opens.

The plugin's script opens any clicked link that asks for a new window, also one in editable text. The compose editor therefore drops `target` from the links of HTML it loads (`EditableLinksPlugin`), so that a click into a link's text only places the cursor.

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
