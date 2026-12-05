// Prevents a console window from appearing on Windows in release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    collections::{HashSet, VecDeque},
    fs,
    io::Write,
    net::TcpListener,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{
    ipc::CapabilityBuilder,
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
    webview::{DownloadEvent, NewWindowFeatures, NewWindowResponse},
    AppHandle, Manager, Url, Webview, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_notification::{ActionPerformed, NotificationExt};
use tauri_plugin_shell::{process::CommandChild, ShellExt};

const APP_TITLE: &str = "Noctua Mail";
const MAIN_WINDOW: &str = "main";
const CONNECTION_MENU_ID: &str = "connection";
const CONNECTION_FILE: &str = "connection.json";
const SERVER_KEYS_FILE: &str = "server-keys.json";
/// The DOM event that tells a mail page which notification was clicked. The
/// web app's service worker posts a message of the same name for the same.
const NOTIFICATION_OPEN_EVENT: &str = "noctua:notification-open";
/// Where a notification keeps the origin of the page that raised it.
const NOTIFICATION_ORIGIN: &str = "origin";
/// Where a notification keeps what a click on it opens.
const NOTIFICATION_TARGET: &str = "target";
/// The notification plugin puts a script into every page that asks the shell
/// whether notifications are permitted. Pages get none of the plugin's other
/// commands, but refusing this one would leave a failed call in each page.
const NOTIFICATION_PROBE_PERMISSION: &str = "notification:allow-is-permission-granted";
/// The shell plugin puts a script into every page that takes the clicks on
/// links meant for a new window and asks the shell to open them, which it
/// does for web, mail and phone links only. Refused, such a link does nothing.
const LINK_OPEN_PERMISSION: &str = "shell:allow-open";
/// The DOM event that tells a page that a download it started has ended.
const DOWNLOAD_FINISHED_EVENT: &str = "noctua:download-finished";
/// How many saved downloads `reveal_download` can still show.
const REVEALABLE_DOWNLOADS: usize = 50;

/// Where the mail app is served from. The user chooses on the start page.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
enum Connection {
    /// The server bundled with the app, running on this computer.
    Local,
    /// A Noctua Mail server at `url`. Nothing is started locally.
    Server { url: String },
}

/// The bundled server while it runs.
struct LocalServer {
    process: CommandChild,
    port: u16,
}

/// A download as the shell knows it: which page started it and where the
/// webview saves it.
#[derive(Clone, Debug, PartialEq)]
struct Download {
    id: u32,
    /// Label of the window whose page started it.
    window: String,
    /// Origin of that page, as `Origin::ascii_serialization` writes it.
    origin: String,
    path: PathBuf,
}

/// The downloads of all windows. The webview reports a finished download by
/// its URL alone, and on macOS without the path, so the shell remembers both
/// from the start.
#[derive(Default)]
struct Downloads {
    last_id: u32,
    /// Each with the URL the webview reports its end by. A `data:` URL holds
    /// the whole file, so it is kept no longer than the download runs.
    running: Vec<(String, Download)>,
    /// Saved downloads, oldest first, for `reveal_download`.
    saved: VecDeque<Download>,
}

impl Downloads {
    fn start(&mut self, window: &str, origin: String, url: &Url, path: PathBuf) {
        self.last_id += 1;
        let download = Download {
            id: self.last_id,
            window: window.to_owned(),
            origin,
            path,
        };
        self.running.push((url.to_string(), download));
    }

    /// Ends the oldest running download of `url` in `window` and returns it.
    /// `saved_to` is the path the webview reports, where it reports one. A
    /// download that succeeded stays known to `reveal_download`.
    fn finish(
        &mut self,
        window: &str,
        url: &Url,
        saved_to: Option<PathBuf>,
        success: bool,
    ) -> Option<Download> {
        let index = self
            .running
            .iter()
            .position(|(started, download)| download.window == window && started == url.as_str())?;
        let (_, mut download) = self.running.remove(index);
        if let Some(path) = saved_to {
            download.path = path;
        }
        if success {
            if self.saved.len() == REVEALABLE_DOWNLOADS {
                self.saved.pop_front();
            }
            self.saved.push_back(download.clone());
        }
        Some(download)
    }

    /// A closed window gets no report, and the webview may never send one.
    fn forget_window(&mut self, window: &str) {
        self.running.retain(|(_, download)| download.window != window);
    }

    /// The saved download `id`, for a page of the server that started it.
    fn saved(&self, id: u32, page: &Url) -> Option<&Download> {
        self.saved
            .iter()
            .find(|download| download.id == id && is_page_of(&download.origin, page))
    }
}

#[derive(Default)]
struct ShellState {
    /// Origin of the mail app in use. App-relative window URLs resolve against it.
    base_url: Mutex<Option<Url>>,
    local_server: Mutex<Option<LocalServer>>,
    /// Origins whose pages already hold the mail page capability.
    mail_page_origins: Mutex<HashSet<String>>,
    downloads: Mutex<Downloads>,
}

/// The saved choice as the start page gets it.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionSettings {
    connection: Option<Connection>,
    /// Why the choice could not be read, if it could not.
    error: Option<String>,
}

