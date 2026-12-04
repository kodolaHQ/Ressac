#!/bin/zsh
# Builds the friends' beta release on this Mac: dist/Ressac-<version>.dmg, .mar and update.xml. Run through
# scripts/env.sh (`pnpm run package`). The same three steps the release runs on separate machines: stage.sh (build
# and stage the app), sign.sh (sign, DMG, notarization), mar.sh (update archive).
set -euo pipefail
cd "$(dirname "$0")/.."
# Linux builds an AppImage instead (the release's Linux runner runs stage.sh, sign.sh and mar.sh itself).
[[ $(uname -s) == Linux ]] && exec zsh scripts/package-appimage.sh "$@"
source scripts/package-env.sh
# Checked before the build, not after it: a bad key must not cost a 40-minute build.
read_update_key
step "Packaging Ressac $version"
zsh scripts/stage.sh
zsh scripts/sign.sh
zsh scripts/mar.sh $app
step "Done: $app_dir/dist/Ressac-$version.dmg"
