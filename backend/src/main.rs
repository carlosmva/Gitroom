mod bitbucket;
mod file_actions;
mod local_workflows;
mod pull_requests;

use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    env,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
};
use tokio::{process::Command, task::JoinSet, time::{timeout, Duration}};
use tower_http::{cors::{AllowOrigin, CorsLayer}, services::ServeDir};

#[derive(Clone)]
struct AppState {
    roots: Arc<Mutex<Vec<PathBuf>>>,
    bitbucket: bitbucket::Client,
}

#[derive(Debug, Serialize)]
struct ApiErrorBody {
    error: String,
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn bad_request(message: impl Into<String>) -> Self {
        Self { status: StatusCode::BAD_REQUEST, message: message.into() }
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self { status: StatusCode::NOT_FOUND, message: message.into() }
    }

    fn conflict(message: impl Into<String>) -> Self {
        Self { status: StatusCode::CONFLICT, message: message.into() }
    }

    fn upstream(message: impl Into<String>) -> Self {
        Self { status: StatusCode::BAD_GATEWAY, message: message.into() }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self { status: StatusCode::INTERNAL_SERVER_ERROR, message: message.into() }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> axum::response::Response {
        (self.status, Json(ApiErrorBody { error: self.message })).into_response()
    }
}

#[derive(Debug, Serialize)]
struct ConfigResponse {
    roots: Vec<String>,
    platform: &'static str,
}

#[derive(Debug, Serialize)]
struct AuthResponse {
    authenticated: bool,
    account: Option<String>,
    message: String,
    pending: bool,
    login_error: Option<String>,
}

#[derive(Debug, Serialize)]
struct RepoSummary {
    path: String,
    name: String,
    branch: Option<String>,
    clean: bool,
    changed_files: usize,
}

#[derive(Debug, Serialize)]
struct CommandResponse {
    ok: bool,
    message: String,
    repo: Option<RepoSummary>,
}

#[derive(Debug, Deserialize)]
struct RootQuery {
    root: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PathQuery {
    path: String,
}

#[derive(Debug, Deserialize)]
struct TreeQuery {
    path: String,
    branch: Option<String>,
}

#[derive(Debug, Serialize)]
struct BranchList {
    current: Option<String>,
    branches: Vec<String>,
}

#[derive(Debug, Serialize)]
struct WorkTree {
    files: Vec<TreeNode>,
    truncated: bool,
}

#[derive(Debug, Serialize)]
struct TreeNode {
    name: String,
    path: String,
    kind: &'static str,
    status: Option<String>,
    children: Vec<TreeNode>,
}

#[derive(Default)]
struct TreeBuilder {
    dirs: BTreeMap<String, TreeBuilder>,
    files: BTreeMap<String, String>,
}

#[derive(Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Provider {
    #[default]
    Github,
    Bitbucket,
}

#[derive(Debug, Deserialize)]
struct RemoteQuery {
    #[serde(default)]
    provider: Provider,
    workspace: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CloneRequest {
    #[serde(default)]
    provider: Provider,
    #[serde(default)]
    protocol: bitbucket::Protocol,
    url: String,
    destination: String,
}

#[derive(Debug, Deserialize)]
struct LocalActionRequest {
    path: String,
    action: LocalAction,
}

#[derive(Debug, Deserialize)]
struct HistoryActionRequest {
    path: String,
    hash: String,
    action: HistoryAction,
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum HistoryAction {
    CreateBranch,
    Rebase,
    CherryPick,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum LocalAction {
    Fetch,
    Pull,
    Push,
}

#[derive(Debug, Serialize, Deserialize)]
struct RemoteRepo {
    #[serde(rename = "nameWithOwner")]
    name_with_owner: String,
    description: Option<String>,
    #[serde(rename = "isPrivate")]
    is_private: bool,
    url: String,
    #[serde(rename = "sshUrl")]
    ssh_url: Option<String>,
    #[serde(rename = "updatedAt")]
    updated_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RemoteCreateRequest {
    #[serde(default)]
    provider: Provider,
    #[serde(default)]
    protocol: bitbucket::Protocol,
    project: Option<String>,
    name: String,
    visibility: Visibility,
    description: Option<String>,
    source: Option<String>,
    push: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Visibility {
    Public,
    Private,
    Internal,
}

#[derive(Debug)]
struct CommandOutput {
    success: bool,
    stdout: String,
    stderr: String,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let roots = configured_roots();
    let state = AppState {
        roots: Arc::new(Mutex::new(roots)),
        bitbucket: bitbucket::Client::new()?,
    };
    let bind = env::var("GIT_MANAGER_BIND").unwrap_or_else(|_| "127.0.0.1:8787".to_string());
    let web_dist = env::var("GIT_MANAGER_WEB_DIST").ok();

    // Tauri holds our stdin pipe; EOF means the desktop app is gone (quit, crash, or force-quit).
    if env::var_os("GIT_MANAGER_EXIT_ON_STDIN_EOF").is_some() {
        std::thread::spawn(|| {
            let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
            // On a force-quit the desktop exit hook cannot run. Signal only a group
            // led by this helper, never the parent terminal's process group.
            #[cfg(unix)]
            unsafe {
                let pid = libc::getpid();
                if libc::getpgrp() == pid {
                    libc::killpg(pid, libc::SIGTERM);
                }
            }
            std::process::exit(0);
        });
    }

    let api = Router::new()
        .route("/api/config", get(config))
        .route("/api/health", get(health))
        .route("/api/auth", get(auth_status))
        .route("/api/auth/login", post(auth_login))
        .route("/api/auth/open", post(auth_open))
        .route("/api/auth/logout", post(auth_logout))
        .route("/api/auth/bitbucket", get(bitbucket::status).post(bitbucket::login))
        .route("/api/auth/bitbucket/logout", post(bitbucket::logout))
        .route("/api/local-repos", get(local_repos))
        .route("/api/local-repos/branches", get(list_branches))
        .route("/api/local-repos/branch", post(local_workflows::switch_branch))
        .route("/api/local-repos/branch-action", post(local_workflows::branch_action))
        .route("/api/local-repos/stashes", get(local_workflows::list_stashes).post(local_workflows::stash_action))
        .route("/api/local-repos/history-action", post(history_action))
        .route("/api/local-repos/tree", get(work_tree))
        .route("/api/local-repos/history", get(history))
        .route("/api/local-repos/commit", get(commit_files).post(create_commit))
        .route("/api/local-repos/changes", get(local_changes))
        .route("/api/local-repos/ignore", post(file_actions::ignore))
        .route("/api/local-repos/resolve", post(file_actions::resolve))
        .route("/api/local-repos/continue", post(continue_operation))
        .route("/api/local-repos/pull-requests", get(pull_requests::list))
        .route("/api/local-repos/stage", post(stage_files))
        .route("/api/local-repos/unstage", post(unstage_files))
        .route("/api/local-repos/diff", get(file_diff))
        .route("/api/local-repos/blob", get(file_blob))
        .route("/api/local-repos/clone", post(clone_repo))
        .route("/api/local-repos/action", post(local_action))
        .route("/api/remote-repos", get(remote_repos).post(create_remote_repo))
        .with_state(state)
        .layer(
            CorsLayer::new()
                .allow_origin(AllowOrigin::list([
                    HeaderValue::from_static("http://localhost:4200"),
                    HeaderValue::from_static("http://127.0.0.1:4200"),
                    HeaderValue::from_static("http://localhost:4317"),
                    HeaderValue::from_static("http://127.0.0.1:4317"),
                    HeaderValue::from_static("http://tauri.localhost"),
                    HeaderValue::from_static("tauri://localhost"),
                ]))
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([header::CONTENT_TYPE]),
        );

    let app = match web_dist {
        Some(path) if Path::new(&path).is_dir() => api.fallback_service(ServeDir::new(path)),
        _ => api,
    };

    let listener = tokio::net::TcpListener::bind(&bind)
        .await
        .map_err(|error| format!("could not listen on {bind}: {error}"))?;
    println!("git-repo-manager listening on http://{bind}");
    axum::serve(listener, app).await?;
    Ok(())
}

async fn config(State(state): State<AppState>) -> Json<ConfigResponse> {
    let roots = root_snapshot(&state.roots);
    Json(ConfigResponse {
        roots: roots.iter().map(|root| api_path(root)).collect(),
        platform: env::consts::OS,
    })
}

/// Bumped whenever an endpoint the UI depends on is added or changes shape. The UI compares it with
/// the version it was built for, so a stale helper left running on the port is reported instead of
/// failing request by request.
const API_VERSION: u32 = 7;

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true, "service": "git-repo-manager", "api": API_VERSION }))
}

async fn auth_status() -> Result<Json<AuthResponse>, ApiError> {
    let output = match run_command("gh", &["auth", "status", "--hostname", "github.com"], None).await {
        Ok(output) => output,
        Err(_) => {
            return Ok(Json(AuthResponse {
                authenticated: false,
                account: None,
                message: "GitHub CLI (`gh`) is not installed; local Git features remain available".to_string(),
                pending: false,
                login_error: None,
            }));
        }
    };
    let text = format!("{}\n{}", output.stdout, output.stderr);
    let account = text.lines().find_map(parse_account);
    let (pending, login_error) = login_snapshot();
    let message = if output.success {
        "GitHub CLI is authenticated for github.com".to_string()
    } else if pending {
        "Enter the code on GitHub. This updates when that finishes.".to_string()
    } else if let Some(error) = login_error.clone() {
        error
    } else {
        "Sign in from Settings.".to_string()
    };
    Ok(Json(AuthResponse {
        authenticated: output.success,
        account,
        message,
        pending,
        login_error,
    }))
}

#[derive(Debug, Serialize)]
struct LoginStart {
    started: bool,
    code: Option<String>,
    url: Option<String>,
    message: String,
}

#[derive(Debug, Deserialize)]
struct LogoutRequest {
    user: Option<String>,
}

struct LoginSession {
    code: Option<String>,
    url: Option<String>,
    running: bool,
    error: Option<String>,
}

static LOGIN: Mutex<LoginSession> = Mutex::new(LoginSession {
    code: None,
    url: None,
    running: false,
    error: None,
});

fn login_snapshot() -> (bool, Option<String>) {
    let session = LOGIN.lock().unwrap_or_else(|error| error.into_inner());
    (session.running, session.error.clone())
}

fn allowed_login_url(url: &str) -> bool {
    url.starts_with("https://github.com/login/")
}

fn open_browser(url: &str) -> Result<(), String> {
    if !allowed_login_url(url) {
        return Err("That address is not a GitHub sign-in page.".to_string());
    }
    let status = std::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|error| format!("Could not open the browser: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("The browser did not open.".to_string())
    }
}

async fn auth_open() -> Result<Json<serde_json::Value>, ApiError> {
    let url = {
        let session = LOGIN.lock().unwrap_or_else(|error| error.into_inner());
        session.url.clone()
    };
    let Some(url) = url else {
        return Err(ApiError::bad_request("Start sign-in first, then open GitHub."));
    };
    open_browser(&url).map_err(ApiError::internal)?;
    Ok(Json(serde_json::json!({ "ok": true, "url": url })))
}

async fn auth_login() -> Result<Json<LoginStart>, ApiError> {
    if let Ok(status) = auth_status().await {
        if status.0.authenticated {
            return Ok(Json(LoginStart {
                started: false,
                code: None,
                url: None,
                message: "Already signed in.".to_string(),
            }));
        }
    }
    {
        let session = LOGIN.lock().unwrap_or_else(|error| error.into_inner());
        if session.running {
            return Ok(Json(LoginStart {
                started: true,
                code: session.code.clone(),
                url: session.url.clone(),
                message: "Sign-in is already open. Enter the code on GitHub.".to_string(),
            }));
        }
    }

    let mut child = tokio::process::Command::new("gh")
        .args(["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| ApiError::internal(format!("Could not start gh auth login: {error}")))?;

    let mut stdin = child.stdin.take();
    let buffer = Arc::new(tokio::sync::Mutex::new(String::new()));
    if let Some(stdout) = child.stdout.take() {
        let sink = buffer.clone();
        tokio::spawn(async move { collect_lines(stdout, sink).await });
    }
    if let Some(stderr) = child.stderr.take() {
        let sink = buffer.clone();
        tokio::spawn(async move { collect_lines(stderr, sink).await });
    }

    {
        let mut session = LOGIN.lock().unwrap_or_else(|error| error.into_inner());
        *session = LoginSession { code: None, url: None, running: true, error: None };
    }
    let mut code = None;
    let mut url = None;
    let mut finished = None;
    for _ in 0..40 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        let text = buffer.lock().await.clone();
        code = one_time_code(&text);
        url = device_url(&text).or_else(|| code.as_ref().map(|_| "https://github.com/login/device".to_string()));
        if let Some(status) = child.try_wait().ok().flatten() {
            finished = Some(status);
            break;
        }
        if code.is_some() {
            break;
        }
    }
    {
        let mut session = LOGIN.lock().unwrap_or_else(|error| error.into_inner());
        session.code = code.clone();
        session.url = url.clone();
    }
    if let Some(url) = url.clone() {
        let _ = open_browser(&url);
    }
    let buffer_for_wait = buffer.clone();
    tokio::spawn(async move {
        let status = if let Some(status) = finished {
            Ok(status)
        } else {
            if let Some(stdin) = stdin.as_mut() {
                use tokio::io::AsyncWriteExt;
                let _ = stdin.write_all(b"\n").await;
            }
            child.wait().await
        };
        let transcript = buffer_for_wait.lock().await.clone();
        let mut session = LOGIN.lock().unwrap_or_else(|error| error.into_inner());
        session.running = false;
        session.error = match status {
            Ok(status) if status.success() => None,
            _ => Some(login_failure_message(&transcript)),
        };
        drop(stdin);
    });

    let transcript = buffer.lock().await.clone();
    let message = if code.is_some() {
        "Enter this code on GitHub. The browser should open on its own.".to_string()
    } else if transcript.trim().is_empty() {
        "GitHub sign-in did not start. Check that gh is installed.".to_string()
    } else {
        login_failure_message(&transcript)
    };
    Ok(Json(LoginStart { started: code.is_some(), code, url, message }))
}

fn login_failure_message(text: &str) -> String {
    text.lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("GitHub sign-in stopped before it finished.")
        .trim()
        .to_string()
}

async fn collect_lines(reader: impl tokio::io::AsyncRead + Unpin, sink: Arc<tokio::sync::Mutex<String>>) {
    use tokio::io::AsyncBufReadExt;
    let mut lines = tokio::io::BufReader::new(reader).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let mut text = sink.lock().await;
        text.push_str(&line);
        text.push('\n');
    }
}

fn one_time_code(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let marker = "one-time code:";
    let index = lower.find(marker)?;
    let rest = text[index + marker.len()..].trim();
    let code = rest.split_whitespace().next()?.trim_matches(|char: char| !char.is_ascii_alphanumeric() && char != '-');
    code.contains('-').then(|| code.to_string())
}

fn device_url(text: &str) -> Option<String> {
    text.split_whitespace().find_map(|word| {
        let word = word.trim_matches(|char: char| matches!(char, ')' | '.' | ',' | '"' | '\''));
        word.starts_with("https://github.com/login/device").then(|| word.to_string())
    })
}

async fn auth_logout(Json(request): Json<LogoutRequest>) -> Result<Json<AuthResponse>, ApiError> {
    let mut args = vec!["auth".to_string(), "logout".to_string(), "--hostname".to_string(), "github.com".to_string()];
    if let Some(user) = request.user.filter(|value| !value.trim().is_empty()) {
        args.push("--user".to_string());
        args.push(user);
    }
    let output = run_command_owned("gh", &args, None).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("gh auth logout", &output)));
    }
    {
        let mut session = LOGIN.lock().unwrap_or_else(|error| error.into_inner());
        *session = LoginSession { code: None, url: None, running: false, error: None };
    }
    auth_status().await
}

