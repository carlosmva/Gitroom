# Gitroom

Gitroom is a local-first Git repository manager: Angular provides the desktop-ready UI, and a small Rust service executes `git` and `gh` locally. GitHub credentials never enter the app; remote operations use the GitHub CLI's existing `gh auth` session.

## What it manages

- Scans configured local workspace roots for repositories (two directory levels deep).
- Shows branch, clean/dirty state, and changed-file count.
- Runs `git fetch`, fast-forward-only `git pull`, and `git push` without a shell.
- Clones repositories with `gh repo clone`.
- Lists the authenticated user's GitHub repositories with `gh repo list`.
- Creates public, private, or internal GitHub repositories, optionally from a local source and with an initial push.

The API binds to `127.0.0.1` by default and rejects paths outside `GIT_MANAGER_ROOTS`. This is intended for a single-user Mac, not a network-facing deployment.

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

The API intentionally stays small and stable for a future native host:

- `GET /api/config`
- `GET /api/health`
- `GET /api/auth`
- `GET /api/local-repos?root=/absolute/path`
- `POST /api/local-repos/clone`
- `POST /api/local-repos/action`
- `GET /api/remote-repos`
- `POST /api/remote-repos`

The JSON boundary makes the Rust service replaceable by an Xcode-hosted process or a Swift bridge later without coupling the Angular UI to shell commands.

## Xcode-ready packaging

Tauri generates the native macOS build artifacts consumed by Xcode while keeping the web UI and Rust service portable. Use the Tauri app bundle for normal development; use the generated native artifacts for Apple signing, archive, and notarization. See [`docs/xcode-integration.md`](docs/xcode-integration.md).
