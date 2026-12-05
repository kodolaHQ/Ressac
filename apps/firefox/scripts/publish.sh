#!/bin/zsh
# Uploads the release `package` built to R2 (updates.getressac.app), then to the GitHub release v<version> (the public download). Run through scripts/env.sh (`pnpm run release:publish`).
# Everything goes under updates/<RESSAC_UPDATE_KEY>/, the secret folder package wrote into the app: nothing has a public
# path. Testers get an expiring link (scripts/invite-link.mjs). Needs a one-time `npx wrangler login`. Test hooks: RESSAC_PUBLISH_DRY_RUN=1 prints the uploads instead of running them,
# RESSAC_PUBLISH_SKIP_APPLE=1 skips the notarization checks, RESSAC_PUBLISH_HOST replaces the public host for the "already published" check,
# RESSAC_PUBLISH_PLATFORM (Darwin or Linux) replaces this machine's system.
# On Linux it uploads the AppImage that package-appimage.sh built, the latest copy and its .zsync (the AppImage names it),
# then the latest's version: no update.xml, Firefox's updater never runs in an AppImage (scripts/package-appimage.sh).
# SURFER_PLATFORM=win32, as for package (the installer is built on Linux): only the GitHub release gets the installer
# package-windows.sh built. Nothing on R2 and no update key: Windows has no update feed yet (the alpha reinstalls).
set -euo pipefail
# The last three only count in a dry run: a variable left exported must never weaken a real publish.
[[ -n ${RESSAC_PUBLISH_DRY_RUN:-} ]] || unset RESSAC_PUBLISH_SKIP_APPLE RESSAC_PUBLISH_HOST RESSAC_PUBLISH_PLATFORM
cd "$(dirname "$0")/.."
app_dir=$PWD
objdist=$app_dir/engine/obj-aarch64-apple-darwin/dist
bucket=${RESSAC_R2_BUCKET:-ressac-update}
public=${RESSAC_PUBLISH_HOST:-https://updates.getressac.app}
wrangler=wrangler@4.153.0

fail() { print -u2 -- "publish: $*"; exit 1 }

windows=; [[ ${SURFER_PLATFORM:-} == win32 ]] && windows=1
key=${RESSAC_UPDATE_KEY:-}
if [[ -z $windows ]]; then
  [[ -n $key ]] || fail "RESSAC_UPDATE_KEY is empty: it must be the key the DMG was packaged with"
  [[ $key =~ '^[a-z0-9]{24,64}$' ]] || fail "RESSAC_UPDATE_KEY must be 24 to 64 lowercase letters or digits"
fi
prefix=updates/$key
version=$(node -p 'require("./package.json").version')
[[ -n $version ]] || fail "no version in package.json"
# patch: the release's own file under releases/<version>/, the one compared when the version is already up. live: what
# says which version is live (the feed on macOS, the latest AppImage's version file on Linux).
if [[ -n $windows ]]; then
  installer=$app_dir/dist/Ressac-$version-win64-setup.exe
  files=($installer)
elif [[ ${RESSAC_PUBLISH_PLATFORM:-$(uname -s)} == Linux ]]; then
  arch=$(uname -m)
  [[ $arch == arm64 ]] && arch=aarch64
  patch=$app_dir/dist/Ressac-$version-$arch.AppImage
  latest=Ressac-$arch.AppImage
  zsync=$app_dir/dist/$latest.zsync
  live_key=$prefix/linux/$latest.version
  files=($patch $zsync)
else
  dmg=$app_dir/dist/Ressac-$version.dmg
  patch=$app_dir/dist/Ressac-$version.mar
  xml=$app_dir/dist/update.xml
  live_key=$prefix/browser/Darwin_aarch64-gcc3/ressac/update.xml
  files=($dmg $patch $xml)
fi
for f in $files; do [[ -f $f ]] || fail "$f is missing, run package first"; done
if [[ -n ${xml:-} ]]; then
  grep -qF "displayVersion=\"$version\"" $xml || fail "dist/update.xml is not for $version, run package again"
  grep -qF "/$prefix/releases/$version/" $xml || fail "dist/update.xml was packaged with another RESSAC_UPDATE_KEY"
elif [[ -n ${zsync:-} ]]; then
  # The .zsync's own update information is inside the AppImage: it must be this key's folder.
  grep -qaF "zsync|https://updates.getressac.app/$prefix/linux/$latest.zsync" $patch || fail "the AppImage was packaged with another RESSAC_UPDATE_KEY"
  # The .zsync has no version in its name: it must describe this AppImage (its SHA-1), not a later package run's.
  grep -qaxF "SHA-1: $(sha1sum < $patch | cut -c1-40)" $zsync || fail "dist/${zsync:t} is not this AppImage's, run package again"
fi
# Entries are newest first: the first version in the file is the top entry.
notes=$(grep -m1 -oE 'version: "[^"]+"' shared/release-notes.ts || true)
[[ $notes == "version: \"$version\"" ]] || fail "the top entry of shared/release-notes.ts is not $version"
# The GitHub release's notes, English and French: checked before anything is uploaded.
release_notes=$(node scripts/github-notes.ts) && [[ -n $release_notes ]] || fail "no GitHub release notes (scripts/github-notes.ts)"
if [[ -n ${dmg:-} && -z ${RESSAC_PUBLISH_SKIP_APPLE:-} ]]; then
  xcrun stapler validate $dmg || fail "the DMG is not notarized (package with RESSAC_SIGN_IDENTITY and RESSAC_NOTARY_PROFILE)"
  spctl -a -t open --context context:primary-signature $dmg || fail "Gatekeeper rejects the DMG"
fi
# Either cert: the main key (dep1.der) or the offline backup (dep2.der), as the updater accepts.
certs=$app_dir/src/toolkit/mozapps/update/updater
[[ -z ${dmg:-} ]] || { DYLD_LIBRARY_PATH=$objdist/bin $objdist/bin/signmar -D $certs/dep1.der -v $patch 2>/dev/null \
  || DYLD_LIBRARY_PATH=$objdist/bin $objdist/bin/signmar -D $certs/dep2.der -v $patch } \
  || fail "the MAR is not signed by our key"
# R2 (the update feeds): macOS and Linux only.
if [[ -z $windows ]]; then
  # A published version is never rewritten: a 404 goes on, the same MAR already there is a retry after a failed upload
  # (the MAR names the build, so the DMG is not compared), anything else (another MAR, no network) stops.
  remote=$(mktemp)
  trap 'rm -f $remote' EXIT
  url=$public/$prefix/releases/$version/${patch:t}
  # Whole file read (the AppImage is hundreds of MB): a dead network or a stalled transfer still stops it, a slow one finishes.
  code=$(curl --connect-timeout 30 -y 30 -Y 1000 -s -o $remote -w '%{http_code}' "$url?t=$(date +%s)" || true)
  if [[ $code == 200 ]]; then
    cmp -s $remote $patch || fail "$version is already published with another ${patch:e:u} ($url): bump the version"
    print -r -- "$version is already up with this same ${patch:e:u}: resuming the upload"
  elif [[ $code != 404 ]]; then
    fail "cannot tell whether $version is already published (HTTP $code on $url)"
  fi
  # Never backwards: the live version must not be newer (testers would all download the older build, which Firefox
  # accepts since the MAR only names the engine's version, and AppImageUpdate since it only compares the files). Nothing
  # live yet goes on; no answer stops.
  live=$(mktemp)
  trap 'rm -f $remote $live' EXIT
  feed=$public/$live_key
  code=$(curl --max-time 30 -s -o $live -w '%{http_code}' "$feed?t=$(date +%s)" || true)
  if [[ $code == 200 ]]; then
    if [[ -n ${xml:-} ]]; then current=$(grep -m1 -oE 'displayVersion="[^"]+"' $live | cut -d'"' -f2 || true)
    else current=$(grep -xE '[0-9]+\.[0-9]+\.[0-9]+' $live || true); fi
    [[ -n $current ]] || fail "the live ${live_key:t} has no version ($feed)"
    newest=$(printf '%s\n%s\n' $current $version | sort -V | tail -1)
    [[ $newest == $version ]] || fail "$current is live, newer than $version: bump the version"
  elif [[ $code != 404 ]]; then
    fail "cannot read the live ${live_key:t} (HTTP $code on $feed)"
  fi

  put() {
    local key=$1; shift
    local cmd=(r2 object put "$bucket/$key" --remote "$@")
    if [[ -n ${RESSAC_PUBLISH_DRY_RUN:-} ]]; then print -r -- "wrangler $cmd"; else npx --yes $wrangler $cmd; fi
  }
  put $prefix/releases/$version/${patch:t} --file $patch --content-type application/octet-stream
  if [[ -n ${dmg:-} ]]; then
    put $prefix/releases/$version/Ressac-$version.dmg --file $dmg --content-type application/x-apple-diskimage
    # The latest DMG (Réglages › À propos, invite links). Cloudflare caches .dmg by default: it must move within minutes.
    put $prefix/Ressac.dmg --file $dmg --content-type application/x-apple-diskimage --cache-control "public, max-age=300"
    # Last: update.xml then never points at a file not uploaded yet.
    put $live_key --file $xml --content-type text/xml --cache-control no-cache
  else
    # The latest AppImage (invite links) and its .zsync, which the AppImage names (AppImageUpdate, Gear Lever): the .zsync
    # describes the latest file, so that file goes first and both move within minutes. Then the version now live.
    put $prefix/linux/$latest --file $patch --content-type application/octet-stream --cache-control "public, max-age=300"
    put $prefix/linux/$latest.zsync --file $zsync --content-type application/octet-stream --cache-control "public, max-age=300"
    print -r -- $version > $live
    put $live_key --file $live --content-type text/plain --cache-control no-cache
  fi
fi
# Tag the commit that set this version (not HEAD, which may be later), so GitHub lists every published release.
if [[ -z ${RESSAC_PUBLISH_DRY_RUN:-} ]]; then
  release=$(git log --reverse --format=%H -S"\"version\": \"$version\"" -- package.json | head -1)
  if [[ -z $release ]]; then print -r -- "warning: no commit sets version $version, not tagged"
  else git rev-parse -q --verify "refs/tags/v$version" >/dev/null || git tag "v$version" $release
    git push -q origin "v$version" || print -r -- "warning: tag v$version not pushed"; fi
fi
# The public download (README's link): the GitHub release v<version>, with this system's file. The first system to
# publish creates it with the version's notes, the other adds its file. A failure leaves R2 published: rerun or upload by hand.
asset=${dmg:-${installer:-$patch}}
if [[ -n ${RESSAC_PUBLISH_DRY_RUN:-} ]]; then
  print -r -- "gh release v$version ${asset:t}"
elif gh release view "v$version" >/dev/null 2>&1; then
  gh release upload "v$version" $asset --clobber || print -r -- "warning: ${asset:t} not added to the GitHub release v$version"
else
  # The other system may have created it meanwhile: then its upload adds this file.
  gh release create "v$version" $asset --verify-tag --title "Ressac $version" --notes "$release_notes" \
    || gh release upload "v$version" $asset --clobber || print -r -- "warning: ${asset:t} not on a GitHub release v$version"
fi
if [[ -n $windows ]]; then print -r -- "==> Ressac $version: ${asset:t} is on the GitHub release v$version."; exit 0; fi
# Older releases only take room: the feed points at the newest MAR alone. A failed prune never fails the release.
scripts/prune-releases.sh || print -r -- "warning: old releases not pruned (scripts/prune-releases.sh)"
print -r -- "==> Ressac $version published. A tester's download link: pnpm run release:invite${arch:+ -- 7 $arch}"