async fn local_repos(
    State(state): State<AppState>,
    Query(query): Query<RootQuery>,
) -> Result<Json<Vec<RepoSummary>>, ApiError> {
    let root = open_chosen_folder(query.root.as_deref(), &state.roots)?;
    let mut repos = Vec::new();
    scan_repositories(&root, 4, &mut repos).await?;
    repos.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(Json(repos))
}

async fn clone_repo(
    State(state): State<AppState>,
    Json(request): Json<CloneRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    if request.url.trim().is_empty() || request.url.starts_with('-') {
        return Err(ApiError::bad_request("A repository URL or owner/name is required"));
    }
    let destination = validate_new_path(&request.destination, &root_snapshot(&state.roots))?;
    if destination.exists() {
        return Err(ApiError::bad_request("Clone destination already exists"));
    }

    // Git for Windows rejects the \\?\ prefix that canonicalize() adds.
    let destination_arg = api_path(&destination);
    let bitbucket_url = bitbucket::clone_url(&request)?;
    let (command, output) = if let Some(url) = &bitbucket_url {
        ("git clone", run_command("git", &["clone", "--", url, &destination_arg], None).await?)
    } else {
        ("gh repo clone", run_command("gh", &["repo", "clone", &request.url, &destination_arg], None).await?)
    };
    if !output.success {
        return Err(ApiError::upstream(command_error(command, &output)));
    }
    let repo = repo_summary(&destination).await?;
    Ok(Json(CommandResponse {
        ok: true,
        message: format!("Cloned {}", bitbucket_url.as_deref().unwrap_or(&request.url)),
        repo: Some(repo),
    }))
}

