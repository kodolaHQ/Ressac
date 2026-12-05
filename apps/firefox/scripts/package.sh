#!/bin/zsh
# Builds the friends' beta release on this Mac: dist/Ressac-<version>.dmg, .mar and update.xml. Run through
# scripts/env.sh (`pnpm run package`). The same three steps the release runs on separate machines: stage.sh (build
# and stage the app), sign.sh (sign, DMG, notarization), mar.sh (update archive).
set -euo pipefail
cd "$(dirname "$0")/.."
# By the system built for (SURFER_PLATFORM, else this machine's): Linux builds an AppImage, Windows (cross-built on
# Linux) a zip of the app. The release's Linux runner that builds the Mac app runs stage.sh, sign.sh and mar.sh itself.
source scripts/platform.sh
[[ $RESSAC_SYSTEM == Linux ]] && exec zsh scripts/package-appimage.sh "$@"
[[ $RESSAC_SYSTEM == Windows ]] && exec zsh scripts/package-windows.sh "$@"
source scripts/package-env.sh
# Checked before the build, not after it: a bad key must not cost a 40-minute build.
read_update_key
step "Packaging Ressac $version"
zsh scripts/stage.sh
zsh scripts/sign.sh
zsh scripts/mar.sh $app
step "Done: $app_dir/dist/Ressac-$version.dmg"
