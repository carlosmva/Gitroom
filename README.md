# Gitroom

Gitroom is a local-first Git repository manager: Angular provides the desktop-ready UI, and a small Rust service executes `git` and `gh` locally. GitHub credentials never enter the app; remote operations use the GitHub CLI's existing `gh auth` session.

![Gitroom's home screen: local repos with their branch and save state, the GitHub sidebar on the left](docs/screenshots/home.webp)

## What it manages

- Scans configured local workspace roots for repositories (two directory levels deep).
- Shows branch, clean/dirty state, changed-file count, and how far each branch is ahead of or behind GitHub.
- Stages files or whole folders, commits, and commits-and-pushes from a dedicated repo view.
- Shows line diffs for working changes and past commits, and before/after previews for images and PDFs.
- Draws branch history as a lane graph with merges, tags, and remote branches.
- Runs `git fetch`, fast-forward-only `git pull`, and `git push` without a shell.
- Clones repositories with `gh repo clone`.
- Lists the authenticated user's GitHub repositories with `gh repo list`.
- Creates public, private, or internal GitHub repositories, optionally from a local source and with an initial push.

The API binds to `127.0.0.1` by default and rejects paths outside `GIT_MANAGER_ROOTS`. This is intended for a single-user Mac, not a network-facing deployment.

## Screenshots

**Changes.** Stage files or folders with the checkboxes, read the diff, write the message, then Commit or Commit & send.

![Changes tab: a folder tree of changed files with staging checkboxes, a line diff, and the commit box](docs/screenshots/changes.webp)

**History.** Each commit's files open as a tree; clicking one shows what that commit changed.

![History tab: branch lanes with merges, tags and remote branches above a commit's files and diff](docs/screenshots/history.webp)

**Previews.** Images and PDFs show the version before and after the change instead of "binary file".

![A changed logo shown side by side: 64 × 64 before, 256 × 256 after](docs/screenshots/preview.webp)

**Globe mode.** Hide the workspace and spin the globe; drag to turn it, double-click to reset.

![The workspace hidden, leaving the dotted globe and a hint bar](docs/screenshots/globe.webp)

## Requirements

- Rust toolchain (`cargo`, Rust 1.80+ recommended)
- Node.js 20.19+ or 22.12+
- Git
- GitHub CLI (`gh`)
- Authenticate once: `gh auth login`

## Run in development

From the repo root:

```bash
./scripts/dev.sh
```

That starts the Rust helper and the page together. Open the URL it prints (http://127.0.0.1:4200, or the next free port). The page proxies `/api` to `127.0.0.1:8787`.

If `GIT_MANAGER_ROOTS` is unset, Gitroom looks in `Developer`, `Projects`, `repos`, `src`, `code`, and `Documents` under your home folder. Locked macOS folders such as Trash are skipped. Set `GIT_MANAGER_BIND` to change the listen address.

Gitroom includes a Model Context Protocol server at `mcp/server.mjs`. It speaks MCP over standard input and output, so any client can run it. See `mcp/README.md`. Settings in the app has the same steps.

## Build a self-contained web surface

```bash
scripts/build-web.sh
GIT_MANAGER_WEB_DIST="$PWD/frontend/dist/git-repo-manager-ui/browser" backend/target/release/git-repo-manager
```

When `GIT_MANAGER_WEB_DIST` points at an Angular build, Rust serves the UI and API from one local process. `scripts/run.sh` starts that mode after checking the required commands.

## Desktop build with Tauri

The repository includes a Tauri 2 macOS shell in [`desktop/`](desktop/). It packages the Angular build and launches the Rust API as a local sidecar:

```bash
cd desktop
npm install
npm run dev        # Tauri desktop development window
npm run build:app  # signed-build-ready .app
```

The sidecar preparation script builds the backend for the active Apple target triple and copies it into the Tauri external-binary directory. See [`desktop/README.md`](desktop/README.md) for Xcode signing, entitlements, universal builds, and notarization.

## API shape

The UI talks to the Rust helper over a small JSON API on `127.0.0.1:8787`:

| Area | Endpoints |
|---|---|
| App | `GET /api/config`, `GET /api/health` (reports `api`, the version the UI checks) |
| GitHub sign-in | `GET /api/auth`, `POST /api/auth/login`, `POST /api/auth/open`, `POST /api/auth/logout` |
| Repos | `GET /api/local-repos?root=…`, `POST /api/local-repos/clone`, `POST /api/local-repos/action` (fetch, pull, push) |
| Branches and history | `GET /api/local-repos/branches`, `POST /api/local-repos/branch`, `GET /api/local-repos/history`, `GET /api/local-repos/tree` |
| Changes and commits | `GET /api/local-repos/changes`, `POST /api/local-repos/stage`, `POST /api/local-repos/unstage`, `POST /api/local-repos/commit`, `GET /api/local-repos/commit` (a commit's files) |
| Diffs and previews | `GET /api/local-repos/diff`, `GET /api/local-repos/blob` (image or PDF bytes at a revision) |
| GitHub repos | `GET /api/remote-repos`, `POST /api/remote-repos` |

Every path must sit inside `GIT_MANAGER_ROOTS`. The JSON boundary keeps the Rust service replaceable by an Xcode-hosted process or a Swift bridge without coupling the Angular UI to shell commands.

## Xcode-ready packaging

Tauri generates the native macOS build artifacts consumed by Xcode while keeping the web UI and Rust service portable. Use the Tauri app bundle for normal development; use the generated native artifacts for Apple signing, archive, and notarization. See [`docs/xcode-integration.md`](docs/xcode-integration.md).
