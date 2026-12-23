use super::{
    command_error, repo_summary, root_snapshot, run_git, validate_existing_path, ApiError, AppState,
    CommandResponse,
};
use axum::{extract::State, Json};
use serde::Deserialize;
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
pub(super) struct IgnoreRequest {
    path: String,
    file: String,
    #[serde(default)]
    directory: bool,
}

#[derive(Deserialize)]
pub(super) struct ResolveRequest {
    path: String,
    file: String,
    choice: Choice,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Choice {
    Ours,
    Theirs,
    Edited,
}

// Keep two clicks from both passing a stale status check before either action finishes.
static FILE_ACTION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn git_metadata(name: &str) -> bool {
    let name = name.trim_end_matches([' ', '.']);
    name.eq_ignore_ascii_case(".git") || name.eq_ignore_ascii_case("git~1")
}

fn valid_file(file: &str) -> bool {
    // Git reports slash-separated paths even on Windows. Reject drive-relative paths,
    // UNC paths, alternate streams and traversal before joining any component.
    !file.contains(['\0', '\r', '\n']) && file.split(['/', '\\']).all(|part| {
        !matches!(part, "" | "." | "..")
            && !git_metadata(part)
            && !matches!(part.as_bytes(), [b'a'..=b'z' | b'A'..=b'Z', b':', ..])
            && !(cfg!(windows) && (part.contains(':') || part.ends_with([' ', '.'])))
    }) && !(cfg!(windows) && file.contains('\\'))
}

fn is_link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Includes junctions as well as symbolic links.
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

async fn worktree(state: &AppState, path: &str, file: &str) -> Result<PathBuf, ApiError> {
    if !valid_file(file) {
        return Err(ApiError::bad_request("Choose a file inside the working tree, outside .git."));
    }
    let root = validate_existing_path(path, &root_snapshot(&state.roots))?;
    // Git otherwise discovers a containing repo when passed a subdirectory. A linked
    // worktree has a .git file instead of a directory, which is also valid.
    if root.iter().any(|name| name.to_str().is_some_and(git_metadata))
        || !fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir() && !is_link(&meta))
        || !fs::symlink_metadata(root.join(".git"))
            .is_ok_and(|meta| !is_link(&meta) && (meta.is_dir() || meta.is_file()))
    {
        return Err(ApiError::bad_request("Choose the root of a Git working tree."));
    }
    let output = run_git(&root, &["rev-parse", "--is-inside-work-tree", "--show-prefix"]).await?;
    if !output.success || output.stdout != "true\n\n" {
        return Err(ApiError::bad_request("Choose the root of a Git working tree."));
    }
    Ok(root)
}

// Check every component, not just the leaf. A genuinely missing path can
// represent a deletion; a dangling symlink or an inaccessible parent cannot.
fn check_target(root: &Path, file: &str, directory: bool) -> Result<bool, ApiError> {
    let mut path = root.to_path_buf();
    let mut parts = file.split('/').peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(ApiError::bad_request(format!("Cannot inspect {file}: {e}"))),
        };
        let expect_dir = directory || parts.peek().is_some();
        if is_link(&meta) || if expect_dir { !meta.is_dir() } else { !meta.is_file() } {
            let kind = if directory { "directory" } else { "regular file" };
            return Err(ApiError::bad_request(format!("Choose a {kind} without links: {file}")));
        }
        if expect_dir && !matches!(fs::symlink_metadata(path.join(".git")), Err(e) if e.kind() == io::ErrorKind::NotFound) {
            return Err(ApiError::bad_request("Open the nested repository to change its files."));
        }
    }
    Ok(true)
}

async fn git(root: &Path, args: &[&str]) -> Result<String, ApiError> {
    let output = run_git(root, args).await?;
    if !output.success {
        return Err(ApiError::upstream(command_error("git", &output)));
    }
    Ok(output.stdout)
}

