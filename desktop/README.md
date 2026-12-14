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

This produces an unsigned `.app` for your own Mac. `scripts/prepare-sidecar.sh` compiles the Rust backend for the target triple and places it under `src-tauri/binaries/`; pass `--target universal-apple-darwin` to build both Mac architectures and merge them.

The macOS icon source is `src-tauri/icons/icon.svg`; regenerate platform assets with `npx tauri icon src-tauri/icons/icon.svg`.

## Release for direct download

Gitroom ships outside the Mac App Store as a universal DMG signed with a Developer ID and notarized by Apple, so it opens without Gatekeeper warnings. The bundle identifier is `com.northeasternsoftware.gitroom`.

One-time setup:

1. Create a **Developer ID Application** certificate at developer.apple.com → Certificates (only the Account Holder can) and open the downloaded `.cer` to install it.
2. Create an app-specific password at account.apple.com, then store notarization credentials in your Keychain:

   ```bash
   xcrun notarytool store-credentials gitroom --apple-id <you@example.com> --team-id <TEAMID>
   ```

3. Install both Rust targets: `rustup target add aarch64-apple-darwin x86_64-apple-darwin`.

Each release:

```bash
npm run release        # build, sign, notarize, staple, and check with Gatekeeper
npm run release:check  # same build, ad-hoc signed and not notarized, to test the pipeline
```

The DMG lands in `src-tauri/target/universal-apple-darwin/release/bundle/dmg/`. Publish it with `gh release create v1.0.0 <path-to-dmg>`.

No Apple secret is read from the environment or stored in the repo: the script finds the certificate in your keychain and `notarytool` reads the Keychain profile. `.gitignore` blocks certificates, keys, and provisioning profiles.

The app is not sandboxed (`Entitlements.plist` is empty), which is why it ships outside the App Store: the backend runs your installed Git and reads the folders you point it at. GitHub uses the optional `gh` CLI’s existing session. Bitbucket Cloud stores its API token in macOS Keychain. Git transfers use your configured SSH key or HTTPS credential helper.