async fn list_branches(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> Result<Json<BranchList>, ApiError> {
    let path = validate_existing_path(&query.path, &root_snapshot(&state.roots))?;
    let current = current_branch(&path).await?;
    let listed = run_git(&path, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]).await?;
    if !listed.success {
        return Err(ApiError::upstream(command_error("git for-each-ref", &listed)));
    }
    let mut branches: Vec<String> = listed.stdout.lines().map(str::trim).filter(|name| !name.is_empty()).map(ToString::to_string).collect();
    branches.sort();
    Ok(Json(BranchList { current, branches }))
}

async fn history_action(
    State(state): State<AppState>,
    Json(request): Json<HistoryActionRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let path = validate_existing_path(&request.path, &root_snapshot(&state.roots))?;
    let hash = request.hash.trim().to_string();
    if !valid_commit(&hash) {
        return Err(ApiError::bad_request("That commit is not in this repo"));
    }

    let (command, args, message) = match request.action {
        HistoryAction::CreateBranch => {
            let name = request.name.as_deref().map(str::trim).unwrap_or("");
            if !valid_branch_name(name) {
                return Err(ApiError::bad_request("Choose a valid branch name"));
            }
            (
                "git switch",
                vec![
                    "switch".to_string(), "--no-overwrite-ignore".to_string(),
                    "--no-recurse-submodules".to_string(), "-c".to_string(), name.to_string(),
                    hash.clone(),
                ],
                format!("Created and switched to {name}."),
            )
        }
        HistoryAction::Rebase => (
            "git rebase",
            vec!["rebase".to_string(), hash.clone()],
            format!("Rebased onto {}.", hash.chars().take(7).collect::<String>()),
        ),
        HistoryAction::CherryPick => (
            "git cherry-pick",
            vec!["cherry-pick".to_string(), "--no-edit".to_string(), hash.clone()],
            format!("Cherry-picked {}.", hash.chars().take(7).collect::<String>()),
        ),
    };
    let _guard = local_workflows::lock_repo(&path).await?;
    let output = run_command_owned("git", &args, Some(&path)).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error(command, &output)));
    }
    Ok(Json(CommandResponse {
        ok: true,
        message,
        repo: Some(repo_summary(&path).await?),
    }))
}

async fn work_tree(
    State(state): State<AppState>,
    Query(query): Query<TreeQuery>,
) -> Result<Json<WorkTree>, ApiError> {
    let path = validate_existing_path(&query.path, &root_snapshot(&state.roots))?;
    let branch = match query.branch.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        Some(name) => {
            if !valid_branch_name(name) {
                return Err(ApiError::bad_request("Choose a branch name from this repo"));
            }
            name.to_string()
        }
        None => current_branch(&path).await?.unwrap_or_else(|| "HEAD".to_string()),
    };
    let output = run_git(&path, &["-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", &branch]).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("git ls-tree", &output)));
    }

    let mut builder = TreeBuilder::default();
    let mut count = 0usize;
    let mut truncated = false;
    for line in output.stdout.lines() {
        let file_path = line.trim();
        if file_path.is_empty() {
            continue;
        }
        if count == 2500 {
            truncated = true;
            break;
        }
        builder.insert(&file_path.split('/').collect::<Vec<_>>());
        count += 1;
    }

    Ok(Json(WorkTree {
        files: builder.into_nodes(""),
        truncated,
    }))
}

async fn current_branch(path: &Path) -> Result<Option<String>, ApiError> {
    let output = run_git(path, &["branch", "--show-current"]).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("git branch", &output)));
    }
    let name = output.stdout.trim();
    Ok((!name.is_empty()).then(|| name.to_string()))
}

#[derive(Debug, Serialize)]
struct HistoryCommit {
    hash: String,
    short: String,
    parents: Vec<String>,
    subject: String,
    author: String,
    when: String,
    refs: Vec<String>,
}

#[derive(Debug, Serialize)]
struct HistoryResponse {
    commits: Vec<HistoryCommit>,
}

#[derive(Debug, Deserialize)]
struct CommitQuery {
    path: String,
    hash: String,
}

#[derive(Debug, Serialize)]
struct CommitFile {
    status: String,
    path: String,
}

#[derive(Debug, Serialize)]
struct CommitDetail {
    hash: String,
    files: Vec<CommitFile>,
}

async fn history(
    State(state): State<AppState>,
    Query(query): Query<TreeQuery>,
) -> Result<Json<HistoryResponse>, ApiError> {
    let path = validate_existing_path(&query.path, &root_snapshot(&state.roots))?;
    let branch = resolve_branch(&path, query.branch.as_deref()).await?;
    let output = run_git(
        &path,
        &[
            "log",
            "-n",
            "120",
            "--date-order",
            "--pretty=format:%H%x1f%P%x1f%D%x1f%s%x1f%an%x1f%ar%x1e",
            &branch,
        ],
    )
    .await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("git log", &output)));
    }
    let mut commits = Vec::new();
    for record in output.stdout.split('\u{1e}') {
        let record = record.trim();
        if record.is_empty() {
            continue;
        }
        let mut fields = record.split('\u{1f}');
        let Some(hash) = fields.next().map(str::trim).filter(|value| !value.is_empty()) else { continue };
        let parents = fields.next().unwrap_or("").split_whitespace().map(ToString::to_string).collect();
        let refs = parse_refs(fields.next().unwrap_or(""));
        let subject = fields.next().unwrap_or("").trim().to_string();
        let author = fields.next().unwrap_or("").trim().to_string();
        let when = fields.next().unwrap_or("").trim().to_string();
        commits.push(HistoryCommit {
            short: hash.chars().take(7).collect(),
            hash: hash.to_string(),
            parents,
            subject,
            author,
            when,
            refs,
        });
    }
    Ok(Json(HistoryResponse { commits }))
}

