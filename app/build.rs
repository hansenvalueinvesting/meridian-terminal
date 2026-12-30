fn main() {
    // The window shows a page served over HTTP, so each command that page may
    // call has to be named here and allowed in capabilities/main.json.
    let manifest = tauri_build::AppManifest::new().commands(&["check_update", "install_update"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("could not prepare the app");
}