/// Keys the server needs to encrypt stored mail passwords and to seal session
/// cookies. A hosted server takes them from its environment; the desktop app
/// has no such environment, so every installation creates its own.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerKeys {
    imap_secret_key: String,
    session_seal_key: String,
}

/// 32 random bytes, hex-encoded so they can be passed as an environment variable.
fn random_key() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn is_server_key(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// `None` when there is no key file yet. Keys of any other shape than
/// `random_key` produces are rejected: the server would answer an empty
/// session key by sealing cookies with its fixed development key.
fn read_server_keys(path: &Path) -> Result<Option<ServerKeys>, Box<dyn std::error::Error>> {
    let contents = match fs::read(path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let keys: ServerKeys = serde_json::from_slice(&contents)?;
    if !is_server_key(&keys.imap_secret_key) || !is_server_key(&keys.session_seal_key) {
        return Err(format!("{} does not hold two 64-character hex keys", path.display()).into());
    }
    Ok(Some(keys))
}

/// Reads this installation's keys, creating them on first launch. A key file
/// that exists but cannot be read is an error, never a reason to create new
/// keys: the passwords already stored can only be decrypted with the old ones.
fn load_or_create_server_keys(data_dir: &Path) -> Result<ServerKeys, Box<dyn std::error::Error>> {
    let path = data_dir.join(SERVER_KEYS_FILE);
    if let Some(keys) = read_server_keys(&path)? {
        // A key file restored from a backup can come back readable by other
        // users.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        }
        return Ok(keys);
    }

    let keys = ServerKeys {
        imap_secret_key: random_key()?,
        session_seal_key: random_key()?,
    };
    fs::create_dir_all(data_dir)?;

    // Written under a temporary name first, so a crash mid-write cannot leave
    // a truncated key file that blocks every later launch. The name carries
    // the process id because a second instance may be doing the same.
    let temporary_path = data_dir.join(format!("{SERVER_KEYS_FILE}.{}.tmp", std::process::id()));
    match fs::remove_file(&temporary_path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary_path)?;
    file.write_all(&serde_json::to_vec_pretty(&keys)?)?;
    file.sync_all()?;
    // Closed before the file is linked and removed: Windows can refuse both
    // for a file that is still open.
    drop(file);

    // A hard link, unlike a rename, fails when the key file already exists.
    // An instance that started at the same moment keeps its keys, and this
    // one adopts them.
    let linked = fs::hard_link(&temporary_path, &path);
    fs::remove_file(&temporary_path)?;
    match linked {
        Ok(()) => Ok(keys),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            read_server_keys(&path)?.ok_or_else(|| format!("{} disappeared", path.display()).into())
        }
        Err(error) => Err(error.into()),
    }
}

fn connection_file(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_config_dir().map_err(|error| error.to_string())?;
    Ok(directory.join(CONNECTION_FILE))
}

/// `None` until the user has chosen on the start page.
fn read_connection(path: &Path) -> Result<Option<Connection>, String> {
    let contents = match fs::read(path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not read {}: {error}", path.display())),
    };
    serde_json::from_slice(&contents)
        .map(Some)
        .map_err(|error| format!("{} is not a valid connection file: {error}", path.display()))
}

fn write_connection(path: &Path, connection: &Connection) -> Result<(), String> {
    let write = || -> std::io::Result<()> {
        if let Some(directory) = path.parent() {
            fs::create_dir_all(directory)?;
        }
        // Renamed into place so a crash mid-write cannot leave half a file.
        let temporary_path = path.with_extension("json.tmp");
        fs::write(&temporary_path, serde_json::to_vec_pretty(connection)?)?;
        fs::rename(&temporary_path, path)
    };
    write().map_err(|error| format!("Could not save the connection to {}: {error}", path.display()))
}

/// The origin a server address points at. An address without a scheme is
/// taken as HTTPS; path, query and credentials are dropped, because the mail
/// app is always served from the root of its origin.
fn server_base_url(address: &str) -> Result<Url, String> {
    let address = address.trim();
    if address.is_empty() {
        return Err("Enter the address of the server.".to_string());
    }
    let with_scheme = if address.contains("://") {
        address.to_string()
    } else {
        format!("https://{address}")
    };
    let invalid = || format!("\"{address}\" is not a web address. It should look like https://mail.example.com.");
    let mut url = Url::parse(&with_scheme).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(invalid());
    }
    url.set_path("/");
    url.set_query(None);
    url.set_fragment(None);
    // Neither setter can fail for an HTTP(S) URL with a host.
    let _ = url.set_username("");
    let _ = url.set_password(None);
    Ok(url)
}

/// The bundled start page. Tauri serves bundled files from a custom scheme,
/// except on Windows, whose webview only offers an HTTP host for them.
fn start_page_url(change: bool) -> Url {
    let origin = if cfg!(windows) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    };
    let mut url = Url::parse(origin).expect("the start page URL is valid");
    // Tells the page to ask instead of opening the saved connection again.
    if change {
        url.set_fragment(Some("change"));
    }
    url
}

fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| "The main window is closed.".to_string())
}

fn bring_forward(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// Binds to a random port assigned by the OS, then releases the listener.
/// There is a brief TOCTOU window before Bun binds the same port; if the port
/// is stolen, `wait_for_server` times out and the start page reports it.
fn find_free_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind("127.0.0.1:0")?.local_addr()?.port())
}

/// Polls until a TCP connection to 127.0.0.1:{port} succeeds (server is up)
/// or the timeout is reached.
fn wait_for_server(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if std::net::TcpStream::connect(format!("127.0.0.1:{port}")).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

/// Starts the bundled server on a free port. It runs the standalone Next.js
/// build that build-desktop.sh copies into the app's resources.
fn spawn_local_server(app: &AppHandle) -> Result<LocalServer, Box<dyn std::error::Error>> {
    let port = find_free_port()?;
    let server_js = app.path().resource_dir()?.join("standalone").join("server.js");

    // macOS: ~/Library/Application Support/com.noctuamail.app
    // Linux: ~/.local/share/com.noctuamail.app
    // Windows: %APPDATA%\com.noctuamail.app
    let data_dir = app.path().app_data_dir()?;
    // The server reads this path from an environment variable, and Bun
    // decodes those as UTF-8. Any other path would reach it altered, so its
    // data would end up apart from the keys.
    let data_dir_utf8 = data_dir
        .to_str()
        .ok_or_else(|| format!("the data directory {} is not valid UTF-8", data_dir.display()))?;
    let server_keys = load_or_create_server_keys(&data_dir)?;

    // The event receiver is dropped at once: the plugin's channel holds a
    // single message, so an unread receiver would block the server as soon as
    // its output pipe fills up.
    let (_, process) = app
        .shell()
        .sidecar("bun")?
        .args([&server_js])
        .env("PORT", port.to_string())
        .env("HOSTNAME", "127.0.0.1")
        .env("NODE_ENV", "production")
        .env("APP_ENV_LABEL", "Desktop")
        // Desktop-specific behaviour: skip invite codes on signup, and store
        // IMAP credentials in the local DB by default.
        .env("NOCTUA_DESKTOP_MODE", "true")
        .env("IMAP_CREDENTIALS_STORAGE", "db")
        .env("IMAP_SECRET_KEY", &server_keys.imap_secret_key)
        .env("SESSION_SEAL_KEY", &server_keys.session_seal_key)
        .env("NOCTUA_DATA_DIR", data_dir_utf8)
        .spawn()?;
    Ok(LocalServer { process, port })
}

fn stop_local_server(app: &AppHandle) {
    if let Some(server) = app.state::<ShellState>().local_server.lock().unwrap().take() {
        // Fails only when the process has already exited.
        let _ = server.process.kill();
    }
}

/// Returns the bundled server's origin once it accepts connections, starting
/// the server unless it already runs.
fn start_local_server(app: &AppHandle) -> Result<Url, String> {
    let port = {
        let state = app.state::<ShellState>();
        let mut local_server = state.local_server.lock().unwrap();
        match local_server.as_ref() {
            Some(server) => server.port,
            None => {
                let server = spawn_local_server(app)
                    .map_err(|error| format!("The local server could not be started: {error}"))?;
                let port = server.port;
                *local_server = Some(server);
                port
            }
        }
    };
    if !wait_for_server(port, Duration::from_secs(30)) {
        // Stopped so that the next attempt starts a new process instead of
        // waiting for this one again.
        stop_local_server(app);
        return Err("The local server did not start within 30 seconds.".to_string());
    }
    Ok(Url::parse(&format!("http://127.0.0.1:{port}/")).expect("the local server URL is valid"))
}

/// Lets the mail pages served from `base` open windows and links, set their
/// titles, show notifications and show their downloads in the file manager.
/// They are not bundled with the app, and Tauri refuses commands from such
/// pages unless a capability names their origin.
fn allow_mail_page_commands(app: &AppHandle, base: &Url) -> tauri::Result<()> {
    let origin = base.origin().ascii_serialization();
    let state = app.state::<ShellState>();
    let mut origins = state.mail_page_origins.lock().unwrap();
    if origins.contains(&origin) {
        return Ok(());
    }
    app.add_capability(
        CapabilityBuilder::new(format!("mail-pages-{}", origins.len()))
            .remote(origin.clone())
            // `tauri dev` counts the pages of devUrl as bundled ones.
            .local(tauri::is_dev())
            .windows([MAIN_WINDOW, "noctua-popup-*"])
            .permission("allow-open-detached-window")
            .permission("allow-set-window-title")
            .permission("allow-show-notification")
            .permission("allow-reveal-download")
            .permission(NOTIFICATION_PROBE_PERMISSION)
            .permission(LINK_OPEN_PERMISSION),
    )?;
    origins.insert(origin);
    Ok(())
}

/// Loads the mail app served from `base` in the main window.
fn show_mail_app(app: &AppHandle, base: Url) -> Result<(), String> {
    let previous = app.state::<ShellState>().base_url.lock().unwrap().replace(base.clone());
    if previous.as_ref() != Some(&base) {
        // Windows opened from the previous connection would keep showing its pages.
        for (label, window) in app.webview_windows() {
            if label != MAIN_WINDOW {
                let _ = window.close();
            }
        }
    }
    main_window(app)?.navigate(base).map_err(|error| error.to_string())
}

/// Points the app at `connection`: starts or stops the bundled server as
/// needed, then loads the mail app.
fn open_connection(app: &AppHandle, connection: &Connection) -> Result<(), String> {
    let base = match connection {
        Connection::Local => start_local_server(app)?,
        Connection::Server { url } => {
            let base = server_base_url(url)?;
            stop_local_server(app);
            base
        }
    };
    allow_mail_page_commands(app, &base).map_err(|error| error.to_string())?;
    show_mail_app(app, base)
}

/// Resolves a URL for a new WebviewWindow. App-relative paths (e.g.
/// "/message/window?…") are resolved against the server in use. Fully
/// qualified http(s) URLs are passed through. Other schemes (blob:, data:,
/// etc.) are rejected with an error.
fn resolve_webview_url(url: &str, base: Option<&Url>) -> Result<tauri::WebviewUrl, String> {
    if url.starts_with("http://") || url.starts_with("https://") {
        Url::parse(url)
            .map(tauri::WebviewUrl::External)
            .map_err(|e| format!("Invalid URL \"{url}\": {e}"))
    } else if url.starts_with('/') || !url.contains("://") {
        let base = base.ok_or_else(|| "No mail server is connected yet".to_string())?;
        // Appended to the origin rather than resolved against it: resolving
        // would follow a scheme ("data:…") or a host ("//…") in `url` away
        // from the server.
        let separator = if url.starts_with('/') { "" } else { "/" };
        let absolute = format!("{}{separator}{url}", base.origin().ascii_serialization());
        Url::parse(&absolute)
            .map(tauri::WebviewUrl::External)
            .map_err(|e| format!("Invalid resolved URL \"{absolute}\": {e}"))
    } else {
        Err(format!("Unsupported URL scheme: \"{url}\""))
    }
}

/// Opens a new detached WebView window (used instead of window.open, which
/// `on_new_window` answers by opening the link outside the app). Accepts
/// app-relative paths (e.g. "/message/window?messageId=...") or
/// fully-qualified http(s) URLs.
// Not on the main thread: building a window there deadlocks on Windows.
#[tauri::command(async)]
fn open_detached_window(
    app: AppHandle,
    label: String,
    url: String,
    width: u32,
    height: u32,
    title: Option<String>,
) -> Result<(), String> {
    let base = app.state::<ShellState>().base_url.lock().unwrap().clone();
    let webview_url = resolve_webview_url(&url, base.as_ref())?;
    // Titles the window before its page loads; pages that know more refine it
    // later via `set_window_title`.
    let title = title
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| APP_TITLE.to_owned());

    let window = WebviewWindowBuilder::new(&app, label, webview_url)
        .title(title)
        .inner_size(f64::from(width), f64::from(height))
        .resizable(true);
    watch_pages(window)
        .build()
        .map_err(|e| format!("Failed to open window: {e}"))?;

    Ok(())
}

