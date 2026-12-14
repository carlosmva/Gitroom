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

## Signing and release

Gitroom ships outside the Mac App Store, signed with a Developer ID and notarized. `npm run release` in `desktop/` builds the universal app, signs it, notarizes and staples the DMG, and checks the result with Gatekeeper. See [`desktop/README.md`](../desktop/README.md#release-for-direct-download) for the one-time certificate and Keychain setup. The bundle identifier is `com.northeasternsoftware.gitroom`.
