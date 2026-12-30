//! Meridian Terminal as an app: its server in the background, its page in a
//! window. Closing the window quits it and stops the server.

mod server;
mod update;

use tauri::menu::{Menu, MenuItem};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, RunEvent, Theme, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

const NAME: &str = "Meridian Terminal";

fn open_outside(app: &AppHandle, url: &tauri::Url) {
    if url.scheme() == "https" {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn show(app: &AppHandle, page: tauri::Url) -> tauri::Result<()> {
    let origin = page.origin();
    let (here, popup) = (app.clone(), app.clone());
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(page))
        .title(NAME)
        .inner_size(1500.0, 950.0)
        .min_inner_size(900.0, 600.0)
        .theme(Some(Theme::Dark))
        .background_color(tauri::webview::Color(0, 0, 0, 255))
        .zoom_hotkeys_enabled(true)
        // The window shows Meridian Terminal and nothing else. Links open in the browser.
        .on_navigation(move |url| {
            let ours = url.origin() == origin;
            if !ours {
                open_outside(&here, url);
            }
            ours
        })
        .on_new_window(move |url, _| {
            open_outside(&popup, &url);
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .menu(|app| {
            let menu = Menu::default(app)?;
            let check = MenuItem::with_id(app, "update", "Check for Updates…", true, None::<&str>)?;
            if let Some(first) = menu.items()?.first().and_then(|item| item.as_submenu().cloned()) {
                first.insert(&check, 1)?;
            }
            Ok(menu)
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(server::Server::default())
        .manage(update::Updating::default())
        .invoke_handler(tauri::generate_handler![update::check_update, update::install_update])
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "update" {
                update::check_from_menu(app.clone());
            }
        })
        .setup(|app| {
            let app = app.handle().clone();
            std::thread::spawn(move || {
                let opened = server::start(&app).and_then(|page| {
                    let shown = app.clone();
                    app.run_on_main_thread(move || show(&shown, page).expect("the window could not open"))
                        .map_err(|e| e.to_string())
                });
                if let Err(problem) = opened {
                    app.dialog().message(problem).title(NAME).kind(MessageDialogKind::Error).blocking_show();
                    app.exit(1);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Meridian Terminal could not open");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            server::stop(app);
        }
    });
}