/// Retitles the calling window. Tauri window titles are independent of
/// `document.title`, so the frontend has to push every change explicitly.
#[tauri::command]
fn set_window_title(window: WebviewWindow, title: String) -> Result<(), String> {
    let title = title.trim();
    if title.is_empty() {
        return Ok(());
    }
    window
        .set_title(title)
        .map_err(|e| format!("Failed to set window title: {e}"))
}

/// Shows a system notification for the calling mail page. `target` says what
/// a click on it opens. The shell does not read it: `on_notification_action`
/// hands it back to the page.
#[tauri::command]
fn show_notification(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    body: String,
    target: serde_json::Value,
) -> Result<(), String> {
    let page = window.url().map_err(|error| error.to_string())?;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .extra(NOTIFICATION_ORIGIN, page.origin().ascii_serialization())
        .extra(NOTIFICATION_TARGET, target)
        .show()
        .map_err(|error| format!("Failed to show the notification: {error}"))
}

/// What the clicked notification opens, if `page` comes from the server that
/// raised it. A notification outlives its page, and the app may have been
/// connected to another server since.
fn clicked_target<'a>(performed: &'a ActionPerformed, page: &Url) -> Option<&'a serde_json::Value> {
    let extra = performed.notification()?.extra();
    if !is_page_of(extra.get(NOTIFICATION_ORIGIN)?.as_str()?, page) {
        return None;
    }
    extra.get(NOTIFICATION_TARGET)
}

