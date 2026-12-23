# Gitroom desktop shell

This is the Tauri 2 desktop shell around the existing Angular UI and Rust repository service.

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

## Windows installer

On Windows, install Rust, Node.js, Git, and the WebView2 runtime. From this directory:

```powershell
npm install
npm run build:windows
```

The command builds the Windows Rust sidecar and produces both a per-user NSIS installer (`.exe`) and an MSI installer under `src-tauri/target/<target-triple>/release/bundle/`.
Use `npm run build:windows:nsis` or `npm run build:windows:msi` to build only one format. The default WebView2 bootstrapper downloads WebView2 during installation when it is missing.

## Microsoft Store (MSIX)

Build the unsigned Store package with:

```powershell
npm run build:windows:msix
```

This creates `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/msix/Gitroom_1.4.0.0_x64.msix`. The package uses the same publisher identity and company metadata as Lenses Magnifier:

- Publisher: `CN=0BFC41EB-C76C-4084-AAE5-EE253FFACB27`
- Publisher display name: `Northeastern Software Services LLC`

Upload the `.msix` to the reserved Gitroom MSIX product in Partner Center. Do not sign it locally; Microsoft signs Store-distributed MSIX packages after certification. The `Identity Name` must match the value reserved for Gitroom in Partner Center; override it when needed:

```powershell
.\scripts\package-msix.ps1 -Version 1.4.0.0 -IdentityName NortheasternSoftwareServi.Gitroom
```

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

The DMG lands in `src-tauri/target/universal-apple-darwin/release/bundle/dmg/`. Publish the notarized build with `gh release create v1.4.0 <path-to-dmg>`.

No Apple secret is read from the environment or stored in the repo: the script finds the certificate in your keychain and `notarytool` reads the Keychain profile. `.gitignore` blocks certificates, keys, and provisioning profiles.

The app is not sandboxed (`Entitlements.plist` is empty), which is why it ships outside the Mac App Store: the backend runs your installed Git and reads the folders you point it at. GitHub uses the optional `gh` CLI’s existing session. Bitbucket Cloud uses secure platform storage where available; otherwise the token lasts only for the helper session. Git transfers use your configured SSH key or HTTPS credential helper.