async fn commit_files(
    State(state): State<AppState>,
    Query(query): Query<CommitQuery>,
) -> Result<Json<CommitDetail>, ApiError> {
    let path = validate_existing_path(&query.path, &root_snapshot(&state.roots))?;
    let hash = query.hash.trim();
    if !valid_commit(hash) {
        return Err(ApiError::bad_request("That commit is not in this repo"));
    }
    let output = run_git(
        &path,
        &["diff-tree", "--no-commit-id", "--name-status", "-r", "-m", "--first-parent", "--root", hash],
    )
    .await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("git diff-tree", &output)));
    }
    let files = output
        .stdout
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\t');
            let code = parts.next()?.trim();
            if code.is_empty() {
                return None;
            }
            let paths: Vec<&str> = parts.collect();
            let file = paths.last()?.trim();
            if file.is_empty() {
                return None;
            }
            Some(CommitFile {
                status: commit_status(code),
                path: file.to_string(),
            })
        })
        .collect();
    Ok(Json(CommitDetail { hash: hash.to_string(), files }))
}

const MAX_CHANGED_FILES: usize = 5000;
const MAX_DIFF_LINES: usize = 3000;

#[derive(Debug, Serialize)]
struct ChangedFile {
    path: String,
    old_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    conflict: Option<String>,
    staged: Option<&'static str>,
    unstaged: Option<&'static str>,
}

#[derive(Debug, Serialize)]
struct ChangesResponse {
    files: Vec<ChangedFile>,
    operation: Option<&'static str>,
    branch: Option<String>,
    upstream: Option<String>,
    ahead: u64,
    behind: u64,
    has_commits: bool,
    truncated: bool,
}

#[derive(Debug, Deserialize)]
struct FilesRequest {
    path: String,
    files: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct CommitRequest {
    path: String,
    message: String,
    #[serde(default)]
    push: bool,
}

#[derive(Debug, Deserialize)]
struct DiffQuery {
    path: String,
    file: String,
    mode: String,
    hash: Option<String>,
    old_path: Option<String>,
}

#[derive(Debug, Serialize)]
struct DiffLine {
    kind: &'static str,
    text: String,
    old: Option<u64>,
    new: Option<u64>,
}

#[derive(Debug, Serialize)]
struct DiffResponse {
    file: String,
    binary: bool,
    truncated: bool,
    lines: Vec<DiffLine>,
}

async fn local_changes(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> Result<Json<ChangesResponse>, ApiError> {
    let path = validate_existing_path(&query.path, &root_snapshot(&state.roots))?;
    let output = run_git(&path, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("git status", &output)));
    }
    let mut changes = parse_status_v2(&output.stdout);
    changes.operation = pending_operation(&path).await?;
    Ok(Json(changes))
}

async fn pending_operation(path: &Path) -> Result<Option<&'static str>, ApiError> {
    // Linked worktrees have their own operation state, not a .git directory.
    let dir = run_git(path, &["rev-parse", "--absolute-git-dir"]).await?;
    if !dir.success {
        return Err(ApiError::upstream(command_error("git rev-parse", &dir)));
    }
    let git = Path::new(dir.stdout.trim_end_matches(['\r', '\n']));
    Ok(if git.join("rebase-merge").is_dir() || git.join("rebase-apply/rebasing").exists() {
        Some("rebase")
    } else if git.join("CHERRY_PICK_HEAD").is_file() {
        Some("cherry-pick")
    } else if git.join("MERGE_HEAD").is_file() {
        Some("merge")
    } else {
        None
    })
}

#[derive(Deserialize)]
struct ContinueRequest {
    path: String,
    operation: String,
}

async fn continue_operation(
    State(state): State<AppState>,
    Json(request): Json<ContinueRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let path = validate_existing_path(&request.path, &root_snapshot(&state.roots))?;
    let _guard = local_workflows::lock_repo(&path).await?;
    let operation = pending_operation(&path).await?
        .filter(|&operation| operation == request.operation)
        .ok_or_else(|| ApiError::bad_request("The Git operation has changed. Refresh and try again."))?;
    // Keep Git's prepared message. Never start an interactive editor in the helper.
    let output = run_git(&path, &["-c", "core.editor=true", operation, "--continue"]).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error(operation, &output)));
    }
    Ok(Json(CommandResponse {
        ok: true,
        message: format!("Continued {operation}."),
        repo: Some(repo_summary(&path).await?),
    }))
}

fn parse_status_v2(raw: &str) -> ChangesResponse {
    let mut changes = ChangesResponse {
        files: Vec::new(),
        operation: None,
        branch: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        has_commits: true,
        truncated: false,
    };
    let mut records = raw.split('\0');
    while let Some(record) = records.next() {
        if let Some(header) = record.strip_prefix("# ") {
            let (key, value) = header.split_once(' ').unwrap_or((header, ""));
            match key {
                "branch.oid" => changes.has_commits = value != "(initial)",
                "branch.head" => changes.branch = (value != "(detached)" && !value.is_empty()).then(|| value.to_string()),
                "branch.upstream" => changes.upstream = (!value.is_empty()).then(|| value.to_string()),
                "branch.ab" => {
                    for part in value.split_whitespace() {
                        if let Some(count) = part.strip_prefix('+') {
                            changes.ahead = count.parse().unwrap_or(0);
                        } else if let Some(count) = part.strip_prefix('-') {
                            changes.behind = count.parse().unwrap_or(0);
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        let entry = match record.as_bytes().first() {
            Some(b'1') => record.splitn(9, ' ').collect::<Vec<_>>(),
            Some(b'2') => record.splitn(10, ' ').collect(),
            Some(b'u') => record.splitn(11, ' ').collect(),
            Some(b'?') => {
                if let Some(file) = record.strip_prefix("? ") {
                    changes.files.push(ChangedFile { path: file.to_string(), old_path: None, conflict: None, staged: None, unstaged: Some("untracked") });
                }
                continue;
            }
            _ => continue,
        };
        let (Some(code), Some(file)) = (entry.get(1), entry.last()) else { continue };
        let mut codes = code.chars();
        let (x, y) = (codes.next().unwrap_or('.'), codes.next().unwrap_or('.'));
        let file = file.to_string();
        let changed = match entry[0] {
            "u" => ChangedFile { path: file, old_path: None, conflict: Some((*code).to_string()), staged: None, unstaged: Some("conflict") },
            "2" => ChangedFile {
                path: file,
                conflict: None,
                old_path: records.next().filter(|old| !old.is_empty()).map(ToString::to_string),
                staged: status_letter(x),
                unstaged: status_letter(y),
            },
            _ => ChangedFile { path: file, old_path: None, conflict: None, staged: status_letter(x), unstaged: status_letter(y) },
        };
        changes.files.push(changed);
    }
    // A truncated list must never hide unresolved paths behind ordinary changes.
    changes.files.sort_by(|a, b| b.conflict.is_some().cmp(&a.conflict.is_some()).then_with(|| a.path.cmp(&b.path)));
    if changes.files.len() > MAX_CHANGED_FILES {
        changes.files.truncate(MAX_CHANGED_FILES);
        changes.truncated = true;
    }
    changes
}

fn status_letter(letter: char) -> Option<&'static str> {
    match letter {
        '.' | ' ' => None,
        'M' => Some("modified"),
        'A' => Some("added"),
        'D' => Some("deleted"),
        'R' | 'C' => Some("renamed"),
        'T' => Some("typechange"),
        'U' => Some("conflict"),
        '?' => Some("untracked"),
        _ => Some("modified"),
    }
}

fn valid_repo_file(file: &str) -> bool {
    !file.is_empty()
        && !file.starts_with('/')
        && !file.starts_with('-')
        && !file.contains('\0')
        && !file.split(['/', '\\']).any(|segment| segment == "..")
}

fn checked_files(files: &[String]) -> Result<(), ApiError> {
    if files.is_empty() {
        return Err(ApiError::bad_request("Choose at least one file"));
    }
    match files.iter().find(|file| !valid_repo_file(file)) {
        Some(file) => Err(ApiError::bad_request(format!("That file path is not inside this repo: {file}"))),
        None => Ok(()),
    }
}

fn pathspec_args(prefix: &[&str], files: &[&str]) -> Vec<String> {
    let mut args = Vec::with_capacity(prefix.len() + files.len() + 2);
    args.push("--literal-pathspecs".to_string());
    args.extend(prefix.iter().map(|arg| (*arg).to_string()));
    args.push("--".to_string());
    args.extend(files.iter().map(|file| (*file).to_string()));
    args
}

fn file_count(count: usize) -> String {
    if count == 1 { "1 file".to_string() } else { format!("{count} files") }
}

async fn has_head(path: &Path) -> Result<bool, ApiError> {
    Ok(run_git(path, &["rev-parse", "--verify", "--quiet", "HEAD"]).await?.success)
}

async fn check_staging_paths(path: &Path, files: &[&str]) -> Result<(), ApiError> {
    let args = pathspec_args(&["ls-files", "--unmerged", "-z"], files);
    let result = run_command_owned("git", &args, Some(path)).await?;
    if !result.success {
        return Err(ApiError::upstream(command_error("git ls-files", &result)));
    }
    if !result.stdout.is_empty() {
        return Err(ApiError::bad_request("Resolve conflicted files individually before staging."));
    }
    Ok(())
}

async fn stage_files(
    State(state): State<AppState>,
    Json(request): Json<FilesRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let path = validate_existing_path(&request.path, &root_snapshot(&state.roots))?;
    checked_files(&request.files)?;
    let files: Vec<&str> = request.files.iter().map(String::as_str).collect();
    check_staging_paths(&path, &files).await?;
    let output = run_command_owned("git", &pathspec_args(&["add", "-A"], &files), Some(&path)).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("git add", &output)));
    }
    Ok(Json(CommandResponse {
        ok: true,
        message: format!("Staged {}.", file_count(files.len())),
        repo: Some(repo_summary(&path).await?),
    }))
}

async fn unstage_files(
    State(state): State<AppState>,
    Json(request): Json<FilesRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let path = validate_existing_path(&request.path, &root_snapshot(&state.roots))?;
    checked_files(&request.files)?;
    let files: Vec<&str> = request.files.iter().map(String::as_str).collect();
    check_staging_paths(&path, &files).await?;
    let (command, args) = if has_head(&path).await? {
        ("git restore", pathspec_args(&["restore", "--staged"], &files))
    } else {
        ("git rm", pathspec_args(&["rm", "--cached", "-r", "-q"], &files))
    };
    let output = run_command_owned("git", &args, Some(&path)).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error(command, &output)));
    }
    Ok(Json(CommandResponse {
        ok: true,
        message: format!("Unstaged {}.", file_count(files.len())),
        repo: Some(repo_summary(&path).await?),
    }))
}

