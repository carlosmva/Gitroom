# Gitroom desktop shell

This is the Tauri 2 macOS frame around the existing Angular UI and Rust repository service.

## Development

From this directory:

```bash
npm install
npm run dev
```

The script compiles the Rust backend as a Tauri sidecar, starts Angular at `localhost:4200`, and launches the Tauri window. The Angular service uses its dev proxy during development.

## macOS build

```bash
npm run build:app
```

This produces a `.app` bundle. `npm run build` also creates a DMG when the local Apple signing/build environment is configured.

The sidecar must be compiled for the Tauri target triple and placed under `src-tauri/binaries/`; `scripts/prepare-sidecar.sh` does that automatically. Tauri's macOS bundle is Xcode-compatible: open the generated native project/artifacts from the Tauri build workflow in Xcode for signing, entitlements, archive, or notarization.

The macOS icon source is `src-tauri/icons/icon.svg`; regenerate platform assets with `npx tauri icon src-tauri/icons/icon.svg`.

## Xcode and signing

- Set the Apple team and signing identity in Xcode or your CI keychain.
- Keep the empty `Entitlements.plist` unsandboxed for development. App Sandbox distribution requires a security-scoped bookmark flow for user-selected workspace roots.
- Change `identifier` in `src-tauri/tauri.conf.json` before shipping.
- Build both `aarch64-apple-darwin` and `x86_64-apple-darwin` sidecars for a universal release, then run Tauri's universal bundle workflow.

The desktop frame does not store GitHub tokens. The sidecar continues to call the user's installed `git` and `gh` binaries and reads the existing `gh auth` session.
