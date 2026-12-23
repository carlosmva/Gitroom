# Gitroom

Gitroom is a local-first Git desktop app for GitHub and Bitbucket Cloud. See which projects need attention, review diffs, resolve conflicts and track open pull requests without leaving the repo view. The terminal-style controls are buttons. Git runs on your machine.

[![Gitroom demo: local-first Git workflow in a 90s CRT interface](docs/video/gitroom-demo-thumbnail.webp)](docs/video/gitroom-demo.mp4)

[Watch the full demo in 1920 × 1200 (MP4, 1 min 32 s).](docs/video/gitroom-demo.mp4) It is recorded against throwaway repos by [`scripts/demo-video`](scripts/demo-video/record.mjs), so it can be re-recorded after the interface changes.

![Gitroom’s home screen with local branches and working tree status](docs/screenshots/home.webp)

## First run

Install Git, open Gitroom and choose the folder that holds your projects. No sign-in is needed to review local changes. Click a repo or press Enter on its name. Press Esc outside a field to go back.

**Clean** means there are no uncommitted changes. It doesn't mean the remote is up to date. **Check** fetches remote updates, **Bring in** pulls only when Git can fast-forward, and **Send** pushes commits, never loose edits.

## What it manages

- Scans the selected folder and up to four levels of subfolders for repositories.
- Shows branch, clean/dirty state, changed-file count, and how far each branch is ahead of or behind its upstream.
- Stages files or whole folders, commits, and commits-and-pushes from a dedicated repo view.
- Shows line diffs for working changes and past commits, and before/after previews for images and PDFs.
- Draws branch history as a lane graph with merges, tags, and remote branches.
- In **Settings → Appearance**, choose a Silver, Warm white or Black frame. Gitroom remembers the frame separately from the screen phosphor.
- Drag the top frame to move the desktop window. The menu button below the screen opens Appearance or closes Settings from any section. The other controls adjust brightness, cycle phosphor colors, boost brightness and reset the display. The power button puts the display in standby without closing your repo. Press it again or use Esc to wake it.
- Orders active local repositories by most recently opened and keeps parked repositories separate.
- Filters remote repositories from the left sidebar by owner, name, or description.
- Runs `git fetch`, fast-forward-only `git pull`, and `git push` without a shell.
- Switches between GitHub and Bitbucket Cloud without signing out of either.
- Lists and clones GitHub repos and Bitbucket workspace repos. You can also copy a Bitbucket repo by SSH or HTTPS URL without connecting the API.
- Creates private or public repositories (also internal on GitHub), optionally with an initial push from a local Git repository.

The API binds to `127.0.0.1` by default. `GIT_MANAGER_ROOTS` sets the initial folders. Selecting a new folder in the app or via MCP adds it to the helper’s allowed roots for this session. This is a single-user desktop app, not a network service.

## Working with a repo

- **Changes:** On Windows or Mac, right-click a file or folder, press Shift+F10 on its row, or choose its **…** button. **Add to .gitignore** adds an exact rule to the root `.gitignore`; a folder rule covers its descendants. Files stay on disk, staging is unchanged, and tracked changes still appear. Review and commit `.gitignore` to share the rule.
- **Branches:** Use the branch picker to switch and **Branches…** to create, rename, merge, or safely delete a local branch. If switching would overwrite edits, choose **Stash and switch** to save them without applying them to the destination branch, or **Cancel** to stay put.
- **Stashes:** Save staged, unstaged, and untracked changes without a commit. Switch back to the branch where the changes belong, then use **Apply** to restore them, including staging. Applying keeps the stash; delete it separately once you no longer need it.
- **Conflicts:** Open a file marked `!`. Choose **Use ours** (Git stage 2) or **Use theirs** (stage 3) to replace the entire file and stage it. A deleted side removes the file. During rebase, ours is the rebased history so far, theirs is the commit being replayed. To combine both versions, edit the file in your editor, remove the conflict markers and choose **Mark resolved**. Bulk staging skips conflicts. Review the staged result, then continue the merge, rebase or cherry-pick with Git's prepared message.
- **Pull requests:** The tab reads open PRs from the repo’s `origin`, independently of the sidebar provider. Filter by number, title, author or branch. Use **Refresh PRs** to update or follow a link to review on the provider. The tracker doesn't create or merge PRs.

## How Astra 6.3 is used

Astra 6.3 was used as a coding assistant for this release: to trace how Git status reaches the dashboard, separate uncommitted changes from commits ready to push, and implement the file menu, conflict workflow and PR tracker. It isn't bundled with Gitroom. The Angular UI calls a local Rust helper, not a model, to run Git.

For optional AI-assisted repo checks, connect an MCP client to the [Gitroom MCP server](mcp/README.md). You choose the model in that client. The setup guide includes a read-only example and explains which data can leave your machine.

## Screenshots

The screenshots show the complete desktop surface, including the monitor bezel, title bar, and repository workspace.

**Changes.** Stage files or folders with the checkboxes, read the diff, write the message, then Commit or Commit & send.

![Changes tab: the complete CRT monitor frame around the file tree with staged files, an image shown before and after, and the commit box](docs/screenshots/changes.webp)

**History.** Each commit's files open as a tree; clicking one shows what that commit changed.

