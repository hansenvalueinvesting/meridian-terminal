//! Updating from inside the app. New versions come from the releases on GitHub,
//! and are installed only if they carry Meridian Terminal's own signature.
//! Settings and the watchlist are kept outside the app and are not touched.

use crate::{server, NAME};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Whether an update is being installed, so it is never done twice at once.
#[derive(Default)]
pub struct Updating(AtomicBool);

async fn find(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

/// The newer version there is, if there is one.
#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    Ok(find(&app).await?.map(|update| update.version))
}

/// Download the newest version, put it in place and open it.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    if app.state::<Updating>().0.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let done = install(&app).await;
    app.state::<Updating>().0.store(false, Ordering::SeqCst);
    done
}

async fn install(app: &AppHandle) -> Result<(), String> {
    let update = find(app).await?.ok_or("Meridian Terminal is up to date.")?;
    // The download checks the signature. The server goes on running until it is done.
    let package = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| format!("The update could not be downloaded: {e}"))?;
    server::stop(app);
    if let Err(e) = update.install(package) {
        let _ = server::start(app);
        return Err(format!("The update could not be installed: {e}"));
    }
    app.restart()
}

/// "Check for Updates…" in the app's menu.
pub fn check_from_menu(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let say = |text: String, kind| app.dialog().message(text).title(NAME).kind(kind).show(|_| {});
        match find(&app).await {
            Err(e) => say(format!("Could not check for updates: {e}"), MessageDialogKind::Error),
            Ok(None) => say(
                format!("{NAME} {} is the latest version.", app.package_info().version),
                MessageDialogKind::Info,
            ),
            Ok(Some(update)) => {
                let installing = app.clone();
                app.dialog()
                    .message(format!("{NAME} {} is available. Your settings and watchlist are not touched.", update.version))
                    .title(NAME)
                    .buttons(MessageDialogButtons::OkCancelCustom("Update and restart".into(), "Later".into()))
                    .show(move |yes| {
                        if !yes {
                            return;
                        }
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = install_update(installing.clone()).await {
                                installing.dialog().message(e).title(NAME).kind(MessageDialogKind::Error).show(|_| {});
                            }
                        });
                    });
            }
        }
    });
}
