// Prevents a console window from appearing on Windows in release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use tauri::Manager;

// Sidecar types and imports are only needed in release builds.
// In dev mode (`tauri dev`) Tauri loads devUrl directly — no sidecar is spawned.
#[cfg(not(debug_assertions))]
use std::{fs, io::Write, net::TcpListener, path::Path};
#[cfg(not(debug_assertions))]
use tauri_plugin_shell::{process::CommandChild, ShellExt};

// Only the release-only server start-up calls getrandom; this reference keeps
// dev builds from reporting the dependency as unused.
#[cfg(debug_assertions)]
use getrandom as _;

/// Holds the Bun sidecar process so it stays alive for the duration of the app.
#[cfg(not(debug_assertions))]
struct ServerProcess(Mutex<Option<CommandChild>>);

/// Stores the sidecar server port so that the `open_detached_window` command
/// can resolve app-relative URLs to absolute `http://127.0.0.1:{port}/…` URLs.
struct ServerPort(Mutex<Option<u16>>);

/// Keys the server needs to encrypt stored mail passwords and to seal session
/// cookies. A hosted server takes them from its environment; the desktop app
/// has no such environment, so every installation creates its own.
#[cfg(not(debug_assertions))]
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerKeys {
    imap_secret_key: String,
    session_seal_key: String,
}

#[cfg(not(debug_assertions))]
const SERVER_KEYS_FILE: &str = "server-keys.json";

/// 32 random bytes, hex-encoded so they can be passed as an environment variable.
#[cfg(not(debug_assertions))]
fn random_key() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(not(debug_assertions))]
fn is_server_key(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// `None` when there is no key file yet. Keys of any other shape than
/// `random_key` produces are rejected: the server would answer an empty
/// session key by sealing cookies with its fixed development key.
#[cfg(not(debug_assertions))]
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
#[cfg(not(debug_assertions))]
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

/// Binds to a random port assigned by the OS, records it, then releases the
/// listener. There is a brief TOCTOU window before Bun binds the same port;
/// if the port is stolen, `wait_for_server` will time out and the error is
/// reported to the user.
#[cfg(not(debug_assertions))]
fn find_free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("failed to bind to any port");
    listener.local_addr().unwrap().port()
}

/// Polls until a TCP connection to 127.0.0.1:{port} succeeds (server is up)
/// or the timeout is reached.
#[cfg(not(debug_assertions))]
fn wait_for_server(port: u16, timeout: std::time::Duration) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    while std::time::Instant::now() < deadline {
        if std::net::TcpStream::connect(format!("127.0.0.1:{port}")).is_ok() {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    false
}

/// Resolves a URL for a new WebviewWindow. App-relative paths (e.g.
/// "/message/window?…") are turned into `WebviewUrl::External` pointing at the
/// local sidecar server. Fully-qualified http(s) URLs are passed through as
/// `WebviewUrl::External`. Unrecognised schemes (blob:, data:, etc.) are
/// rejected with an error.
fn resolve_webview_url(url: &str, server_port: Option<u16>) -> Result<tauri::WebviewUrl, String> {
    if url.starts_with("http://") || url.starts_with("https://") {
        tauri::Url::parse(url)
            .map(tauri::WebviewUrl::External)
            .map_err(|e| format!("Invalid URL \"{url}\": {e}"))
    } else if url.starts_with('/') || !url.contains("://") {
        // App-relative path — resolve against the local sidecar server.
        let port = server_port.ok_or_else(|| "Server port not available yet".to_string())?;
        let absolute = format!("http://127.0.0.1:{port}{}", if url.starts_with('/') { url.to_string() } else { format!("/{url}") });
        tauri::Url::parse(&absolute)
            .map(tauri::WebviewUrl::External)
            .map_err(|e| format!("Invalid resolved URL \"{absolute}\": {e}"))
    } else {
        Err(format!("Unsupported URL scheme: \"{url}\""))
    }
}

/// Opens a new detached WebView window (used instead of window.open which is
/// blocked in the Tauri WebView). Accepts app-relative paths (e.g.
/// "/message/window?messageId=...") or fully-qualified http(s) URLs.
#[tauri::command]
fn open_detached_window(
    app: tauri::AppHandle,
    label: String,
    url: String,
    width: u32,
    height: u32,
    title: Option<String>,
) -> Result<(), String> {
    let port = app.state::<ServerPort>().0.lock().unwrap().to_owned();
    let webview_url = resolve_webview_url(&url, port)?;
    // Titles the window before its page loads; pages that know more refine it
    // later via `set_window_title`.
    let title = title
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Noctua Mail".to_owned());

    tauri::WebviewWindowBuilder::new(&app, label, webview_url)
        .title(title)
        .inner_size(f64::from(width), f64::from(height))
        .resizable(true)
        .build()
        .map_err(|e| format!("Failed to open window: {e}"))?;

    Ok(())
}

/// Retitles the calling window. Tauri window titles are independent of
/// `document.title`, so the frontend has to push every change explicitly.
#[tauri::command]
fn set_window_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
    let title = title.trim();
    if title.is_empty() {
        return Ok(());
    }
    window
        .set_title(title)
        .map_err(|e| format!("Failed to set window title: {e}"))
}

fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![open_detached_window, set_window_title])
        .manage(ServerPort(Mutex::new(None)));

    // Only register ServerProcess state in release builds (sidecar is not used in dev)
    #[cfg(not(debug_assertions))]
    let builder = builder.manage(ServerProcess(Mutex::new(None)));

    builder
        .setup(|app| {
            #[cfg(not(debug_assertions))]
            {
                let port = find_free_port();

                // Store the port so open_detached_window can resolve relative URLs.
                *app.state::<ServerPort>().0.lock().unwrap() = Some(port);

                // Resolve the Next.js standalone server.js from the bundle's resource dir.
                // build-desktop.sh copies .next/standalone → <Resources>/standalone/
                let resource_dir = app.path().resource_dir()?;
                let server_js = resource_dir.join("standalone").join("server.js");

                // Resolve the OS-appropriate data directory for this app.
                // On macOS: ~/Library/Application Support/com.noctuamail.app
                // On Linux: ~/.local/share/com.noctuamail.app
                // On Windows: %APPDATA%\com.noctuamail.app
                let data_dir = app.path().app_data_dir()?;
                // The server reads this path from an environment variable, and
                // Bun decodes those as UTF-8. Any other path would reach it
                // altered, so its data would end up apart from the keys.
                let data_dir_utf8 = data_dir.to_str().ok_or_else(|| {
                    format!(
                        "the data directory {} is not valid UTF-8",
                        data_dir.display()
                    )
                })?;
                let server_keys = load_or_create_server_keys(&data_dir)?;

                // Spawn the Bun sidecar with the Next.js server. The event
                // receiver is dropped at once: the plugin's channel holds a
                // single message, so an unread receiver would block the
                // server as soon as its output pipe fills up.
                let (_, child) = app
                    .shell()
                    .sidecar("bun")?
                    .args([server_js.to_str().unwrap()])
                    .env("PORT", port.to_string())
                    .env("HOSTNAME", "127.0.0.1")
                    .env("NODE_ENV", "production")
                    .env("APP_ENV_LABEL", "Desktop")
                    // Desktop-specific behaviour: skip invite codes on signup,
                    // and store IMAP credentials in the local DB by default.
                    .env("NOCTUA_DESKTOP_MODE", "true")
                    .env("IMAP_CREDENTIALS_STORAGE", "db")
                    .env("IMAP_SECRET_KEY", &server_keys.imap_secret_key)
                    .env("SESSION_SEAL_KEY", &server_keys.session_seal_key)
                    // Store all user data in the OS-appropriate app data directory.
                    .env("NOCTUA_DATA_DIR", data_dir_utf8)
                    .spawn()?;

                // Keep the child alive in app state (dropping it would kill the process)
                *app.state::<ServerProcess>().0.lock().unwrap() = Some(child);

                // Wait for the sidecar server in a background thread to avoid
                // blocking the main/event-loop thread during startup.
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    if !wait_for_server(port, std::time::Duration::from_secs(30)) {
                        eprintln!("[noctua] server did not become ready within 30s");
                    }
                    // Navigate the pre-created (but hidden) main window to the
                    // server URL, then show it.
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let _ = window.navigate(
                            tauri::Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap(),
                        );
                        let _ = window.show();
                    }
                });
            }

            // In dev mode the window is visible from the start (devUrl is loaded automatically).
            // Store the dev server port so open_detached_window can resolve relative URLs.
            #[cfg(debug_assertions)]
            {
                *app.state::<ServerPort>().0.lock().unwrap() = Some(3655);
                let window = app.get_webview_window("main").unwrap();
                window.show()?;
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Noctua Mail");
}