async fn create_commit(
    State(state): State<AppState>,
    Json(request): Json<CommitRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let path = validate_existing_path(&request.path, &root_snapshot(&state.roots))?;
    let message = request.message.trim();
    if message.is_empty() {
        return Err(ApiError::bad_request("Write a commit message first."));
    }
    let staged = run_git(&path, &["diff", "--cached", "--quiet"]).await?;
    if staged.success {
        return Err(ApiError::bad_request("Nothing is staged. Stage files first."));
    }
    if !staged.stderr.trim().is_empty() {
        return Err(ApiError::upstream(command_error("git diff", &staged)));
    }
    let committed = run_git(&path, &["commit", "-m", message]).await?;
    if !committed.success {
        return Err(ApiError::upstream(command_error("git commit", &committed)));
    }
    let head = run_git(&path, &["rev-parse", "--short", "HEAD"]).await?;
    if !head.success {
        return Err(ApiError::upstream(command_error("git rev-parse", &head)));
    }
    let short = head.stdout.trim().to_string();
    if !request.push {
        return Ok(Json(CommandResponse { ok: true, message: format!("Committed {short}."), repo: Some(repo_summary(&path).await?) }));
    }
    let pushed = push_current_branch(&path).await.map_err(|error| ApiError {
        status: error.status,
        message: format!("Committed {short}. {}", error.message),
    })?;
    if !pushed.success {
        let detail = if pushed.stderr.trim().is_empty() { pushed.stdout.trim() } else { pushed.stderr.trim() };
        return Err(ApiError::upstream(format!("Committed {short}, but sending failed: {}", detail.to_string().if_empty_then("git push failed"))));
    }
    Ok(Json(CommandResponse {
        ok: true,
        message: format!("Committed {short} and sent it."),
        repo: Some(repo_summary(&path).await?),
    }))
}

async fn file_diff(
    State(state): State<AppState>,
    Query(query): Query<DiffQuery>,
) -> Result<Json<DiffResponse>, ApiError> {
    let path = validate_existing_path(&query.path, &root_snapshot(&state.roots))?;
    let file = query.file.as_str();
    if !valid_repo_file(file) {
        return Err(ApiError::bad_request("That file path is not inside this repo"));
    }
    let old_path = query.old_path.as_deref().filter(|old| !old.is_empty() && *old != file);
    if old_path.is_some_and(|old| !valid_repo_file(old)) {
        return Err(ApiError::bad_request("That file path is not inside this repo"));
    }
    let output = match query.mode.as_str() {
        "unstaged" => {
            let tracked = run_command_owned("git", &pathspec_args(&["ls-files", "--error-unmatch"], &[file]), Some(&path)).await?;
            if !tracked.success && path.join(file).is_file() {
                let untracked = run_git(&path, &["diff", "--no-index", "--no-color", "--no-ext-diff", "--", "/dev/null", file]).await?;
                if !untracked.success && untracked.stdout.is_empty() {
                    return Err(ApiError::upstream(command_error("git diff", &untracked)));
                }
                untracked
            } else {
                run_command_owned("git", &pathspec_args(&["diff", "--no-color", "--no-ext-diff"], &[file]), Some(&path)).await?
            }
        }
        "staged" => {
            let files: Vec<&str> = std::iter::once(file).chain(old_path).collect();
            run_command_owned("git", &pathspec_args(&["diff", "--cached", "--no-color", "--no-ext-diff"], &files), Some(&path)).await?
        }
        "commit" => {
            let hash = query.hash.as_deref().map(str::trim).unwrap_or("");
            if !valid_commit(hash) {
                return Err(ApiError::bad_request("That commit is not in this repo"));
            }
            let files: Vec<&str> = std::iter::once(file).chain(old_path).collect();
            run_command_owned(
                "git",
                &pathspec_args(
                    &["diff-tree", "-p", "-M", "--no-commit-id", "--no-color", "--no-ext-diff", "--root", "-m", "--first-parent", hash],
                    &files,
                ),
                Some(&path),
            )
            .await?
        }
        _ => return Err(ApiError::bad_request("Diff mode must be unstaged, staged, or commit")),
    };
    if !output.success && output.stdout.is_empty() {
        return Err(ApiError::upstream(command_error("git diff", &output)));
    }
    Ok(Json(parse_unified_diff(file, &output.stdout)))
}

#[derive(Debug, Deserialize)]
struct BlobQuery {
    path: String,
    file: String,
    /// Working tree, index, ours/theirs, HEAD, a commit hash or its first parent.
    rev: String,
}

const MAX_PREVIEW_BYTES: u64 = 40 * 1024 * 1024;