fn open_regular(path: &Path, append: bool) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).create(append).append(append);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || is_link(&meta) {
        return Err(io::Error::other("not a regular file"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if append && meta.nlink() != 1 {
            return Err(io::Error::other("cannot update a hard-linked .gitignore"));
        }
    }
    Ok(file)
}

fn append_ignore(root: &Path, file: &str, directory: bool) -> io::Result<()> {
    let mut ignore = open_regular(&root.join(".gitignore"), true)?;
    let len = ignore.metadata()?.len();
    let mut tail = [0; 2];
    let count = len.min(2) as usize;
    ignore.seek(SeekFrom::End(-(count as i64)))?;
    ignore.read_exact(&mut tail[..count])?;
    let mut rule = String::with_capacity(file.len() + 5);
    if count > 0 && tail[count - 1] != b'\n' {
        rule.push('\n');
    }
    rule.push('/');
    for c in file.chars() {
        if c.is_whitespace() || matches!(c, '\\' | '*' | '?' | '[' | ']' | '!' | '#') {
            rule.push('\\');
        }
        rule.push(c);
    }
    if directory {
        rule.push('/');
    }
    rule.push_str(if tail == *b"\r\n" { "\r\n" } else { "\n" });
    ignore.write_all(rule.as_bytes())
}

pub(super) async fn ignore(
    State(state): State<AppState>,
    Json(IgnoreRequest { path, file, directory }): Json<IgnoreRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let guard = FILE_ACTION.lock().await;
    let root = worktree(&state, &path, &file).await?;
    if file.eq_ignore_ascii_case(".gitignore") {
        return Err(ApiError::bad_request("The root .gitignore cannot ignore itself."));
    }
    check_target(&root, ".gitignore", false)?;
    check_target(&root, &file, directory)?;
    let status = git(&root, &[
        "--no-optional-locks", "--literal-pathspecs", "status", "--porcelain=v2", "-z",
        "--untracked-files=all", "--", &file,
    ]).await?;
    let changes = super::parse_status_v2(&status);
    let check_path = if directory {
        let mut changed = false;
        let mut conflicted = false;
        for entry in &changes.files {
            let descendant = entry.path.strip_prefix(file.as_str())
                .and_then(|rest| rest.strip_prefix('/'));
            if entry.path == file || descendant.is_some() {
                conflicted |= entry.conflict.is_some();
            }
            // Git reports an untracked nested repository as a single entry
            // ending in '/', not as changed files inside this repository.
            changed |= descendant.is_some_and(|rest| !rest.is_empty() && !rest.ends_with('/'));
        }
        if !changed || conflicted {
            return Err(ApiError::bad_request("Choose a changed directory without conflicts. Refresh Changes."));
        }
        Some(format!("./{file}/"))
    } else {
        let Some(change) = changes.files.iter().find(|entry| entry.path == file && entry.conflict.is_none()) else {
            return Err(ApiError::bad_request("Choose a changed file without conflicts. Refresh Changes."));
        };
        (change.unstaged != Some("untracked")).then(|| format!("./{file}"))
    };
    // Tracked changes stay in status even when an ignore rule already covers them.
    // The trailing slash makes Git test directory-only rules for deleted folders.
    if let Some(check_path) = check_path {
        let check = run_git(&root, &["check-ignore", "--no-index", "-q", "--", &check_path]).await?;
        if check.success {
            return Err(ApiError::bad_request("An ignore rule already covers this path. Git still shows tracked changes."));
        }
        if !check.stderr.is_empty() {
            return Err(ApiError::upstream(command_error("git", &check)));
        }
    }
    append_ignore(&root, &file, directory)
        .map_err(|e| ApiError::bad_request(format!("Cannot update .gitignore: {e}")))?;
    drop(guard);
    Ok(Json(CommandResponse {
        ok: true,
        message: format!("Added {file} to the root .gitignore."),
        repo: Some(repo_summary(&root).await?),
    }))
}

fn has_markers(path: &Path, width: usize) -> io::Result<bool> {
    let mut reader = BufReader::new(open_regular(path, false)?);
    // Like Git, don't interpret a binary file as text.
    if reader.fill_buf()?.contains(&0) {
        return Ok(false);
    }
    let mut line = Vec::new();
    while reader.read_until(b'\n', &mut line)? != 0 {
        let text = line.trim_ascii_start();
        if let Some(marker @ (b'<' | b'=' | b'>' | b'|')) = text.first().copied() {
            let count = text.iter().take_while(|&&c| c == marker).count();
            if count >= width && text.get(count).is_none_or(u8::is_ascii_whitespace) {
                return Ok(true);
            }
        }
        line.clear();
    }
    Ok(false)
}

async fn check_edited(root: &Path, file: &str) -> Result<(), ApiError> {
    let attr = git(root, &["check-attr", "-z", "conflict-marker-size", "--", file]).await?;
    let width = attr.split('\0').nth(2).and_then(|s| s.parse().ok()).filter(|&n| n > 0).unwrap_or(7);
    let path = root.join(file);
    let markers = tokio::task::spawn_blocking(move || has_markers(&path, width))
        .await.map_err(|_| ApiError::internal("Conflict check interrupted."))?
        .map_err(|e| ApiError::bad_request(format!("Cannot read {file}: {e}")))?;
    if markers {
        return Err(ApiError::bad_request(format!("Remove the remaining conflict markers in {file} before staging it.")));
    }
    Ok(())
}

pub(super) async fn resolve(
    State(state): State<AppState>,
    Json(ResolveRequest { path, file, choice }): Json<ResolveRequest>,
) -> Result<Json<CommandResponse>, ApiError> {
    let guard = FILE_ACTION.lock().await;
    let root = worktree(&state, &path, &file).await?;
    let entries = git(&root, &["--literal-pathspecs", "ls-files", "--unmerged", "-z", "--", &file]).await?;
    if entries.is_empty() {
        return Err(ApiError::bad_request("That file is no longer conflicted. Refresh Changes."));
    }
    let side = match choice {
        Choice::Ours => Some(("2", "--ours", "ours")),
        Choice::Theirs => Some(("3", "--theirs", "theirs")),
        Choice::Edited => None,
    };
    let mut selected = None;
    for entry in entries.split_terminator('\0') {
        let (header, name) = entry.split_once('\t')
            .ok_or_else(|| ApiError::internal("Unexpected Git index entry."))?;
        if name != file {
            return Err(ApiError::bad_request("Choose one conflicted file, not a directory."));
        }
        let mut fields = header.split(' ');
        let (Some(mode), Some(hash), Some(stage @ ("1" | "2" | "3"))) =
            (fields.next(), fields.next(), fields.next())
        else {
            return Err(ApiError::internal("Unexpected Git conflict stage."));
        };
        if !matches!(mode, "100644" | "100755") {
            return Err(ApiError::bad_request("Resolve link and submodule conflicts in Git."));
        }
        if side.is_some_and(|(wanted, _, _)| stage == wanted) {
            selected = Some((mode, hash));
        }
    }

    let exists = check_target(&root, &file, false)?;
    let resolution = match side {
        None => {
            if exists {
                check_edited(&root, &file).await?;
            }
            git(&root, &["--literal-pathspecs", "add", "-A", "--", &file]).await?;
            if exists { "the edited version" } else { "the manual deletion" }
        }
        Some((_, flag, label)) => {
            if let Some((mode, hash)) = selected {
                git(&root, &["--literal-pathspecs", "checkout", flag, "--", &file]).await?;
                // Stage the exact selected blob and mode, without re-running clean filters.
                git(&root, &["update-index", "--add", "--cacheinfo", mode, hash, &file]).await?;
                label
            } else {
                git(&root, &["--literal-pathspecs", "rm", "-f", "--", &file]).await?;
                "the deletion"
            }
        }
    };
    drop(guard);
    Ok(Json(CommandResponse {
        ok: true,
        message: format!("Resolved {file} using {resolution} and staged the result."),
        repo: Some(repo_summary(&root).await?),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tempfile::{tempdir, TempDir};

    struct Repo {
        _dir: TempDir,
        root: PathBuf,
        state: AppState,
    }

    impl Repo {
        async fn new() -> Self {
            let dir = tempdir().unwrap();
            let root = dir.path().canonicalize().unwrap();
            let state = AppState {
                roots: Arc::new(Mutex::new(vec![root.clone()])),
                bitbucket: crate::bitbucket::Client::new().unwrap(),
            };
            let repo = Self { _dir: dir, root, state };
            repo.git(&["init", "-q", "-b", "main"]).await;
            repo.git(&["config", "core.autocrlf", "false"]).await;
            repo.git(&["config", "core.excludesFile", ".git/info/exclude"]).await;
            repo
        }

        async fn git(&self, args: &[&str]) -> String {
            git(&self.root, args).await.unwrap()
        }

        async fn ignore(&self, file: &str) -> Result<CommandResponse, ApiError> {
            self.ignore_target(file, false).await
        }

        async fn ignore_target(&self, file: &str, directory: bool) -> Result<CommandResponse, ApiError> {
            ignore(State(self.state.clone()), Json(IgnoreRequest {
                path: self.root.to_str().unwrap().into(),
                file: file.into(),
                directory,
            })).await.map(|Json(result)| result)
        }

        async fn resolve(&self, file: &str, choice: Choice) -> Result<CommandResponse, ApiError> {
            resolve(State(self.state.clone()), Json(ResolveRequest {
                path: self.root.to_str().unwrap().into(),
                file: file.into(),
                choice,
            })).await.map(|Json(result)| result)
        }

        async fn conflicts(&self, files: &[&str]) {
            self.git(&["config", "user.name", "Test"]).await;
            self.git(&["config", "user.email", "test@example.invalid"]).await;
            self.git(&["config", "commit.gpgsign", "false"]).await;
            for version in ["base", "theirs", "ours"] {
                match version {
                    "theirs" => { self.git(&["checkout", "-qb", "other"]).await; }
                    "ours" => { self.git(&["checkout", "-q", "main"]).await; }
                    _ => {}
                }
                for file in files {
                    let path = self.root.join(file);
                    if matches!((version, *file), ("ours", "deleted-here") | ("theirs", "deleted-there")) {
                        fs::remove_file(path).unwrap();
                    } else {
                        fs::create_dir_all(path.parent().unwrap()).unwrap();
                        fs::write(path, format!("{version}\n")).unwrap();
                    }
                }
                self.git(&["add", "-A"]).await;
                self.git(&["commit", "-qm", version]).await;
            }
            let merge = run_git(&self.root, &["merge", "--no-edit", "other"]).await.unwrap();
            assert!(!merge.success);
            assert!(!self.git(&["ls-files", "-u"]).await.is_empty());
        }
    }

    #[test]
    fn rejects_unsafe_paths_even_on_unix() {
        for file in ["", ".", "..", "file/", "a//b", "/outside", "x/../a", "./x",
            "C:outside", "d:/outside", "C:\\outside", "\\\\server\\share", "\\outside",
            "x\\..\\a", "x/.GiT/config", ".git./HEAD", "git~1/config", "a\0b", "a\nb", "a\rb"]
        {
            assert!(!valid_file(file), "{file:?}");
        }
    }

    #[tokio::test]
    async fn ignores_only_the_literal_root_relative_file_preserving_existing_bytes() {
        let repo = Repo::new().await;
        let ignore = repo.root.join(".gitignore");
        fs::write(&ignore, b"# existing\xff").unwrap();
        #[cfg(unix)]
        let (file, rule) = ("logs/ #![a]\t?* ", "/logs/\\ \\#\\!\\[a\\]\\\t\\?\\*\\ ");
        #[cfg(not(unix))]
        let (file, rule) = ("logs/ #![a]", "/logs/\\ \\#\\!\\[a\\]");
        let nested = format!("other/{file}");
        for name in [file, "logs/ #!a", &nested] {
            let path = repo.root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "keep").unwrap();
        }
        repo.ignore(file).await.unwrap();
        assert!(run_git(&repo.root, &["check-ignore", "-q", "--", file]).await.unwrap().success);
        for other in ["logs/ #!a", &nested] {
            assert!(!run_git(&repo.root, &["check-ignore", "-q", "--", other]).await.unwrap().success);
        }
        assert!(repo.ignore(file).await.is_err());
        let expected = [b"# existing\xff\n".as_slice(), rule.as_bytes(), b"\n"].concat();
        assert_eq!(fs::read(ignore).unwrap(), expected);
        assert_eq!(fs::read_to_string(repo.root.join(file)).unwrap(), "keep");
    }

    #[tokio::test]
    async fn adds_rules_for_tracked_changes_without_altering_the_index_or_worktree() {
        let repo = Repo::new().await;
        for name in ["modified", "deleted", "clean"] {
            fs::write(repo.root.join(name), "base").unwrap();
        }
        repo.git(&["add", "."]).await;
        repo.git(&["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "base"]).await;
        fs::write(repo.root.join("modified"), "worktree").unwrap();
        fs::remove_file(repo.root.join("deleted")).unwrap();
        fs::write(repo.root.join("staged"), "index").unwrap();
        repo.git(&["add", "staged"]).await;
        let index = repo.git(&["ls-files", "--stage"]).await;
        assert!(repo.ignore("clean").await.is_err());
        for name in ["modified", "staged", "deleted"] {
            repo.ignore(name).await.unwrap();
            assert!(repo.ignore(name).await.is_err());
        }
        assert_eq!(fs::read(repo.root.join(".gitignore")).unwrap(), b"/modified\n/staged\n/deleted\n");
        assert_eq!(repo.git(&["ls-files", "--stage"]).await, index);
        assert_eq!(fs::read_to_string(repo.root.join("modified")).unwrap(), "worktree");
        assert!(!repo.root.join("deleted").exists());
        repo.git(&["restore", "--staged", "staged"]).await;
        assert!(repo.git(&["status", "--porcelain", "--", "staged"]).await.is_empty());
        assert_eq!(fs::read_to_string(repo.root.join("staged")).unwrap(), "index");
    }

    #[tokio::test]
    async fn ignores_only_the_literal_directory_preserving_tracked_changes() {
        let repo = Repo::new().await;
        let folder = "logs/ #![a]";
        let tracked = format!("{folder}/tracked");
        let untracked = format!("{folder}/untracked");
        let siblings = ["logs/ #!a/untracked", "logs/ #![a]-other/untracked", "other/logs/ #![a]/untracked"];
        for file in [&*tracked, &*untracked].into_iter().chain(siblings) {
            let path = repo.root.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "original").unwrap();
        }
        repo.git(&["--literal-pathspecs", "add", "--", &tracked]).await;
        fs::write(repo.root.join(&tracked), "working copy").unwrap();
        let index = repo.git(&["ls-files", "--stage"]).await;

        repo.ignore_target(folder, true).await.unwrap();
        assert!(repo.ignore_target(folder, true).await.is_err());
        assert_eq!(fs::read(repo.root.join(".gitignore")).unwrap(), b"/logs/\\ \\#\\!\\[a\\]/\n");
        assert_eq!(repo.git(&["ls-files", "--stage"]).await, index);
        assert_eq!(fs::read_to_string(repo.root.join(&tracked)).unwrap(), "working copy");
        assert_eq!(fs::read_to_string(repo.root.join(&untracked)).unwrap(), "original");
        let changes = repo.git(&["status", "--porcelain=v2", "-z", "-uall"]).await;
        let changes = super::super::parse_status_v2(&changes);
        assert!(changes.files.iter().any(|entry| entry.path == tracked && entry.staged == Some("added") && entry.unstaged == Some("modified")));
        assert!(!changes.files.iter().any(|entry| entry.path == untracked));
        assert!(siblings.iter().all(|name| changes.files.iter().any(|entry| entry.path == *name && entry.unstaged == Some("untracked"))));
    }

    #[tokio::test]
    async fn ignores_a_missing_directory_only_for_changed_descendants() {
        let repo = Repo::new().await;
        fs::create_dir(repo.root.join("gone")).unwrap();
        for file in ["gone/tracked", "gone-as-file"] {
            fs::write(repo.root.join(file), "base").unwrap();
        }
        repo.git(&["add", "."]).await;
        repo.git(&["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "base"]).await;
        fs::remove_file(repo.root.join("gone/tracked")).unwrap();
        fs::remove_dir(repo.root.join("gone")).unwrap();
        fs::remove_file(repo.root.join("gone-as-file")).unwrap();
        fs::write(repo.root.join("go"), "prefix sibling").unwrap();
        assert!(repo.ignore_target("go", true).await.is_err());
        assert!(repo.ignore_target("gon", true).await.is_err());
        assert!(repo.ignore_target("gone-as-file", true).await.is_err());
        assert!(!repo.root.join(".gitignore").exists());

        repo.ignore_target("gone", true).await.unwrap();
        assert!(repo.ignore_target("gone", true).await.is_err());
        assert_eq!(fs::read(repo.root.join(".gitignore")).unwrap(), b"/gone/\n");
        assert!(!repo.root.join("gone").exists());
        assert_eq!(repo.git(&["status", "--porcelain", "--", "gone/tracked"]).await, " D gone/tracked\n");
        fs::write(repo.root.join("gone"), "now a file").unwrap();
        assert!(!run_git(&repo.root, &["check-ignore", "-q", "--", "gone"]).await.unwrap().success);
    }

    #[tokio::test]
    async fn rejects_stale_directory_and_non_root_targets() {
        let repo = Repo::new().await;
        fs::create_dir(repo.root.join("sub")).unwrap();
        fs::write(repo.root.join("sub/file"), "untracked").unwrap();
        for file in ["sub", ".git/HEAD", "gone", ".gitignore"] {
            assert!(repo.ignore(file).await.is_err(), "{file}");
        }
        fs::create_dir(repo.root.join("empty")).unwrap();
        for file in ["sub/file", ".git/objects", "gone", "empty", ".gitignore"] {
            assert!(repo.ignore_target(file, true).await.is_err(), "{file}");
        }
        assert!(worktree(&repo.state, repo.root.join("sub").to_str().unwrap(), "file").await.is_err());
        let outside = tempdir().unwrap();
        assert!(worktree(&repo.state, outside.path().to_str().unwrap(), "file").await.is_err());
        assert!(!repo.root.join(".gitignore").exists());
        repo.ignore("sub/file").await.unwrap();
        assert_eq!(fs::read(repo.root.join(".gitignore")).unwrap(), b"/sub/file\n");
    }

    #[tokio::test]
    async fn stages_the_selected_side_without_touching_glob_matches_or_resolved_files() {
        let repo = Repo::new().await;
        repo.conflicts(&["[x]", "x", "deleted-here", "deleted-there", "dir/conflict"]).await;
        fs::write(repo.root.join("dir/untracked"), "a changed descendant").unwrap();
        assert!(repo.ignore_target("dir", true).await.is_err());
        assert!(!repo.root.join(".gitignore").exists());
        repo.resolve("dir/conflict", Choice::Ours).await.unwrap();
        repo.resolve("[x]", Choice::Theirs).await.unwrap();
        assert_eq!(repo.git(&["show", ":[x]"]).await, "theirs\n");
        assert_eq!(fs::read_to_string(repo.root.join("[x]")).unwrap(), "theirs\n");
        assert!(!repo.git(&["ls-files", "-u", "--", "x"]).await.is_empty());
        repo.resolve("x", Choice::Ours).await.unwrap();
        assert_eq!(repo.git(&["show", ":x"]).await, "ours\n");
        fs::write(repo.root.join("x"), "subsequent edit").unwrap();
        assert!(repo.resolve("x", Choice::Theirs).await.is_err());
        assert_eq!(fs::read_to_string(repo.root.join("x")).unwrap(), "subsequent edit");
        for (file, choice) in [("deleted-here", Choice::Ours), ("deleted-there", Choice::Theirs)] {
            repo.resolve(file, choice).await.unwrap();
            assert!(!repo.root.join(file).exists());
            assert!(repo.git(&["ls-files", "--", file]).await.is_empty());
        }
        assert!(repo.git(&["ls-files", "-u"]).await.is_empty());
    }

    #[tokio::test]
    async fn merge_can_finish_after_keeping_ours_with_no_remaining_diff() {
        let repo = Repo::new().await;
        repo.conflicts(&["notes"]).await;
        let path = repo.root.to_str().unwrap();
        let changes = crate::local_changes(State(repo.state.clone()), axum::extract::Query(
            crate::PathQuery { path: path.into() },
        )).await.unwrap().0;
        assert_eq!(changes.operation, Some("merge"));
        assert_eq!(changes.files[0].conflict.as_deref(), Some("UU"));
        assert_eq!(changes.files[0].staged, None);
        assert!(crate::check_staging_paths(&repo.root, &["notes"]).await.is_err());
        repo.resolve("notes", Choice::Ours).await.unwrap();
        assert!(repo.git(&["status", "--porcelain"]).await.is_empty());
        let resume = |operation: &str| crate::continue_operation(State(repo.state.clone()),
            Json(crate::ContinueRequest { path: path.into(), operation: operation.into() }));
        assert!(resume("rebase").await.is_err());
        assert!(resume("merge").await.unwrap().ok);
        assert_eq!(crate::pending_operation(&repo.root).await.unwrap(), None);
        assert_eq!(repo.git(&["log", "-1", "--format=%P"]).await.split_whitespace().count(), 2);
    }

    #[tokio::test]
    async fn manual_resolution_requires_removing_markers_and_can_stage_a_deletion() {
        let repo = Repo::new().await;
        repo.conflicts(&["edited", "removed"]).await;
        assert!(repo.resolve("edited", Choice::Edited).await.is_err());
        fs::write(repo.root.join(".gitattributes"), "edited conflict-marker-size=4\n").unwrap();
        for leftover in ["<<<< HEAD", "|||| base", "====", ">>>> other"] {
            fs::write(repo.root.join("edited"), format!("text\r\n{leftover}")).unwrap();
            assert!(repo.resolve("edited", Choice::Edited).await.is_err());
        }
        fs::write(repo.root.join("edited"), "merged\n").unwrap();
        repo.resolve("edited", Choice::Edited).await.unwrap();
        assert_eq!(repo.git(&["show", ":edited"]).await, "merged\n");
        fs::remove_file(repo.root.join("removed")).unwrap();
        repo.resolve("removed", Choice::Edited).await.unwrap();
        assert!(repo.git(&["ls-files", "--", "removed"]).await.is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn links_cannot_redirect_ignore_or_resolution_out_of_the_worktree() {
        use std::os::unix::fs::symlink;
        let repo = Repo::new().await;
        repo.conflicts(&["dir/file"]).await;
        let outside = tempdir().unwrap();
        let target = outside.path().join("file");
        fs::write(&target, "untouched").unwrap();
        fs::create_dir(repo.root.join("dir/.git")).unwrap();
        assert!(repo.ignore_target("dir", true).await.is_err());
        assert!(repo.resolve("dir/file", Choice::Ours).await.is_err());
        fs::remove_dir(repo.root.join("dir/.git")).unwrap();
        fs::remove_file(repo.root.join("dir/file")).unwrap();
        fs::remove_dir(repo.root.join("dir")).unwrap();
        symlink(outside.path(), repo.root.join("dir")).unwrap();
        assert!(repo.ignore_target("dir", true).await.is_err());
        assert!(repo.resolve("dir/file", Choice::Theirs).await.is_err());
        assert!(repo.resolve("dir/file", Choice::Edited).await.is_err());
        symlink(&target, repo.root.join("link")).unwrap();
        assert!(repo.ignore("link").await.is_err());
        fs::write(repo.root.join("ordinary"), "new").unwrap();
        let ignore = repo.root.join(".gitignore");
        symlink(&target, &ignore).unwrap();
        assert!(repo.ignore("ordinary").await.is_err());
        fs::remove_file(&ignore).unwrap();
        fs::hard_link(&target, &ignore).unwrap();
        assert!(repo.ignore("ordinary").await.is_err());
        assert_eq!(fs::read_to_string(target).unwrap(), "untouched");
    }
}