/// Gives a window what every window of the app needs to do for its pages,
/// which the webview does not do by itself: report downloads and open links.
fn watch_pages<'a, M: Manager<tauri::Wry>>(
    window: WebviewWindowBuilder<'a, tauri::Wry, M>,
) -> WebviewWindowBuilder<'a, tauri::Wry, M> {
    window.on_download(on_download).on_new_window(on_new_window)
}

/// The mail app opens links in a new window, in a browser a new tab. The
/// shell has neither, so the link goes to the system's default app. Links in
/// the page itself never get here: see `LINK_OPEN_PERMISSION`.
fn on_new_window(url: Url, _features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    if opens_outside_the_app(&url) {
        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
    }
    NewWindowResponse::Deny
}

/// Mail decides where its links point, so only the kinds of link that the
/// shell plugin opens as well leave the app; any other could start a program.
fn opens_outside_the_app(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto" | "tel")
}

/// Whether `page` comes from `origin`, as `Origin::ascii_serialization` wrote
/// it. Pages outside HTTP(S) have no origin of their own and match nothing.
fn is_page_of(origin: &str, page: &Url) -> bool {
    Url::parse(origin).is_ok_and(|url| url.origin() == page.origin())
}

/// Script that raises the DOM event `event` in a page, with `detail` as the
/// event's detail.
fn page_event_script(event: &str, detail: &serde_json::Value) -> String {
    // JSON is valid JavaScript, so neither value needs escaping.
    let event = serde_json::Value::from(event);
    format!("window.dispatchEvent(new CustomEvent({event}, {{ detail: {detail} }}));")
}

/// A click on a notification brings the main window forward and tells its
/// page what to open.
fn on_notification_action(app: &AppHandle, performed: &ActionPerformed) {
    // "tap" is the click on the notification itself.
    if performed.action_id() != "tap" {
        return;
    }
    let Ok(window) = main_window(app) else {
        return;
    };
    bring_forward(&window);
    let page = window.url().ok();
    if let Some(target) = page.as_ref().and_then(|page| clicked_target(performed, page)) {
        let _ = window.eval(page_event_script(NOTIFICATION_OPEN_EVENT, target));
    }
}

/// Follows the downloads of a window. The webview saves them into the
/// Downloads folder without telling the user, so the shell tells the page
/// that started one when it has ended.
fn on_download(webview: Webview, event: DownloadEvent<'_>) -> bool {
    let state = webview.state::<ShellState>();
    match event {
        DownloadEvent::Requested { url, destination } => {
            if let Ok(page) = webview.url() {
                state.downloads.lock().unwrap().start(
                    webview.label(),
                    page.origin().ascii_serialization(),
                    &url,
                    destination.clone(),
                );
            }
        }
        DownloadEvent::Finished { url, path, success } => {
            let finished = state
                .downloads
                .lock()
                .unwrap()
                .finish(webview.label(), &url, path, success);
            if let Some(download) = finished {
                tell_page_of_download(&webview, &download, success);
            }
        }
        _ => {}
    }
    true
}

/// Raises `DOWNLOAD_FINISHED_EVENT` in the page that started `download`,
/// unless the window shows another server's page by now. The page gets the
/// file's name and an id for `reveal_download`, never the path: that would
/// tell a server the name of the user's home folder.
fn tell_page_of_download(webview: &Webview, download: &Download, success: bool) {
    if !webview.url().is_ok_and(|page| is_page_of(&download.origin, &page)) {
        return;
    }
    let file_name = download
        .path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let detail = serde_json::json!({ "id": download.id, "fileName": file_name, "success": success });
    let _ = webview.eval(page_event_script(DOWNLOAD_FINISHED_EVENT, &detail));
}

/// Shows a saved download in the file manager. The page names it by the id
/// the shell gave it, so it can show nothing but its own downloads.
// Not on the main thread: on Linux this waits for the file manager to answer.
#[tauri::command(async)]
fn reveal_download(app: AppHandle, window: WebviewWindow, id: u32) -> Result<(), String> {
    let page = window.url().map_err(|error| error.to_string())?;
    let path = {
        let state = app.state::<ShellState>();
        let downloads = state.downloads.lock().unwrap();
        downloads
            .saved(id, &page)
            .map(|download| download.path.clone())
            .ok_or("This download is no longer known.")?
    };
    if !path.exists() {
        return Err("The file is no longer where it was saved.".to_string());
    }
    tauri_plugin_opener::reveal_item_in_dir(&path)
        .map_err(|error| format!("Failed to show the file: {error}"))
}

#[tauri::command]
fn connection_settings(app: AppHandle) -> ConnectionSettings {
    match connection_file(&app).and_then(|path| read_connection(&path)) {
        Ok(connection) => ConnectionSettings { connection, error: None },
        Err(error) => ConnectionSettings {
            connection: None,
            error: Some(error),
        },
    }
}

