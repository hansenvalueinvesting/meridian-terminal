//! Meridian Terminal's server, run as a helper of the app, on this computer only.
//!
//! The app holds the server's standard input open: when the app ends, however
//! it ends, that closes and the server stops itself.
//! shortcut: a server that crashes is not started again, reopen the app; restart it here if that ever happens.

use std::fs::File;
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url};

const START_TIMEOUT: Duration = Duration::from_secs(30);
const STOP_TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Default)]
pub struct Server(Mutex<State>);

#[derive(Default)]
struct State {
    child: Option<Child>,
    /// Chosen at the first start and kept, so a page already open still finds its server.
    port: Option<u16>,
}

/// Settings, watchlist and access key, where every earlier version kept them.
fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    match std::env::var_os("MERIDIAN_DATA") {
        Some(dir) => Ok(dir.into()),
        None => app.path().data_dir().map(|dir| dir.join("Meridian")).map_err(|e| e.to_string()),
    }
}

fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| e.to_string())?;
    Ok(listener.local_addr().map_err(|e| e.to_string())?.port())
}

/// Start the server and wait until it answers. Gives the address to open.
pub fn start(app: &AppHandle) -> Result<Url, String> {
    let data = data_dir(app)?;
    let node = std::env::current_exe().map_err(|e| e.to_string())?.with_file_name("node");
    let program = app.path().resource_dir().map_err(|e| e.to_string())?.join("server/server.js");
    let logs = app.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&logs).map_err(|e| e.to_string())?;
    let log = File::create(logs.join("server.log")).map_err(|e| e.to_string())?;
    let errors = log.try_clone().map_err(|e| e.to_string())?;

    let server = app.state::<Server>();
    let mut state = server.0.lock().unwrap();
    let port = match state.port {
        Some(port) => port,
        None => free_port()?,
    };
    state.port = Some(port);
    let mut child = Command::new(node)
        .arg(program)
        .args([&port.to_string(), "--in-app"])
        .env("MERIDIAN_DATA", &data)
        .stdin(Stdio::piped())
        .stdout(log)
        .stderr(errors)
        .spawn()
        .map_err(|e| format!("Meridian Terminal could not start: {e}"))?;

    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let deadline = Instant::now() + START_TIMEOUT;
    let mut answers = false;
    while !answers && Instant::now() < deadline && matches!(child.try_wait(), Ok(None)) {
        std::thread::sleep(Duration::from_millis(50));
        answers = TcpStream::connect_timeout(&address, Duration::from_secs(1)).is_ok();
    }
    if !answers {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("Meridian Terminal did not start. Its log is in {}.", logs.display()));
    }
    state.child = Some(child);
    // The server has written its access key by the time it answers.
    let key = std::fs::read_to_string(data.join("server-key")).map_err(|e| e.to_string())?;
    format!("http://localhost:{port}/?k={}", key.trim()).parse().map_err(|_| "Bad address".to_string())
}

/// Stop the server, giving it time to finish.
pub fn stop(app: &AppHandle) {
    let Some(mut child) = app.state::<Server>().0.lock().unwrap().child.take() else { return };
    drop(child.stdin.take());
    let deadline = Instant::now() + STOP_TIMEOUT;
    while Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
}
