# Xcode and Tauri integration

Gitroom now has a Tauri 2 macOS shell in [`../desktop`](../desktop). Tauri owns the native window and bundles the Angular assets; the existing Rust service is compiled as a sidecar and remains the single repository-operation boundary.

## Build flow

```bash
cd ../desktop
npm install
npm run build:app
```

The build script:

1. Compiles `backend/` for `TAURI_ENV_TARGET_TRIPLE`.
2. Copies the executable to `desktop/src-tauri/binaries/git-repo-manager-<target>`.
3. Builds Angular production assets.
4. Lets Tauri package the `.app` bundle.

The sidecar listens on `127.0.0.1:8787`; the Tauri Angular service uses that API base only inside the Tauri host. Browser development keeps using the Angular proxy.

## Xcode and signing

Use the generated macOS artifacts from the Tauri build workflow for Apple signing, archive, and notarization. Set the team and signing identity in the local Xcode/CI environment, and change `identifier` in `desktop/src-tauri/tauri.conf.json` before shipping.

For a universal release, prepare both `aarch64-apple-darwin` and `x86_64-apple-darwin` sidecars before packaging.