/// Opens `connection` and keeps it as the choice for the next launch. The
/// start page calls this with the user's choice, and with the saved one on
/// every launch. Returns the connection as it was opened. Runs off the main
/// thread, because starting the bundled server takes a moment.
#[tauri::command(async)]
fn connect(app: AppHandle, connection: Connection) -> Result<Connection, String> {
    // Saved as the address the app will load, not as it was typed.
    let connection = match connection {
        Connection::Server { url } => Connection::Server {
            url: server_base_url(&url)?.into(),
        },
        Connection::Local => Connection::Local,
    };
    let path = connection_file(&app)?;
    if read_connection(&path).ok().flatten().as_ref() != Some(&connection) {
        write_connection(&path, &connection)?;
    }
    open_connection(&app, &connection)?;
    Ok(connection)
}

fn app_menu(handle: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let change = MenuItem::with_id(handle, CONNECTION_MENU_ID, "Connection…", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(handle)?;
    if cfg!(target_os = "macos") {
        let menu = Menu::default(handle)?;
        // The first submenu is the application menu, which starts with
        // "About" and a separator.
        if let Some(application_menu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
            application_menu.insert_items(&[&change, &separator], 2)?;
        }
        Ok(menu)
    } else {
        // Windows have no menu bar on these platforms unless the app sets
        // one; this one exists for the entry alone.
        let quit = PredefinedMenuItem::quit(handle, None)?;
        let file = Submenu::with_items(handle, "File", true, &[&change, &separator, &quit])?;
        Menu::with_items(handle, &[&file])
    }
}

fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    if event.id() != CONNECTION_MENU_ID {
        return;
    }
    if let Ok(window) = main_window(app) {
        // The title is the mail app's until the next page sets its own.
        let _ = window.set_title(APP_TITLE);
        let _ = window.navigate(start_page_url(true));
        bring_forward(&window);
    }
}

fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            open_detached_window,
            set_window_title,
            show_notification,
            reveal_download,
            connection_settings,
            connect
        ])
        .manage(ShellState::default());

    // `tauri dev` loads devUrl and serves no bundled pages, so the menu entry
    // would open nothing there.
    let builder = if tauri::is_dev() {
        builder
    } else {
        builder.menu(app_menu).on_menu_event(on_menu_event)
    };

    builder
        .setup(|app| {
            // Registered before any page loads: the plugin reports clicks only
            // for notifications shown while a handler exists.
            let handle = app.handle().clone();
            app.notification()
                .on_action(move |performed| on_notification_action(&handle, performed))?;

            // A packaged build opens on the start page, which connects on its
            // own. `tauri dev` opens on devUrl, the mail app's dev server,
            // which is therefore connected from the start.
            if tauri::is_dev() {
                let base = app
                    .config()
                    .build
                    .dev_url
                    .clone()
                    .ok_or("tauri.conf.json sets no devUrl")?;
                allow_mail_page_commands(app.handle(), &base)?;
                *app.state::<ShellState>().base_url.lock().unwrap() = Some(base);
            }

            // Built here, not by Tauri from the configuration: only a window
            // built in code can be given the handlers of `watch_pages`.
            let main = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == MAIN_WINDOW)
                .ok_or("tauri.conf.json defines no main window")?;
            watch_pages(WebviewWindowBuilder::from_config(app.handle(), main)?).build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let state = window.state::<ShellState>();
                state.downloads.lock().unwrap().forget_window(window.label());
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Noctua Mail");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_address_is_reduced_to_its_origin() {
        for (address, expected) in [
            ("mail.example.com", "https://mail.example.com/"),
            ("mail.example.com:8443/inbox", "https://mail.example.com:8443/"),
            ("  https://mail.example.com/login?next=1#top ", "https://mail.example.com/"),
            ("http://192.0.2.10:3654", "http://192.0.2.10:3654/"),
            ("https://user:secret@mail.example.com", "https://mail.example.com/"),
        ] {
            assert_eq!(server_base_url(address).unwrap().as_str(), expected, "{address:?}");
        }
    }

    #[test]
    fn unusable_server_addresses_are_rejected() {
        for address in [
            "",
            "   ",
            "https://",
            "mail example.com",
            "ftp://mail.example.com",
            "file:///etc/hosts",
            "javascript:alert(1)",
        ] {
            assert!(server_base_url(address).is_err(), "{address:?}");
        }
    }

    #[test]
    fn connection_round_trips_through_its_file() {
        let directory = std::env::temp_dir().join(format!("noctua-connection-test-{}", std::process::id()));
        let path = directory.join("nested").join(CONNECTION_FILE);
        assert_eq!(read_connection(&path), Ok(None));

        for connection in [
            Connection::Local,
            Connection::Server {
                url: "https://mail.example.com/".to_string(),
            },
        ] {
            write_connection(&path, &connection).unwrap();
            assert_eq!(read_connection(&path), Ok(Some(connection)));
        }

        fs::write(&path, "{\"mode\":\"elsewhere\"}").unwrap();
        assert!(read_connection(&path).is_err());
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn connection_file_uses_the_names_the_start_page_sends() {
        assert_eq!(serde_json::to_string(&Connection::Local).unwrap(), r#"{"mode":"local"}"#);
        assert_eq!(
            serde_json::from_str::<Connection>(r#"{"mode":"server","url":"https://mail.example.com/"}"#).unwrap(),
            Connection::Server {
                url: "https://mail.example.com/".to_string()
            }
        );
    }

    #[test]
    fn window_urls_resolve_against_the_server_in_use() {
        let base = Url::parse("https://mail.example.com/").unwrap();
        let resolved = |url: &str| match resolve_webview_url(url, Some(&base)) {
            Ok(tauri::WebviewUrl::External(url)) => url.to_string(),
            other => panic!("unexpected result for {url:?}: {other:?}"),
        };
        assert_eq!(resolved("/message/window?messageId=1"), "https://mail.example.com/message/window?messageId=1");
        assert_eq!(resolved("compose/window"), "https://mail.example.com/compose/window");
        assert_eq!(resolved("https://other.example.com/page"), "https://other.example.com/page");

        assert!(resolve_webview_url("/message/window", None).is_err());
        assert!(resolve_webview_url("blob://example", Some(&base)).is_err());
    }

    #[test]
    fn app_relative_window_urls_cannot_leave_the_server() {
        let base = Url::parse("https://mail.example.com/").unwrap();
        for url in [
            "//other.example.com/page",
            "@other.example.com/page",
            "data:text/html,page",
            "javascript:alert(1)",
            "file:/etc/hosts",
        ] {
            match resolve_webview_url(url, Some(&base)) {
                Ok(tauri::WebviewUrl::External(resolved)) => {
                    assert_eq!(resolved.origin(), base.origin(), "{url:?} became {resolved}");
                }
                other => panic!("unexpected result for {url:?}: {other:?}"),
            }
        }
    }

    #[test]
    fn start_page_url_marks_a_requested_change() {
        assert_eq!(start_page_url(false).fragment(), None);
        assert_eq!(start_page_url(true).fragment(), Some("change"));
    }

    /// A click as the notification plugin reports it: the notification that
    /// `show_notification` builds, in the plugin's own form.
    fn click(origin: &str, target: &serde_json::Value) -> ActionPerformed {
        let shown: tauri_plugin_notification::NotificationData = serde_json::from_value(serde_json::json!({
            "title": "New mail",
            "body": "Quarterly report",
            "extra": { (NOTIFICATION_ORIGIN): origin, (NOTIFICATION_TARGET): target },
        }))
        .unwrap();
        serde_json::from_value(serde_json::json!({
            "actionId": "tap",
            "inputValue": null,
            "notification": shown,
        }))
        .unwrap()
    }

    #[test]
    fn a_click_reaches_only_pages_of_the_server_that_raised_the_notification() {
        let target = serde_json::json!({
            "url": "/?accountId=a1&messageId=%3Cm1%40example.com%3E",
            "messageId": "<m1@example.com>",
            "accountId": "a1",
        });
        let performed = click("https://mail.example.com", &target);
        let page = |url: &str| Url::parse(url).unwrap();

        assert_eq!(
            clicked_target(&performed, &page("https://mail.example.com/?folder=inbox")),
            Some(&target)
        );
        for other in [
            "https://other.example.com/",
            "http://mail.example.com/",
            "https://mail.example.com:8443/",
            "tauri://localhost/",
        ] {
            assert_eq!(clicked_target(&performed, &page(other)), None, "{other}");
        }
    }

    #[test]
    fn a_click_without_a_usable_origin_reaches_no_page() {
        let target = serde_json::json!({ "url": "/" });
        let start_page = start_page_url(false);
        // Pages outside HTTP(S) have no origin of their own; two of them must
        // not pass for the same server.
        for origin in ["null", "", "tauri://localhost"] {
            assert_eq!(clicked_target(&click(origin, &target), &start_page), None, "{origin:?}");
        }
    }

    #[test]
    fn page_event_script_passes_the_detail_as_data() {
        let target = serde_json::json!({
            "url": "/?q=</script>`${alert(1)}`\u{2028}",
            "messageId": "<quote\"apostrophe'backslash\\@example.com>",
            "accountId": null,
        });
        let script = page_event_script(NOTIFICATION_OPEN_EVENT, &target);
        let detail = script
            .strip_prefix("window.dispatchEvent(new CustomEvent(\"noctua:notification-open\", { detail: ")
            .and_then(|rest| rest.strip_suffix(" }));"))
            .unwrap_or_else(|| panic!("unexpected script: {script}"));
        assert_eq!(serde_json::from_str::<serde_json::Value>(detail).unwrap(), target);
    }

    fn address(url: &str) -> Url {
        Url::parse(url).unwrap()
    }

    #[test]
    fn only_links_to_the_web_mail_addresses_and_phone_numbers_leave_the_app() {
        for link in [
            "https://example.com/offer?id=1#top",
            "http://example.com/",
            "mailto:someone@example.com?subject=Hello",
            "tel:+15550100",
        ] {
            assert!(opens_outside_the_app(&address(link)), "{link}");
        }
        for link in [
            "file:///Applications/Calculator.app",
            "javascript:alert(1)",
            "data:text/html,<p>hello</p>",
            "blob:https://mail.example.com/0f1e2d3c",
            "smb://files.example.com/share",
            "ms-msdt:/id",
        ] {
            assert!(!opens_outside_the_app(&address(link)), "{link}");
        }
    }

    #[test]
    fn a_finished_download_is_the_oldest_one_of_its_window_and_address() {
        let origin = "https://mail.example.com".to_string();
        let report = address("https://mail.example.com/api/attachments/1");
        let photo = address("https://mail.example.com/api/attachments/2");
        let mut downloads = Downloads::default();
        downloads.start("main", origin.clone(), &report, "/downloads/report.pdf".into());
        downloads.start("noctua-popup-1", origin.clone(), &report, "/downloads/report (1).pdf".into());
        downloads.start("main", origin.clone(), &photo, "/downloads/photo.jpg".into());
        downloads.start("main", origin.clone(), &report, "/downloads/report (2).pdf".into());

        let finished = |downloads: &mut Downloads, window: &str, url: &Url| {
            downloads
                .finish(window, url, None, true)
                .map(|download| download.path)
        };
        assert_eq!(
            finished(&mut downloads, "noctua-popup-1", &report),
            Some("/downloads/report (1).pdf".into())
        );
        assert_eq!(finished(&mut downloads, "main", &report), Some("/downloads/report.pdf".into()));
        assert_eq!(finished(&mut downloads, "main", &report), Some("/downloads/report (2).pdf".into()));
        assert_eq!(finished(&mut downloads, "main", &report), None);
        assert_eq!(finished(&mut downloads, "noctua-popup-1", &photo), None);
    }

    #[test]
    fn a_closed_window_takes_its_running_downloads_with_it() {
        let origin = "https://mail.example.com".to_string();
        let url = address("https://mail.example.com/api/attachments/1");
        let mut downloads = Downloads::default();
        downloads.start("main", origin.clone(), &url, "/downloads/report.pdf".into());
        downloads.start("noctua-popup-1", origin, &url, "/downloads/report (1).pdf".into());
        let saved = downloads.finish("noctua-popup-1", &url, None, true).unwrap().id;
        downloads.start("noctua-popup-1", "https://mail.example.com".into(), &url, "/downloads/report (2).pdf".into());

        downloads.forget_window("noctua-popup-1");

        assert_eq!(downloads.finish("noctua-popup-1", &url, None, true), None);
        assert!(downloads.saved(saved, &url).is_some());
        assert!(downloads.finish("main", &url, None, true).is_some());
    }

    #[test]
    fn the_path_the_webview_reports_replaces_the_planned_one() {
        let url = address("https://mail.example.com/api/attachments/1");
        let mut downloads = Downloads::default();
        downloads.start("main", "https://mail.example.com".into(), &url, "/downloads/report.pdf".into());

        let finished = downloads
            .finish("main", &url, Some("/elsewhere/report.pdf".into()), true)
            .unwrap();
        assert_eq!(finished.path, PathBuf::from("/elsewhere/report.pdf"));
        assert_eq!(
            downloads.saved(finished.id, &url).map(|download| &download.path),
            Some(&finished.path)
        );
    }

    #[test]
    fn only_the_newest_saved_downloads_can_be_shown() {
        let origin = "https://mail.example.com".to_string();
        let mut downloads = Downloads::default();
        let download = |downloads: &mut Downloads, success: bool| {
            let url = address("https://mail.example.com/api/attachments/1");
            downloads.start("main", origin.clone(), &url, "/downloads/report.pdf".into());
            downloads.finish("main", &url, None, success).unwrap().id
        };

        let page = address("https://mail.example.com/");

        let failed = download(&mut downloads, false);
        assert_eq!(downloads.saved(failed, &page), None);

        let first = download(&mut downloads, true);
        for _ in 1..REVEALABLE_DOWNLOADS {
            download(&mut downloads, true);
        }
        assert!(downloads.saved(first, &page).is_some());
        let newest = download(&mut downloads, true);
        assert_eq!(downloads.saved(first, &page), None);
        assert!(downloads.saved(newest, &page).is_some());
        assert!(downloads.running.is_empty());
    }

    #[test]
    fn a_saved_download_can_only_be_shown_by_the_server_that_started_it() {
        let url = address("https://mail.example.com/api/attachments/1");
        let mut downloads = Downloads::default();
        downloads.start("main", "https://mail.example.com".into(), &url, "/downloads/report.pdf".into());
        let id = downloads.finish("main", &url, None, true).unwrap().id;

        assert!(downloads.saved(id, &address("https://mail.example.com/message/window")).is_some());
        assert_eq!(downloads.saved(id, &address("https://other.example.com/")), None);
        assert_eq!(downloads.saved(id, &address("http://mail.example.com/")), None);
        assert_eq!(downloads.saved(id + 1, &address("https://mail.example.com/")), None);
    }
}