/// Raw bytes of an image or PDF at one revision, for the file previewer.
async fn file_blob(
    State(state): State<AppState>,
    Query(query): Query<BlobQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let repo = validate_existing_path(&query.path, &root_snapshot(&state.roots))?;
    let file = query.file.as_str();
    if !valid_repo_file(file) {
        return Err(ApiError::bad_request("That file path is not inside this repo"));
    }
    let content_type = preview_content_type(file).ok_or_else(|| ApiError::bad_request("Gitroom previews images and PDFs only"))?;
    let too_large = || ApiError::bad_request("That file is too large to preview");

    let bytes = match query.rev.trim() {
        "worktree" => {
            let full = repo
                .join(file)
                .canonicalize()
                .map_err(|_| ApiError::not_found("That file is not on disk"))?;
            // Canonical paths resolve symlinks, so a link pointing outside the repo is rejected here.
            if !full.starts_with(&repo) || !full.is_file() {
                return Err(ApiError::bad_request("That file path is not inside this repo"));
            }
            let size = tokio::fs::metadata(&full).await.map_err(|error| ApiError::internal(format!("Could not read {file}: {error}")))?.len();
            if size > MAX_PREVIEW_BYTES {
                return Err(too_large());
            }
            tokio::fs::read(&full).await.map_err(|error| ApiError::internal(format!("Could not read {file}: {error}")))?
        }
        rev => {
            let object = match rev {
                "index" => format!(":{file}"),
                "ours" => format!(":2:{file}"),
                "theirs" => format!(":3:{file}"),
                "HEAD" => format!("HEAD:{file}"),
                commit => {
                    let hash = commit.strip_suffix('^').unwrap_or(commit);
                    if !valid_commit(hash) {
                        return Err(ApiError::bad_request("That version is not in this repo"));
                    }
                    format!("{commit}:{file}")
                }
            };
            let size = run_git(&repo, &["cat-file", "-s", &object]).await?;
            if !size.success {
                return Err(ApiError::not_found("That file is not in that version"));
            }
            if size.stdout.trim().parse::<u64>().unwrap_or(u64::MAX) > MAX_PREVIEW_BYTES {
                return Err(too_large());
            }
            let (success, bytes, stderr) = run_git_bytes(&repo, &["cat-file", "blob", &object]).await?;
            if !success {
                return Err(ApiError::upstream(format!("git cat-file failed: {}", stderr.trim())));
            }
            bytes
        }
    };

    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    // SVG can carry script; block it in case the URL is opened directly. A CSP on a PDF would break the built-in viewer.
    if content_type == "image/svg+xml" {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; img-src data:"),
        );
    }
    Ok((headers, bytes))
}

fn preview_content_type(file: &str) -> Option<&'static str> {
    let extension = Path::new(file).extension()?.to_str()?.to_ascii_lowercase();
    Some(match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "tif" | "tiff" => "image/tiff",
        "heic" => "image/heic",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        _ => return None,
    })
}

fn parse_unified_diff(file: &str, raw: &str) -> DiffResponse {
    let mut response = DiffResponse { file: file.to_string(), binary: false, truncated: false, lines: Vec::new() };
    let (mut old, mut new) = (0u64, 0u64);
    let (mut old_left, mut new_left) = (0u64, 0u64);
    for line in raw.lines() {
        if response.lines.len() >= MAX_DIFF_LINES {
            response.truncated = true;
            break;
        }
        if old_left > 0 || new_left > 0 {
            let entry = match line.as_bytes().first() {
                Some(b'+') => {
                    new_left = new_left.saturating_sub(1);
                    new += 1;
                    DiffLine { kind: "add", text: line[1..].to_string(), old: None, new: Some(new - 1) }
                }
                Some(b'-') => {
                    old_left = old_left.saturating_sub(1);
                    old += 1;
                    DiffLine { kind: "del", text: line[1..].to_string(), old: Some(old - 1), new: None }
                }
                // A blank line is a context line whose leading space was stripped.
                Some(b' ') | None => {
                    old_left = old_left.saturating_sub(1);
                    new_left = new_left.saturating_sub(1);
                    old += 1;
                    new += 1;
                    DiffLine { kind: "ctx", text: line.get(1..).unwrap_or("").to_string(), old: Some(old - 1), new: Some(new - 1) }
                }
                Some(b'\\') => DiffLine { kind: "meta", text: line.to_string(), old: None, new: None },
                _ => {
                    old_left = 0;
                    new_left = 0;
                    DiffLine { kind: "meta", text: line.to_string(), old: None, new: None }
                }
            };
            response.lines.push(entry);
            continue;
        }
        if let Some((old_start, old_count, new_start, new_count)) = parse_hunk_header(line) {
            (old, new, old_left, new_left) = (old_start, new_start, old_count, new_count);
            response.lines.push(DiffLine { kind: "hunk", text: line.to_string(), old: None, new: None });
            continue;
        }
        if line.starts_with("Binary files ") && line.ends_with(" differ") {
            response.binary = true;
            response.lines.clear();
            response.truncated = false;
            return response;
        }
        response.lines.push(DiffLine { kind: "meta", text: line.to_string(), old: None, new: None });
    }
    response
}

fn parse_hunk_header(line: &str) -> Option<(u64, u64, u64, u64)> {
    let rest = line.strip_prefix("@@ -")?;
    let (ranges, _) = rest.split_once(" @@")?;
    let (old_range, new_range) = ranges.split_once(" +")?;
    let range = |value: &str| -> Option<(u64, u64)> {
        match value.split_once(',') {
            Some((start, count)) => Some((start.parse().ok()?, count.parse().ok()?)),
            None => Some((value.parse().ok()?, 1)),
        }
    };
    let (old_start, old_count) = range(old_range)?;
    let (new_start, new_count) = range(new_range)?;
    Some((old_start, old_count, new_start, new_count))
}

async fn resolve_branch(path: &Path, requested: Option<&str>) -> Result<String, ApiError> {
    match requested.map(str::trim).filter(|value| !value.is_empty()) {
        Some(name) => {
            if !valid_branch_name(name) {
                return Err(ApiError::bad_request("Choose a branch name from this repo"));
            }
            Ok(name.to_string())
        }
        None => Ok(current_branch(path).await?.unwrap_or_else(|| "HEAD".to_string())),
    }
}

fn parse_refs(raw: &str) -> Vec<String> {
    raw.split(',')
        .filter_map(|part| {
            let part = part.trim();
            if part.is_empty() || part == "HEAD" {
                return None;
            }
            let name = part.strip_prefix("HEAD -> ").unwrap_or(part);
            let name = name.strip_prefix("tag: ").unwrap_or(name);
            Some(name.to_string())
        })
        .collect()
}

fn commit_status(code: &str) -> String {
    match code.chars().next().unwrap_or('M') {
        'A' => "added",
        'D' => "deleted",
        'R' | 'C' => "renamed",
        'U' => "conflict",
        _ => "modified",
    }
    .to_string()
}

fn valid_commit(hash: &str) -> bool {
    (7..=40).contains(&hash.len()) && hash.chars().all(|char| char.is_ascii_hexdigit())
}

fn valid_branch_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.ends_with('/')
        && !name.ends_with('.')
        && !name.contains("..")
        && !name.contains('@')
        && name.chars().all(|char| char.is_ascii_alphanumeric() || matches!(char, '/' | '_' | '.' | '-'))
}

async fn push_current_branch(path: &Path) -> Result<CommandOutput, ApiError> {
    let tracking = run_git(path, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).await?;
    if tracking.success {
        return run_git(path, &["push"]).await;
    }

    let remotes = run_git(path, &["remote"]).await?;
    if !remotes.success {
        return Err(ApiError::upstream(command_error("git remote", &remotes)));
    }
    let names: Vec<&str> = remotes.stdout.lines().map(str::trim).filter(|name| !name.is_empty()).collect();
    let remote = if names.contains(&"origin") {
        "origin"
    } else if let [only] = names.as_slice() {
        *only
    } else if names.is_empty() {
        return Err(ApiError::bad_request("This branch has no upstream and this repo has no remote to send it to."));
    } else {
        return Err(ApiError::bad_request(
            "This branch has no upstream and there is no origin remote to send it to.",
        ));
    };
    run_git(path, &["push", "--set-upstream", remote, "HEAD"]).await
}