![History tab: the complete CRT monitor frame around branch lanes, a commit's right-click menu, its changed files, and the diff](docs/screenshots/history.webp)

## Requirements

- Rust toolchain (`cargo`, Rust 1.94+ recommended)
- Node.js 20.19+ or 22.12+
- Git
- For GitHub only: install GitHub CLI (`gh`) and run `gh auth login` or sign in from Settings.

### Bitbucket Cloud

1. In **Settings → Bitbucket**, enter your Atlassian email and a [scoped Bitbucket API token](https://support.atlassian.com/bitbucket-cloud/docs/create-an-api-token/). Grant `read:workspace:bitbucket` and `read:repository:bitbucket`. Add `read:pullrequest:bitbucket` for the PR tracker and `admin:repository:bitbucket` to create repos. Gitroom uses secure platform storage where available; otherwise the token lasts only for the helper session. Signing out removes it from Gitroom, not from Atlassian.
2. Choose **Bitbucket** and a workspace in the sidebar. **Copy here** and **Send** use Git, not the sidebar token. Configure a Bitbucket SSH key (default) or choose HTTPS and [configure Git credentials](https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/). Do not put tokens in clone URLs. Switching providers does not change existing remotes.
3. To publish, enter a repo slug in the selected workspace. **Extra choices** lets you choose visibility, a project key (otherwise Bitbucket uses the oldest project), and a local Git folder without `origin`. Uncheck **Push current branch** to add the remote without pushing.

This integration targets `bitbucket.org`, not self-hosted Bitbucket Data Center. Use the local helper only on a trusted loopback address.

## Run in development

From the repo root:

```bash
npm ci --prefix frontend
./scripts/dev.sh
```

That starts the Rust helper and the page together. Open the URL it prints (http://127.0.0.1:4200, or 4317 if 4200 is busy). Press Ctrl+C in that terminal to stop both. Quit the desktop app before running the development server; each starts its own helper on `127.0.0.1:8787`.

If `GIT_MANAGER_ROOTS` is unset, Gitroom looks in `Developer`, `Projects`, `repos`, `src`, `code`, and `Documents` under your home folder. Locked system folders such as Trash are skipped. Set `GIT_MANAGER_BIND` to change the listen address.

## Build a self-contained web surface

```bash
scripts/build-web.sh
GIT_MANAGER_WEB_DIST="$PWD/frontend/dist/git-repo-manager-ui/browser" backend/target/release/git-repo-manager
```

When `GIT_MANAGER_WEB_DIST` points at an Angular build, Rust serves the UI and API from one local process. `scripts/run.sh` starts that mode after checking the required commands.

## Desktop build with Tauri

The repository includes a Tauri 2 desktop shell in [`desktop/`](desktop/). It packages the Angular build and launches the Rust API as a local sidecar:

```bash
cd desktop
npm install
npm run dev        # Tauri desktop development window
npm run build:app  # unsigned .app for this Mac
npm run release    # universal DMG, Developer ID signed and notarized
```

Gitroom ships outside the Mac App Store. See [`desktop/README.md`](desktop/README.md#release-for-direct-download) for the one-time signing and notarization setup.

### Windows installer

On Windows, install Rust, Node.js, Git, and the WebView2 runtime. From `desktop/`, run:

```powershell
npm install
npm run build:windows
```

This creates a per-user NSIS installer (`.exe`) and an MSI installer under `desktop/src-tauri/target/<target-triple>/release/bundle/`.
Use `npm run build:windows:nsis` or `npm run build:windows:msi` to produce only one format.

## API shape

The UI talks to the Rust helper over a small JSON API on `127.0.0.1:8787`:

| Area | Endpoints |
|---|---|
| App | `GET /api/config`, `GET /api/health` (reports `api`, the version the UI checks) |
| GitHub sign-in | `GET /api/auth`, `POST /api/auth/login`, `POST /api/auth/open`, `POST /api/auth/logout` |
| Bitbucket Cloud account and workspaces | `GET /api/auth/bitbucket`, `POST /api/auth/bitbucket` (email and token), `POST /api/auth/bitbucket/logout` (JSON `{}`) |
| Repos | `GET /api/local-repos?root=…`, `POST /api/local-repos/clone`, `POST /api/local-repos/action` (fetch, pull, push) |
| Branches and history | `GET /api/local-repos/branches`, `POST /api/local-repos/branch` (optional `stash` after a blocked switch), `POST /api/local-repos/branch-action`, `GET /api/local-repos/history`, `GET /api/local-repos/tree` |
| Stashes | `GET /api/local-repos/stashes`, `POST /api/local-repos/stashes` (save, apply, delete) |
| Changes and commits | `GET /api/local-repos/changes`, `POST /api/local-repos/stage`, `POST /api/local-repos/unstage`, `POST /api/local-repos/commit`, `GET /api/local-repos/commit` (a commit's files) |
| File actions | `POST /api/local-repos/ignore` (`path`, `file`, optional `directory`), `/api/local-repos/resolve` (also `choice`: `ours`, `theirs`, `edited`), `/api/local-repos/continue` (`path`, `operation`) |
| Pull requests | `GET /api/local-repos/pull-requests?path=…` (open PRs for `origin`) |
| Diffs and previews | `GET /api/local-repos/diff`, `GET /api/local-repos/blob` (image or PDF bytes at a revision) |
| Remote repos | `GET /api/remote-repos`, `POST /api/remote-repos` (GitHub by default). For Bitbucket list with `?provider=bitbucket&workspace=slug`; create with `provider: "bitbucket"`, `name: "workspace/repo"` and `visibility: "private"` or `"public"`. |

Repository actions require a path inside a workspace known to the helper.
