fn main() {
    // Listing the commands gives each one a permission. Tauri refuses a command
    // from any page it did not bundle unless a capability grants that permission
    // to the page's origin, and the mail app is served by a server, not bundled.
    let attributes = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "open_detached_window",
            "close_detached_window",
            "set_window_title",
            "show_notification",
            "reveal_download",
            "can_open_file",
            "open_after_download",
            "connection_settings",
            "connect",
        ]),
    );
    tauri_build::try_build(attributes).expect("failed to run the Tauri build script");
}