async fn local_action(
    State(state): State<AppState>,
    Json(request): Json<LocalActionRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let path = validate_existing_path(&request.path, &root_snapshot(&state.roots))?;
    let (action_name, output) = match request.action {
        LocalAction::Fetch => ("fetch", run_git(&path, &["fetch"]).await?),
        LocalAction::Pull => {
            let _guard = local_workflows::lock_repo(&path).await?;
            ("pull", run_git(&path, &["pull", "--ff-only"]).await?)
        }
        LocalAction::Push => ("push", push_current_branch(&path).await?),
    };
    if !output.success {
        return Err(ApiError::upstream(command_error(action_name, &output)));
    }
    let repo = repo_summary(&path).await?;
    Ok(Json(CommandResponse {
        ok: true,
        message: if output.stdout.trim().is_empty() {
            format!("{action_name} completed")
        } else {
            output.stdout.trim().to_string()
        },
        repo: Some(repo),
    }))
}

async fn remote_repos(
    State(state): State<AppState>,
    Query(query): Query<RemoteQuery>,
) -> Result<Json<Vec<RemoteRepo>>, ApiError> {
    if query.provider == Provider::Bitbucket {
        return state.bitbucket.repositories(query.workspace.as_deref().unwrap_or_default()).await.map(Json);
    }
    let args = vec![
        "repo".to_string(),
        "list".to_string(),
        "--limit".to_string(),
        "100".to_string(),
        "--json".to_string(),
        "nameWithOwner,description,isPrivate,url,sshUrl,updatedAt".to_string(),
    ];
    let output = run_command_owned("gh", &args, None).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("gh repo list", &output)));
    }
    serde_json::from_str(&output.stdout)
        .map(Json)
        .map_err(|error| ApiError::upstream(format!("Could not read gh repo list output: {error}")))
}

async fn create_remote_repo(
    State(state): State<AppState>,
    Json(request): Json<RemoteCreateRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    if request.provider == Provider::Bitbucket {
        return state.bitbucket.create(request, &state.roots).await.map(Json);
    }
    if request.name.trim().is_empty()
        || request.name.starts_with('-')
        || request.name.chars().any(char::is_whitespace)
    {
        return Err(ApiError::bad_request("Repository name must not be empty or contain whitespace"));
    }

    let mut args = vec!["repo".to_string(), "create".to_string(), request.name.clone()];
    args.push(match request.visibility {
        Visibility::Public => "--public".to_string(),
        Visibility::Private => "--private".to_string(),
        Visibility::Internal => "--internal".to_string(),
    });
    if let Some(description) = request.description.filter(|value| !value.trim().is_empty()) {
        args.extend(["--description".to_string(), description]);
    }
    if let Some(source) = request.source.filter(|value| !value.trim().is_empty()) {
        let path = validate_existing_path(&source, &root_snapshot(&state.roots))?;
        args.extend(["--source".to_string(), api_path(&path), "--remote".to_string(), "origin".to_string()]);
        if request.push.unwrap_or(true) {
            args.push("--push".to_string());
        }
    }

    let output = run_command_owned("gh", &args, None).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("gh repo create", &output)));
    }
    Ok(Json(CommandResponse {
        ok: true,
        message: output.stdout.trim().to_string().if_empty_then("Remote repository created"),
        repo: None,
    }))
}

async fn scan_repositories(
    directory: &Path,
    depth: usize,
    repositories: &mut Vec<RepoSummary>,
) -> Result<(), ApiError> {
    if !directory.is_dir() {
        return Ok(());
    }

    let mut pending = vec![(directory.to_path_buf(), depth)];
    let mut paths = Vec::new();
    while let Some((current, remaining_depth)) = pending.pop() {
        if current.join(".git").exists() {
            paths.push(current);
            continue;
        }
        if remaining_depth == 0 {
            continue;
        }

        let entries = match std::fs::read_dir(&current) {
            Ok(entries) => entries,
            Err(error) if is_denied(&error) => continue,
            Err(error) => return Err(ApiError::internal(format!("Could not read {}: {error}", current.display()))),
        };
        for entry in entries {
            let Ok(entry) = entry else { continue };
            let Ok(file_type) = entry.file_type() else { continue };
            if !file_type.is_dir() || file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if skip_dir(name) {
                continue;
            }
            pending.push((entry.path(), remaining_depth - 1));
        }
    }

    let mut tasks = JoinSet::new();
    for path in paths {
        tasks.spawn(async move {
            timeout(Duration::from_secs(10), repo_summary(&path)).await
        });
    }
    let mut first_error = None;
    while let Some(result) = tasks.join_next().await {
        match result {
            Ok(Ok(Ok(summary))) => repositories.push(summary),
            Ok(Ok(Err(error))) => { first_error.get_or_insert(error); }
            Ok(Err(_)) => { first_error.get_or_insert_with(|| ApiError::upstream("Git status timed out while scanning the selected folder.")); }
            Err(error) => return Err(ApiError::internal(format!("Repository scan interrupted: {error}"))),
        }
    }
    if repositories.is_empty() {
        if let Some(error) = first_error { return Err(error); }
    }
    Ok(())
}

async fn repo_summary(path: &Path) -> Result<RepoSummary, ApiError> {
    let output = run_git(path, &["status", "--porcelain=v1", "--branch"]).await?;
    if !output.success {
        return Err(ApiError::bad_request(format!("{} is not a readable Git repository", path.display())));
    }
    let mut lines = output.stdout.lines();
    let branch = lines.next().and_then(|line| line.strip_prefix("## ")).map(ToString::to_string);
    let changed_files = lines.filter(|line| !line.trim().is_empty()).count();
    Ok(RepoSummary {
        path: api_path(path),
        name: path.file_name().and_then(|name| name.to_str()).unwrap_or("repository").to_string(),
        branch,
        clean: changed_files == 0,
        changed_files,
    })
}

impl TreeBuilder {
    fn insert(&mut self, parts: &[&str]) {
        let Some((name, rest)) = parts.split_first() else { return };
        if rest.is_empty() {
            self.files.insert((*name).to_string(), String::new());
            return;
        }
        self.dirs.entry((*name).to_string()).or_default().insert(rest);
    }

    fn into_nodes(self, prefix: &str) -> Vec<TreeNode> {
        let mut nodes = Vec::new();
        for (name, child) in self.dirs {
            let path = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            nodes.push(TreeNode {
                name,
                path: path.clone(),
                kind: "dir",
                status: None,
                children: child.into_nodes(&path),
            });
        }
        for (name, _) in self.files {
            let path = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            nodes.push(TreeNode {
                name,
                path,
                kind: "file",
                status: None,
                children: Vec::new(),
            });
        }
        nodes
    }
}

fn root_snapshot(roots: &Mutex<Vec<PathBuf>>) -> Vec<PathBuf> {
    roots.lock().unwrap_or_else(|error| error.into_inner()).clone()
}

fn open_chosen_folder(requested: Option<&str>, roots: &Mutex<Vec<PathBuf>>) -> Result<PathBuf, ApiError> {
    let requested = requested.map(str::trim).filter(|value| !value.is_empty());
    if let Some(value) = requested {
        let path = existing_directory(value)?;
        let mut roots = roots.lock().unwrap_or_else(|error| error.into_inner());
        if !is_allowed(&path, &roots) {
            roots.push(path.clone());
        }
        return Ok(path);
    }
    let roots = roots.lock().unwrap_or_else(|error| error.into_inner());
    roots.first().cloned().ok_or_else(|| ApiError::bad_request("Type a folder path"))
}

