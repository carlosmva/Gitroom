use std::sync::Mutex;
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_shell::{process::{CommandChild, CommandEvent}, ShellExt};

struct Backend(Mutex<Option<CommandChild>>);

impl Backend {
    fn stop(&self) {
        let child = self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(child) = child {
            if let Err(error) = child.kill() {
                eprintln!("[backend] shutdown failed: {error}");
            }
        }
    }
}

fn backend_path() -> String {
    let path = std::env::var("PATH").unwrap_or_default();
    #[cfg(target_os = "macos")]
    {
        return format!("/opt/homebrew/bin:/usr/local/bin:{path}");
    }
    #[cfg(target_os = "windows")]
    {
        let mut entries = Vec::new();
        for variable in ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"] {
            if let Some(root) = std::env::var_os(variable) {
                for suffix in ["Git\\cmd", "Git\\bin", "GitHub CLI"] {
                    let candidate = std::path::PathBuf::from(&root).join(suffix);
                    if candidate.is_dir() {
                        entries.push(candidate.display().to_string());
                    }
                }
            }
        }
        if !entries.is_empty() {
            entries.push(path.clone());
            return entries.join(";");
        }
    }
    path
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            window_minimize,
            window_toggle_maximize,
            window_close
        ])
        .setup(|app| {
            let path = backend_path();
            let sidecar = app
                .shell()
                .sidecar("git-repo-manager")?
                .set_process_group(true)
                .kill_on_drop(true)
                .env("GIT_MANAGER_BIND", "127.0.0.1:8787")
                .env("GIT_MANAGER_EXIT_ON_STDIN_EOF", "1")
                .env("PATH", path);
            let (mut events, child) = sidecar.spawn()?;
            app.manage(Backend(Mutex::new(Some(child))));
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while let Some(event) = events.recv().await {
                    match event {
                        CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
                            eprintln!("[backend] {}", String::from_utf8_lossy(&line).trim_end());
                        }
                        CommandEvent::Error(error) => eprintln!("[backend] error: {error}"),
                        CommandEvent::Terminated(status) => {
                            eprintln!("[backend] exited: code {:?}, signal {:?}", status.code, status.signal);
                            handle.state::<Backend>().stop();
                            break;
                        }
                        _ => {}
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Gitroom")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                app.state::<Backend>().stop();
            }
        });
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::WebviewWindow) -> Result<(), String> {
    let maximized = window.is_maximized().map_err(|error| error.to_string())?;
    if maximized {
        window.unmaximize().map_err(|error| error.to_string())
    } else {
        window.maximize().map_err(|error| error.to_string())
    }
}

#[tauri::command]
fn window_close(window: tauri::WebviewWindow) -> Result<(), String> {
    window.close().map_err(|error| error.to_string())
}

