#!/bin/zsh
# Regenerates background.tiff (the DMG window background) from background.html with headless Chrome:
# a 700×432 PNG and a 1400×864 one, combined into one HiDPI TIFF so Finder picks the sharp one on Retina.
# The fonts come from the repo (src/browser/base/content/ressac/fonts): nothing is fetched, the render is offline.
set -euo pipefail
cd "$(dirname "$0")"
chrome=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
[[ -x $chrome ]] || { print -u2 -- "render.sh: no Chrome at $chrome (set CHROME)"; exit 1 }
tmp=$(mktemp -d)
trap 'rm -rf $tmp' EXIT
for scale in 1 2; do
  # --allow-file-access-from-files: the page loads its fonts from file:// paths.
  $chrome --headless --disable-gpu --hide-scrollbars --allow-file-access-from-files --user-data-dir=$tmp/profile \
    --window-size=700,432 --force-device-scale-factor=$scale --virtual-time-budget=3000 \
    --screenshot=$tmp/bg-$scale.png "file://$PWD/background.html" 2>/dev/null
done
# 144 dpi makes the 2x image the Retina representation of the same 700×432 points (-cathidpicheck resets it to 72).
sips -s dpiWidth 144 -s dpiHeight 144 $tmp/bg-2.png >/dev/null
tiffutil -cat $tmp/bg-1.png $tmp/bg-2.png -out $tmp/bg.tiff
tiffutil -lzw $tmp/bg.tiff -out background.tiff