fn existing_directory(value: &str) -> Result<PathBuf, ApiError> {
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err(ApiError::bad_request("Type the full folder path"));
    }
    let canonical = path.canonicalize().map_err(|_| ApiError::not_found(format!("That folder does not exist: {value}")))?;
    if !canonical.is_dir() {
        return Err(ApiError::bad_request("That path is not a folder"));
    }
    Ok(canonical)
}

fn validate_existing_path(value: &str, roots: &[PathBuf]) -> Result<PathBuf, ApiError> {
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err(ApiError::bad_request("Paths must be absolute"));
    }
    let canonical = path.canonicalize().map_err(|_| ApiError::not_found(format!("Path does not exist: {value}")))?;
    if !is_allowed(&canonical, roots) {
        return Err(ApiError::bad_request("Path is outside the configured Git roots"));
    }
    Ok(canonical)
}

fn validate_new_path(value: &str, roots: &[PathBuf]) -> Result<PathBuf, ApiError> {
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err(ApiError::bad_request("Paths must be absolute"));
    }
    let parent = path.parent().ok_or_else(|| ApiError::bad_request("Clone destination has no parent"))?;
    let parent = parent.canonicalize().map_err(|_| ApiError::not_found("Clone destination parent does not exist"))?;
    let candidate = parent.join(path.file_name().ok_or_else(|| ApiError::bad_request("Invalid clone destination"))?);
    if !is_allowed(&candidate, roots) {
        return Err(ApiError::bad_request("Path is outside the configured Git roots"));
    }
    Ok(candidate)
}

fn is_allowed(path: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| path.starts_with(root))
}

/// Paths passed to Git, gh, and the UI. Windows canonicalize() returns `\\?\C:\...`,
/// and Git then fails with "could not create work tree dir ... Invalid argument".
fn git_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            if rest.as_bytes().get(1) == Some(&b':') {
                return PathBuf::from(rest);
            }
        }
    }
    path.to_path_buf()
}

fn api_path(path: &Path) -> String {
    git_path(path).display().to_string()
}

fn is_denied(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::PermissionDenied
        || matches!(error.raw_os_error(), Some(1 | 13))
}

fn skip_dir(name: &str) -> bool {
    const NAMES: &[&str] = &[
        "Library", "node_modules", "target", "dist", ".git", "build", "coverage", "Pods", "vendor",
        "Applications", "Pictures", "Movies", "Music",
    ];
    NAMES.contains(&name) || name.starts_with('.')
}

fn configured_roots() -> Vec<PathBuf> {
    if let Ok(value) = env::var("GIT_MANAGER_ROOTS") {
        let roots: Vec<_> = env::split_paths(std::ffi::OsStr::new(&value)).filter(|path| path.is_absolute()).filter_map(|path| path.canonicalize().ok()).collect();
        if !roots.is_empty() {
            return roots;
        }
    }
    let Some(home) = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE")).map(PathBuf::from) else {
        return Vec::new();
    };
    let preferred = ["Developer", "Projects", "repos", "src", "code", "Documents"];
    let roots: Vec<_> = preferred.iter().map(|name| home.join(name)).filter(|path| path.is_dir()).filter_map(|path| path.canonicalize().ok()).collect();
    if roots.is_empty() { vec![home] } else { roots }
}

fn parse_account(line: &str) -> Option<String> {
    let marker = " account ";
    let start = line.find(marker)? + marker.len();
    let remainder = &line[start..];
    let account = remainder.split_whitespace().next()?.trim_matches(['(', ')', ',']);
    (!account.is_empty()).then(|| account.to_string())
}

fn command_error(command: &str, output: &CommandOutput) -> String {
    let detail = if output.stderr.trim().is_empty() { output.stdout.trim() } else { output.stderr.trim() };
    if detail.is_empty() { format!("{command} failed") } else { format!("{command} failed: {detail}") }
}

async fn run_git(path: &Path, args: &[&str]) -> Result<CommandOutput, ApiError> {
    run_command("git", args, Some(path)).await
}

async fn run_command(program: &str, args: &[&str], cwd: Option<&Path>) -> Result<CommandOutput, ApiError> {
    run_process(program, args, cwd, false).await
}

async fn run_command_owned(program: &str, args: &[String], cwd: Option<&Path>) -> Result<CommandOutput, ApiError> {
    run_process(program, args, cwd, false).await
}

async fn run_process(
    program: &str,
    args: &[impl AsRef<std::ffi::OsStr>],
    cwd: Option<&Path>,
    c_locale: bool,
) -> Result<CommandOutput, ApiError> {
    let mut command = Command::new(program);
    if c_locale {
        command.env("LC_ALL", "C").env_remove("LANGUAGE");
    }
    command.kill_on_drop(true);
    // The desktop helper's stdin is its lifetime pipe, not input for Git or gh.
    command.stdin(Stdio::null());
    command.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(cwd) = cwd {
        command.current_dir(git_path(cwd));
    }
    let output = command.output().await.map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            ApiError::internal(format!("Required command not found: {program}"))
        } else {
            ApiError::internal(format!("Could not run {program}: {error}"))
        }
    })?;
    Ok(CommandOutput {
        success: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

/// Like `run_command_owned`, but keeps stdout as raw bytes (file contents are not text).
async fn run_git_bytes(path: &Path, args: &[&str]) -> Result<(bool, Vec<u8>, String), ApiError> {
    let output = Command::new("git")
        .args(args)
        .current_dir(git_path(path))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|error| ApiError::internal(format!("Could not run git: {error}")))?;
    Ok((output.status.success(), output.stdout, String::from_utf8_lossy(&output.stderr).into_owned()))
}

trait EmptyFallback {
    fn if_empty_then(self, fallback: &str) -> String;
}

impl EmptyFallback for String {
    fn if_empty_then(self, fallback: &str) -> String {
        if self.trim().is_empty() { fallback.to_string() } else { self }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_git(path: &Path, args: &[&str]) -> String {
        let output = run_git(path, args).await.unwrap();
        assert!(output.success, "{}", output.stderr);
        output.stdout.trim().to_string()
    }

    #[tokio::test]
    async fn push_sets_upstream_for_branch_without_tracking() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let remote = root.join("remote.git");
        test_git(&root, &["init", "--bare", remote.to_str().unwrap()]).await;
        let source = root.join("source");
        test_git(&root, &["init", "-b", "release/v2.1", source.to_str().unwrap()]).await;
        test_git(&source, &["config", "user.name", "Gitroom Test"]).await;
        test_git(&source, &["config", "user.email", "gitroom@example.invalid"]).await;
        test_git(&source, &["remote", "add", "origin", remote.to_str().unwrap()]).await;
        test_git(&source, &["commit", "--allow-empty", "-m", "initial"]).await;

        let state = AppState {
            roots: Arc::new(Mutex::new(vec![root.to_path_buf()])),
            bitbucket: bitbucket::Client::new().unwrap(),
        };
        let response = local_action(
            State(state),
            Json(LocalActionRequest {
                path: source.display().to_string(),
                action: LocalAction::Push,
            }),
        )
        .await
        .unwrap();
        assert!(response.0.ok);
        assert_eq!(
            test_git(&source, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).await,
            "origin/release/v2.1"
        );
    }

    #[test]
    fn git_paths_drop_windows_verbatim_prefixes() {
        #[cfg(windows)]
        {
            assert_eq!(git_path(Path::new(r"\\?\C:\Users\me\Documents\CursorShake")), PathBuf::from(r"C:\Users\me\Documents\CursorShake"));
            assert_eq!(git_path(Path::new(r"\\?\UNC\server\share\repo")), PathBuf::from(r"\\server\share\repo"));
            assert_eq!(git_path(Path::new(r"C:\Users\me\Documents\CursorShake")), PathBuf::from(r"C:\Users\me\Documents\CursorShake"));
        }
        #[cfg(not(windows))]
        {
            assert_eq!(git_path(Path::new("/tmp/repo")), PathBuf::from("/tmp/repo"));
        }
    }
}
