#!/usr/bin/env bash
# Builds Gitroom for direct download (outside the Mac App Store): a universal app signed with your
# Developer ID, inside a DMG that is signed, notarized by Apple, and stapled.
#
#   release-macos.sh             full release (needs the one-time setup below)
#   release-macos.sh --unsigned  ad-hoc signed build, no notarization; checks the pipeline only
#
# One-time setup:
#   1. Install a "Developer ID Application" certificate (developer.apple.com, Account Holder only).
#   2. Store notarization credentials in your Keychain (an app-specific password from account.apple.com):
#        xcrun notarytool store-credentials gitroom --apple-id <you@example.com> --team-id <TEAMID>
#   Override the identity with APPLE_SIGNING_IDENTITY and the profile name with GITROOM_NOTARY_PROFILE.
#
# No Apple secret is read from the environment or written to the repo: notarytool reads the Keychain profile.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="universal-apple-darwin"
NOTARY_PROFILE="${GITROOM_NOTARY_PROFILE:-gitroom}"
UNSIGNED=0

case "${1:-}" in
  "") ;;
  --unsigned) UNSIGNED=1 ;;
  -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
  *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
esac

fail() {
  echo "error: $*" >&2
  exit 1
}

for triple in aarch64-apple-darwin x86_64-apple-darwin; do
  rustup target list --installed | grep -qx "$triple" || fail "Rust target $triple is missing. Run: rustup target add $triple"
done

if [[ "$UNSIGNED" == 1 ]]; then
  IDENTITY="-"
else
  IDENTITY="${APPLE_SIGNING_IDENTITY:-$(security find-identity -v -p codesigning | awk -F'"' '/Developer ID Application/ { print $2; exit }')}"
  [[ -n "$IDENTITY" ]] || fail "No \"Developer ID Application\" certificate in your keychain. Create one at developer.apple.com > Certificates (Account Holder only), then open the downloaded .cer."
  xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null 2>&1 \
    || fail "No notarization credentials named \"$NOTARY_PROFILE\". Run: xcrun notarytool store-credentials $NOTARY_PROFILE --apple-id <you@example.com> --team-id <TEAMID>"
  echo "Signing as: $IDENTITY"
fi

cd "$ROOT"
./scripts/prepare-sidecar.sh --release --target "$TARGET"

# Tauri signs the app and the sidecar (hardened runtime). Its own notarization is skipped on purpose: the
# Apple credential variables are cleared so it cannot pick any up, and the DMG is notarized below instead.
env -u APPLE_ID -u APPLE_PASSWORD -u APPLE_TEAM_ID -u APPLE_API_KEY -u APPLE_API_ISSUER -u APPLE_API_KEY_PATH \
  APPLE_SIGNING_IDENTITY="$IDENTITY" npx tauri build --target "$TARGET" --bundles app,dmg

BUNDLE="$ROOT/src-tauri/target/$TARGET/release/bundle"
APP="$BUNDLE/macos/Gitroom.app"
VERSION="$(node -p "require('./src-tauri/tauri.conf.json').version")"
DMG="$BUNDLE/dmg/Gitroom_${VERSION}_universal.dmg"
[[ -d "$APP" && -f "$DMG" ]] || fail "Tauri did not produce the app and DMG under $BUNDLE"

echo "== Verifying signatures"
codesign --verify --deep --strict --verbose=2 "$APP"
lipo -archs "$APP/Contents/MacOS/gitroom"
lipo -archs "$APP/Contents/MacOS/git-repo-manager"

if [[ "$UNSIGNED" == 1 ]]; then
  echo "Unsigned pipeline check finished: $DMG"
  echo "This build is ad-hoc signed and not notarized; do not distribute it."
  exit 0
fi

echo "== Signing the DMG"
codesign --force --timestamp --sign "$IDENTITY" "$DMG"

echo "== Notarizing (this usually takes a few minutes)"
xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait
xcrun stapler staple "$DMG"
xcrun stapler staple "$APP"

echo "== Checking with Gatekeeper"
spctl --assess --type open --context context:primary-signature --verbose=2 "$DMG"
spctl --assess --type execute --verbose=2 "$APP"

echo
echo "Ready to ship: $DMG"
