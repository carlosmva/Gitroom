use super::{
    command_error, repo_summary, root_snapshot, run_git_bytes, run_process,
    validate_existing_path, ApiError, AppState, CommandOutput, CommandResponse, PathQuery,
};
use axum::{extract::{Query, State}, Json};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, Weak},
};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

#[derive(Deserialize)]
pub(super) struct SwitchBranchRequest {
    path: String,
    branch: String,
    #[serde(default)]
    stash: bool,
}

#[derive(Deserialize)]
pub(super) struct BranchActionRequest {
    path: String,
    action: BranchAction,
    branch: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum BranchAction {
    Create,
    Rename,
    Merge,
    Delete,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(super) struct StashEntry {
    selector: String,
    hash: String,
    message: String,
}

#[derive(Deserialize)]
pub(super) struct StashActionRequest {
    path: String,
    #[serde(flatten)]
    action: StashAction,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum StashAction {
    Save { message: Option<String> },
    Apply { selector: String, hash: String },
    Drop { selector: String, hash: String },
}

async fn git(path: &Path, args: &[&str]) -> Result<CommandOutput, ApiError> {
    // Git has no structured exit status for checkout overwrite errors or a clean stash push.
    run_process("git", args, Some(path), true).await
}

async fn checked_git(path: &Path, args: &[&str]) -> Result<String, ApiError> {
    let output = git(path, args).await?;
    if output.success {
        Ok(output.stdout)
    } else {
        Err(ApiError::upstream(command_error(&format!("git {}", args[0]), &output)))
    }
}

pub(super) async fn lock_repo(path: &Path) -> Result<OwnedMutexGuard<()>, ApiError> {
    type RepoLocks = Mutex<HashMap<PathBuf, Weak<AsyncMutex<()>>>>;
    static LOCKS: LazyLock<RepoLocks> = LazyLock::new(Mutex::default);

    // All linked worktrees share the same stash reflog and branch refs.
    let common = checked_git(path, &["rev-parse", "--git-common-dir"]).await?;
    let common = path.join(common.trim_end_matches(['\r', '\n'])).canonicalize()
        .map_err(|error| ApiError::internal(format!("Could not locate the shared Git directory: {error}")))?;
    let lock = {
        let mut locks = LOCKS.lock()
            .unwrap_or_else(|error| error.into_inner());
        locks.retain(|_, lock| lock.strong_count() != 0);
        locks.get(&common).and_then(Weak::upgrade).unwrap_or_else(|| {
            let lock = Arc::new(AsyncMutex::new(()));
            locks.insert(common, Arc::downgrade(&lock));
            lock
        })
    };
    Ok(lock.lock_owned().await)
}

async fn check_branch_name(path: &Path, branch: &str) -> Result<(), ApiError> {
    // --branch accepts @{-n} as checkout shorthand; requests must specify a literal name.
    if branch.is_empty() || branch.starts_with('-') || branch.contains('\0') || branch.contains("@{")
        || !git(path, &["check-ref-format", "--branch", branch]).await?.success
    {
        return Err(ApiError::bad_request("Choose a valid branch name."));
    }
    Ok(())
}

async fn local_branch_ref(path: &Path, branch: &str) -> Result<String, ApiError> {
    let reference = format!("refs/heads/{branch}");
    if !git(path, &["show-ref", "--verify", "--quiet", &reference]).await?.success {
        return Err(ApiError::bad_request("Choose a local branch from this repo."));
    }
    Ok(reference)
}

async fn ensure_no_operation(path: &Path) -> Result<(), ApiError> {
    let dir = checked_git(path, &["rev-parse", "--absolute-git-dir"]).await?;
    let dir = Path::new(dir.trim_end_matches(['\r', '\n']));
    if [
        "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer",
        "rebase-merge", "rebase-apply", "BISECT_START",
    ].iter().any(|marker| dir.join(marker).exists()) {
        return Err(ApiError::bad_request("Finish or abort the current Git operation first."));
    }
    Ok(())
}

async fn response(path: &Path, message: String) -> Result<Json<CommandResponse>, ApiError> {
    Ok(Json(CommandResponse { ok: true, message, repo: Some(repo_summary(path).await?) }))
}

fn checkout_overwrite(stderr: &str) -> bool {
    stderr.lines().any(|line| matches!(line,
        "error: Your local changes to the following files would be overwritten by checkout:"
        | "error: The following untracked working tree files would be overwritten by checkout:"
        | "error: The following untracked working tree files would be removed by checkout:"
        | "error: Updating the following directories would lose untracked files in them:"
    ))
}

async fn changed_paths(path: &Path, from: &str, to: Option<&str>, filter: &str) -> Result<Vec<u8>, ApiError> {
    let mut args = vec!["diff", "--no-ext-diff", "--no-relative", "--no-renames", "--name-only", "-z", filter, from];
    args.extend(to);
    args.push("--");
    let (success, paths, stderr) = run_git_bytes(path, &args).await?;
    if !success {
        return Err(ApiError::upstream(format!("git diff failed: {}", stderr.trim())));
    }
    Ok(paths)
}

fn git_paths(raw: &[u8]) -> impl Iterator<Item = &[u8]> {
    raw.split(|&byte| byte == 0).filter(|path| !path.is_empty())
}

async fn protect_ignored(path: &Path, affected: &[u8]) -> Result<(), ApiError> {
    if affected.is_empty() {
        return Ok(());
    }
    let (success, ignored, stderr) = run_git_bytes(path, &[
        "ls-files", "--others", "--ignored", "--exclude-standard", "--full-name", "-z", "--", ":/",
    ]).await?;
    if !success {
        return Err(ApiError::upstream(format!("git ls-files failed: {}", stderr.trim())));
    }
    if ignored.is_empty() {
        return Ok(());
    }
    let mut targets: Vec<_> = git_paths(affected).collect();
    targets.sort_unstable();
    for name in git_paths(&ignored) {
        let ancestor_in_targets = name.iter().enumerate().filter(|(_, byte)| **byte == b'/')
            .any(|(index, _)| targets.binary_search(&&name[..index]).is_ok());
        let matches = targets.binary_search(&name).is_ok();
        let next = targets.partition_point(|target| {
            target.iter().copied().cmp(name.iter().copied().chain([b'/'])).is_lt()
        });
        let descendant_in_targets = targets.get(next)
            .is_some_and(|target| target.starts_with(name) && target.get(name.len()) == Some(&b'/'));
        if matches || ancestor_in_targets || descendant_in_targets {
            return Err(ApiError::bad_request(format!(
                "This operation would replace ignored content at {}. Move it somewhere safe first.",
                String::from_utf8_lossy(name),
            )));
        }
    }
    Ok(())
}

async fn push_stash(path: &Path, message: Option<&str>, switch_target: Option<&str>) -> Result<bool, ApiError> {
    ensure_no_operation(path).await?;
    if !git(path, &["rev-parse", "--verify", "--quiet", "HEAD"]).await?.success {
        return Err(ApiError::bad_request("Make an initial commit before saving a stash."));
    }
    if let Some(target) = switch_target {
        // Do not stash unrelated work if the checkout is blocked by ignored content.
        let affected = changed_paths(path, "HEAD", Some(target), "--diff-filter=AMT").await?;
        protect_ignored(path, &affected).await?;
    }
    // Stash push ultimately resets tracked paths to HEAD. A staged deletion or a
    // file replaced with an ignored directory can put ignored content in its way.
    let restored = changed_paths(path, "HEAD", None, "--diff-filter=D").await?;
    protect_ignored(path, &restored).await?;

    let mut args = vec!["stash", "push", "--include-untracked"];
    if let Some(message) = message.map(str::trim).filter(|message| !message.is_empty()) {
        if message.contains('\0') {
            return Err(ApiError::bad_request("Stash messages cannot contain a NUL character."));
        }
        args.extend(["--message", message]);
    }
    let output = git(path, &args).await?;
    if output.success {
        Ok(output.stdout.trim() != "No local changes to save")
    } else {
        let detail = command_error("git stash push", &output);
        if output.stdout.starts_with("Saved working directory and index state ") {
            return Err(ApiError::upstream(format!("A stash was recorded, but Git could not finish saving: {detail}")));
        }
        Err(ApiError::upstream(detail))
    }
}

async fn switch_to(path: &Path, branch: &str, stash: bool) -> Result<String, ApiError> {
    check_branch_name(path, branch).await?;
    let reference = local_branch_ref(path, branch).await?;
    let args = ["switch", "--no-guess", "--no-overwrite-ignore", "--no-recurse-submodules", "--", branch];
    let output = git(path, &args).await?;
    if output.success {
        return Ok(format!("Working branch is {branch}"));
    }
    if !checkout_overwrite(&output.stderr) {
        return Err(ApiError::upstream(command_error("git switch", &output)));
    }
    if !stash {
        return Err(ApiError::conflict(output.stderr.trim()));
    }

    let message = format!("Gitroom: before switching to {branch}");
    if !push_stash(path, Some(&message), Some(&reference)).await? {
        return Err(ApiError::upstream(command_error("git switch", &output)));
    }
    match git(path, &args).await {
        Ok(output) if output.success => Ok(format!("Changes saved in a stash. Working branch is {branch}.")),
        Ok(output) => Err(ApiError::upstream(format!(
            "Changes were saved in a stash, but switching failed: {}",
            command_error("git switch", &output),
        ))),
        Err(error) => Err(ApiError::upstream(format!(
            "Changes were saved in a stash, but switching failed: {}", error.message,
        ))),
    }
}

pub(super) async fn switch_branch(
    State(state): State<AppState>,
    Json(request): Json<SwitchBranchRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let path = validate_existing_path(&request.path, &root_snapshot(&state.roots))?;
    let _guard = lock_repo(&path).await?;
    let message = switch_to(&path, request.branch.trim(), request.stash).await?;
    response(&path, message).await
}

async fn require_checked_out_branch(path: &Path, action: &str) -> Result<(), ApiError> {
    if !git(path, &["symbolic-ref", "--quiet", "HEAD"]).await?.success {
        return Err(ApiError::bad_request(format!("Check out a branch before {action}.")));
    }
    Ok(())
}

async fn act_on_branch(path: &Path, action: BranchAction, branch: &str) -> Result<String, ApiError> {
    check_branch_name(path, branch).await?;
    ensure_no_operation(path).await?;
    match action {
        BranchAction::Create => {
            checked_git(path, &[
                "switch", "--no-overwrite-ignore", "--no-recurse-submodules", "-c", branch, "HEAD",
            ]).await?;
            Ok(format!("Created and switched to {branch}."))
        }
        BranchAction::Rename => {
            require_checked_out_branch(path, "renaming").await?;
            checked_git(path, &["branch", "--move", "--", branch]).await?;
            Ok(format!("Renamed the current branch to {branch}."))
        }
        BranchAction::Merge => {
            let reference = local_branch_ref(path, branch).await?;
            require_checked_out_branch(path, "merging").await?;
            // Git's --no-overwrite-ignore covers fast-forwards, not all merge strategies.
            let base = git(path, &["merge-base", "HEAD", &reference]).await?;
            if base.success {
                let affected = changed_paths(path, base.stdout.trim(), Some(&reference), "--diff-filter=AMT").await?;
                protect_ignored(path, &affected).await?;
            }
            checked_git(path, &[
                "merge", "--no-edit", "--no-autostash", "--no-overwrite-ignore", "--", &reference,
            ]).await?;
            Ok(format!("Merged {branch}."))
        }
        BranchAction::Delete => {
            checked_git(path, &["branch", "--delete", "--", branch]).await?;
            Ok(format!("Deleted {branch}."))
        }
    }
}

pub(super) async fn branch_action(
    State(state): State<AppState>,
    Json(request): Json<BranchActionRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let path = validate_existing_path(&request.path, &root_snapshot(&state.roots))?;
    let _guard = lock_repo(&path).await?;
    let message = act_on_branch(&path, request.action, request.branch.trim()).await?;
    response(&path, message).await
}

async fn read_stashes(path: &Path) -> Result<Vec<StashEntry>, ApiError> {
    let output = checked_git(path, &[
        "stash", "list", "-z", "--no-color", "--no-decorate", "--no-show-signature", "--format=%gD%x00%H%x00%gs",
    ]).await?;
    let mut fields = output.split_terminator('\0');
    let mut entries = Vec::new();
    while let Some(reference) = fields.next() {
        let (Some(selector), Some(hash), Some(message)) = (
            reference.strip_prefix("refs/"), fields.next(), fields.next(),
        ) else {
            return Err(ApiError::upstream("Could not read git stash list output."));
        };
        entries.push(StashEntry { selector: selector.into(), hash: hash.into(), message: message.into() });
    }
    Ok(entries)
}

async fn check_stash(path: &Path, selector: &str, hash: &str) -> Result<(), ApiError> {
    if read_stashes(path).await?.iter().any(|entry| entry.selector == selector && entry.hash == hash) {
        Ok(())
    } else {
        Err(ApiError::conflict("The stash list has changed. Refresh it and select the stash again."))
    }
}

async fn act_on_stash(path: &Path, action: StashAction) -> Result<String, ApiError> {
    match action {
        StashAction::Save { message } => {
            Ok(if push_stash(path, message.as_deref(), None).await? {
                "Changes saved in a stash."
            } else {
                "No local changes to save."
            }.into())
        }
        StashAction::Apply { selector, hash } => {
            check_stash(path, &selector, &hash).await?;
            ensure_no_operation(path).await?;
            let base = format!("{hash}^1");
            let reference = format!("{hash}^{{commit}}");
            let affected = changed_paths(path, &base, Some(&reference), "--diff-filter=AMT").await?;
            protect_ignored(path, &affected).await?;
            // Apply the verified object, not a selector that can shift. Keep its reflog entry.
            checked_git(path, &["stash", "apply", "--index", "--", &reference]).await?;
            Ok(format!("Applied {selector} and kept the stash."))
        }
        StashAction::Drop { selector, hash } => {
            check_stash(path, &selector, &hash).await?;
            let reference = format!("refs/{selector}");
            checked_git(path, &["stash", "drop", "--", &reference]).await?;
            Ok(format!("Dropped {selector}."))
        }
    }
}

pub(super) async fn list_stashes(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> Result<Json<Vec<StashEntry>>, ApiError> {
    let path = validate_existing_path(&query.path, &root_snapshot(&state.roots))?;
    let _guard = lock_repo(&path).await?;
    read_stashes(&path).await.map(Json)
}

pub(super) async fn stash_action(
    State(state): State<AppState>,
    Json(request): Json<StashActionRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let path = validate_existing_path(&request.path, &root_snapshot(&state.roots))?;
    let _guard = lock_repo(&path).await?;
    let message = act_on_stash(&path, request.action).await?;
    response(&path, message).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use std::fs;
    use tempfile::TempDir;

    async fn command(path: &Path, args: &[&str]) -> String {
        checked_git(path, args).await.unwrap()
    }

    async fn repo() -> TempDir {
        let repo = tempfile::tempdir().unwrap();
        let path = repo.path();
        command(path, &["init", "--initial-branch=main"]).await;
        for (key, value) in [
            ("user.name", "Gitroom Test"),
            ("user.email", "gitroom@example.invalid"),
            ("commit.gpgSign", "false"),
            ("core.autocrlf", "false"),
            ("core.hooksPath", ".git/hooks"),
        ] {
            command(path, &["config", key, value]).await;
        }
        fs::write(path.join("story.txt"), "base\n").unwrap();
        fs::write(path.join(".gitignore"), "ignored*\n").unwrap();
        command(path, &["add", "--", "story.txt", ".gitignore"]).await;
        command(path, &["commit", "-m", "base"]).await;
        repo
    }

    async fn branch(path: &Path) -> String {
        command(path, &["branch", "--show-current"]).await.trim().into()
    }

    fn read(path: &Path, file: &str) -> String {
        fs::read_to_string(path.join(file)).unwrap()
    }

    async fn competing_branch(path: &Path) {
        command(path, &["switch", "-c", "other"]).await;
        fs::write(path.join("story.txt"), "other\n").unwrap();
        fs::write(path.join("future.txt"), "tracked on other\n").unwrap();
        command(path, &["add", "--", "story.txt", "future.txt"]).await;
        command(path, &["commit", "-m", "competing version"]).await;
        command(path, &["switch", "main"]).await;
    }

    #[tokio::test]
    async fn switch_requires_confirmation_and_restores_index_and_untracked() {
        let repo = repo().await;
        let path = repo.path();
        competing_branch(path).await;
        fs::write(path.join("prior.txt"), "already stashed\n").unwrap();
        act_on_stash(path, StashAction::Save { message: Some("prior stash".into()) }).await.unwrap();
        let original_stash = read_stashes(path).await.unwrap().pop().unwrap();
        let prior_hash = original_stash.hash.clone();
        assert_eq!(original_stash.message, "On main: prior stash");

        fs::write(path.join("story.txt"), "staged edit\n").unwrap();
        command(path, &["add", "--", "story.txt"]).await;
        fs::write(path.join("story.txt"), "unstaged edit\n").unwrap();
        fs::write(path.join("future.txt"), "untracked draft\n").unwrap();
        fs::write(path.join("ignored-book"), "locally generated\n").unwrap();

        let blocked = switch_to(path, "other", false).await.unwrap_err();
        assert_eq!(blocked.status, StatusCode::CONFLICT);
        assert!(blocked.message.contains("local changes") && blocked.message.contains("untracked working tree files"));
        assert_eq!(branch(path).await, "main");
        assert_eq!(command(path, &["show", ":story.txt"]).await, "staged edit\n");
        assert_eq!(read(path, "story.txt"), "unstaged edit\n");
        assert_eq!(read(path, "future.txt"), "untracked draft\n");
        assert_eq!(read_stashes(path).await.unwrap(), [original_stash]);

        let message = switch_to(path, "other", true).await.unwrap();
        assert!(message.contains("saved in a stash"));
        assert_eq!(branch(path).await, "other");
        assert_eq!(read(path, "future.txt"), "tracked on other\n");
        assert_eq!(read(path, "story.txt"), "other\n");
        assert_eq!(read(path, "ignored-book"), "locally generated\n");

        switch_to(path, "main", false).await.unwrap();
        let entries = read_stashes(path).await.unwrap();
        let [saved, prior] = entries.as_slice() else { panic!("expected both stashes"); };
        assert_eq!(prior.hash, prior_hash);
        act_on_stash(path, StashAction::Apply { selector: saved.selector.clone(), hash: saved.hash.clone() }).await.unwrap();
        assert_eq!(command(path, &["show", ":story.txt"]).await, "staged edit\n");
        assert_eq!(read(path, "story.txt"), "unstaged edit\n");
        assert_eq!(read(path, "future.txt"), "untracked draft\n");
        assert_eq!(read_stashes(path).await.unwrap(), entries);
    }

    #[tokio::test]
    async fn switch_does_not_stash_when_safe_or_target_is_invalid() {
        let repo = repo().await;
        let path = repo.path();
        competing_branch(path).await;
        fs::write(path.join("future.txt"), "untracked collision\n").unwrap();
        assert_eq!(switch_to(path, "other", false).await.unwrap_err().status, StatusCode::CONFLICT);
        assert_eq!(read(path, "future.txt"), "untracked collision\n");
        assert_eq!(switch_to(path, "missing", true).await.unwrap_err().status, StatusCode::BAD_REQUEST);
        assert_eq!(branch(path).await, "main");
        fs::rename(path.join("future.txt"), path.join("local-draft.txt")).unwrap();
        switch_to(path, "other", true).await.unwrap();
        assert_eq!(branch(path).await, "other");
        assert_eq!(read(path, "local-draft.txt"), "untracked collision\n");
        assert!(read_stashes(path).await.unwrap().is_empty());
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn failed_retry_reports_that_the_stash_was_saved() {
        use std::os::unix::fs::PermissionsExt;

        let repo = repo().await;
        let path = repo.path();
        competing_branch(path).await;
        let hook = path.join(".git/hooks/post-checkout");
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        fs::write(&hook, "#!/bin/sh\nprintf 'post-checkout failed\\n' >&2\nexit 1\n").unwrap();
        fs::set_permissions(hook, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(path.join("story.txt"), "keep this draft\n").unwrap();

        let error = switch_to(path, "other", true).await.unwrap_err();
        assert_eq!(error.status, StatusCode::BAD_GATEWAY);
        assert!(error.message.contains("Changes were saved in a stash"));
        assert!(error.message.contains("post-checkout failed"));
        let entry = read_stashes(path).await.unwrap().pop().unwrap();
        assert_eq!(command(path, &["show", &format!("{}:story.txt", entry.hash)]).await, "keep this draft\n");
    }

    #[tokio::test]
    async fn checkout_rejected_by_another_worktree_does_not_stash() {
        let repo = repo().await;
        let path = repo.path();
        competing_branch(path).await;
        let sibling = tempfile::tempdir().unwrap();
        let linked = sibling.path().join("linked");
        command(path, &["worktree", "add", linked.to_str().unwrap(), "other"]).await;
        fs::write(path.join("story.txt"), "local work\n").unwrap();

        let error = switch_to(path, "other", true).await.unwrap_err();
        assert_eq!(error.status, StatusCode::BAD_GATEWAY);
        assert_eq!(branch(path).await, "main");
        assert_eq!(read(path, "story.txt"), "local work\n");
        assert!(read_stashes(path).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn stale_drop_refuses_to_delete_the_new_entry() {
        let repo = repo().await;
        let path = repo.path();
        assert_eq!(
            act_on_stash(path, StashAction::Save { message: None }).await.unwrap(),
            "No local changes to save."
        );
        assert!(read_stashes(path).await.unwrap().is_empty());

        fs::write(path.join("draft.txt"), "older draft\n").unwrap();
        push_stash(path, Some("older"), None).await.unwrap();
        let old = read_stashes(path).await.unwrap().pop().unwrap();
        fs::write(path.join("draft.txt"), "newer draft\n").unwrap();
        push_stash(path, Some("newer"), None).await.unwrap();
        let entries = read_stashes(path).await.unwrap();
        let error = act_on_stash(path, StashAction::Drop { selector: old.selector, hash: old.hash.clone() })
            .await.unwrap_err();
        assert_eq!(error.status, StatusCode::CONFLICT);
        assert_eq!(read_stashes(path).await.unwrap(), entries);

        act_on_stash(path, StashAction::Drop { selector: entries[1].selector.clone(), hash: old.hash }).await.unwrap();
        assert_eq!(read_stashes(path).await.unwrap(), [StashEntry {
            selector: entries[0].selector.clone(), hash: entries[0].hash.clone(), message: entries[0].message.clone(),
        }]);
    }

    #[tokio::test]
    async fn branch_actions_preserve_work_and_use_normal_conflict_workflow() {
        let repo = repo().await;
        let path = repo.path();
        fs::write(path.join("story.txt"), "incoming\n").unwrap();
        act_on_branch(path, BranchAction::Create, "topic").await.unwrap();
        assert_eq!(branch(path).await, "topic");
        assert_eq!(read(path, "story.txt"), "incoming\n");
        act_on_branch(path, BranchAction::Rename, "renamed").await.unwrap();
        assert_eq!(branch(path).await, "renamed");
        assert!(local_branch_ref(path, "topic").await.is_err());
        command(path, &["commit", "-am", "incoming"]).await;

        switch_to(path, "main", false).await.unwrap();
        assert!(act_on_branch(path, BranchAction::Delete, "renamed").await.is_err());
        act_on_branch(path, BranchAction::Merge, "renamed").await.unwrap();
        assert_eq!(branch(path).await, "main");
        assert_eq!(read(path, "story.txt"), "incoming\n");
        act_on_branch(path, BranchAction::Delete, "renamed").await.unwrap();
        assert!(local_branch_ref(path, "renamed").await.is_err());

        competing_branch(path).await;
        fs::write(path.join("story.txt"), "ours\n").unwrap();
        command(path, &["commit", "-am", "our version"]).await;
        let error = act_on_branch(path, BranchAction::Merge, "other").await.unwrap_err();
        assert!(error.message.contains("CONFLICT"));
        assert_eq!(super::super::pending_operation(path).await.unwrap(), Some("merge"));
        assert!(command(path, &["status", "--porcelain"]).await.contains("UU story.txt"));
        assert_eq!(push_stash(path, None, None).await.unwrap_err().status, StatusCode::BAD_REQUEST);
        assert!(read_stashes(path).await.unwrap().is_empty());

        command(path, &["merge", "--abort"]).await;
        command(path, &["switch", "--detach"]).await;
        assert_eq!(act_on_branch(path, BranchAction::Rename, "detached").await.unwrap_err().status, StatusCode::BAD_REQUEST);
        assert_eq!(act_on_branch(path, BranchAction::Merge, "other").await.unwrap_err().status, StatusCode::BAD_REQUEST);
        assert!(local_branch_ref(path, "detached").await.is_err());
    }

    #[tokio::test]
    async fn workflows_preserve_ignored_collisions() {
        let repo = repo().await;
        let path = repo.path();
        command(path, &["switch", "-c", "other"]).await;
        fs::write(path.join("ignored-local"), "committed on other\n").unwrap();
        command(path, &["add", "--force", "--", "ignored-local"]).await;
        command(path, &["commit", "-m", "add ignored path"]).await;
        switch_to(path, "main", false).await.unwrap();
        fs::write(path.join("ignored-local"), "private content\n").unwrap();
        fs::write(path.join("story.txt"), "unrelated edit\n").unwrap();

        assert_eq!(switch_to(path, "other", false).await.unwrap_err().status, StatusCode::CONFLICT);
        assert!(switch_to(path, "other", true).await.unwrap_err().message.contains("ignored"));
        assert!(act_on_branch(path, BranchAction::Merge, "other").await.unwrap_err().message.contains("ignored"));
        assert_eq!(read(path, "ignored-local"), "private content\n");
        assert_eq!(read(path, "story.txt"), "unrelated edit\n");
        assert_eq!(branch(path).await, "main");
        assert!(read_stashes(path).await.unwrap().is_empty());

        fs::remove_file(path.join("ignored-local")).unwrap();
        switch_to(path, "other", false).await.unwrap();
        command(path, &["rm", "--cached", "--", "ignored-local"]).await;
        fs::write(path.join("ignored-local"), "another private file\n").unwrap();
        assert!(push_stash(path, None, None).await.unwrap_err().message.contains("ignored"));
        assert_eq!(read(path, "ignored-local"), "another private file\n");
        assert_eq!(command(path, &["diff", "--cached", "--name-only"]).await.trim(), "ignored-local");
        assert!(read_stashes(path).await.unwrap().is_empty());
    }
}
