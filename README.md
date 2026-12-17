# Gitroom

Gitroom is a local-first Git repository manager for GitHub and Bitbucket Cloud. Angular provides the desktop UI, and a small Rust service runs Git locally. GitHub uses your existing GitHub CLI session. Bitbucket Cloud uses a scoped API token for browsing and creating repositories.

[![Gitroom demo: checking and bringing in work, staging a folder, line diffs, an image before and after, committing, the history graph, parking a repo, and the five phosphor colors](docs/video/gitroom-demo.webp)](docs/video/gitroom-demo.mp4)

[Watch the full demo in 1920 × 1200 (MP4, 1 min 32 s).](docs/video/gitroom-demo.mp4) It is recorded against throwaway repos by [`scripts/demo-video`](scripts/demo-video/record.mjs), so it can be re-recorded after the interface changes.

![Gitroom's home screen: local repos with their branch, save state, and Check, Bring in, Send, and Park commands](docs/screenshots/home.webp)

## What it manages

- Scans configured local workspace roots for repositories (two directory levels deep).
- Shows branch, clean/dirty state, changed-file count, and how far each branch is ahead of or behind its upstream.
- Stages files or whole folders, commits, and commits-and-pushes from a dedicated repo view.
- Shows line diffs for working changes and past commits, and before/after previews for images and PDFs.
- Draws branch history as a lane graph with merges, tags, and remote branches.
- Uses a CRT terminal interface: every action is a clickable `[command]`, built for the mouse. **Settings → Appearance** switches the phosphor between amber, green, cyan, magenta, and white.
- Orders active local repositories by most recently opened and keeps parked repositories separate.
- Filters remote repositories from the left sidebar by owner, name, or description.
- Runs `git fetch`, fast-forward-only `git pull`, and `git push` without a shell.
- Switches between GitHub and Bitbucket Cloud without signing out of either.
- Lists and clones GitHub repos and Bitbucket workspace repos. You can also copy a Bitbucket repo by SSH or HTTPS URL without connecting the API.
- Creates private or public repositories (also internal on GitHub), optionally with an initial push from a local Git repository.

The API binds to `127.0.0.1` by default and rejects paths outside `GIT_MANAGER_ROOTS`. This is intended for a single-user desktop app, not a network-facing deployment.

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

1. In **Settings → Bitbucket**, enter your Atlassian email and a [scoped Bitbucket API token](https://support.atlassian.com/bitbucket-cloud/docs/create-an-api-token/). Grant `read:workspace:bitbucket` and `read:repository:bitbucket`. Add `admin:repository:bitbucket` to create repos. Gitroom uses secure platform storage where available; otherwise the token lasts only for the helper session. Signing out removes it from Gitroom, not from Atlassian.
2. Choose **Bitbucket** and a workspace in the sidebar. **Copy here** and **Send** use Git, not the sidebar token. Configure a Bitbucket SSH key (default) or choose HTTPS and [configure Git credentials](https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/). Do not put tokens in clone URLs. Switching providers does not change existing remotes.
3. To publish, enter a repo slug in the selected workspace. **Extra choices** lets you choose visibility, a project key (otherwise Bitbucket uses the oldest project), and a local Git folder without `origin`. Uncheck **Push current branch** to add the remote without pushing.

This integration targets `bitbucket.org`, not self-hosted Bitbucket Data Center. Use the local helper only on a trusted loopback address.

## Run in development

From the repo root:

```bash
./scripts/dev.sh
```

That starts the Rust helper and the page together. Open the URL it prints (http://127.0.0.1:4200, or 4317 if 4200 is busy). Press Ctrl+C in that terminal to stop both. Quit the desktop app before running the development server; each starts its own helper on `127.0.0.1:8787`.

If `GIT_MANAGER_ROOTS` is unset, Gitroom looks in `Developer`, `Projects`, `repos`, `src`, `code`, and `Documents` under your home folder. Locked system folders such as Trash are skipped. Set `GIT_MANAGER_BIND` to change the listen address.

Gitroom includes a Model Context Protocol server at `mcp/server.mjs`. It speaks MCP over standard input and output, so any client can run it. See `mcp/README.md`. Settings in the app has the same steps.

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
| Branches and history | `GET /api/local-repos/branches`, `POST /api/local-repos/branch`, `GET /api/local-repos/history`, `GET /api/local-repos/tree` |
| Changes and commits | `GET /api/local-repos/changes`, `POST /api/local-repos/stage`, `POST /api/local-repos/unstage`, `POST /api/local-repos/commit`, `GET /api/local-repos/commit` (a commit's files) |
| Diffs and previews | `GET /api/local-repos/diff`, `GET /api/local-repos/blob` (image or PDF bytes at a revision) |
| Remote repos | `GET /api/remote-repos`, `POST /api/remote-repos` (GitHub by default). For Bitbucket list with `?provider=bitbucket&workspace=slug`; create with `provider: "bitbucket"`, `name: "workspace/repo"` and `visibility: "private"` or `"public"`. |

Every path must sit inside `GIT_MANAGER_ROOTS`. The JSON boundary keeps the Rust service replaceable by an Xcode-hosted process or a Swift bridge without coupling the Angular UI to shell commands.
