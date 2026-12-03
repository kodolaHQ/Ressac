#!/bin/zsh
# finish.sh <run-id>: on the maintainer's Mac, takes the CI build (the release workflow's run) to a publishable state:
# downloads its artifact, decrypts it, checks it, builds the signed MAR and update.xml, moves the DMG to dist/, then
# deletes the run's artifacts. Run through scripts/env.sh (`pnpm run release:finish <run-id>`), then trial it and publish.
#
# The artifact contract with the workflow (one place, keep the workflow in step):
#   artifact name:  ressac-signed-<version>          (<version> = package.json's)
#   its one file:   ressac-signed.enc = encrypt_release <configs/release/recipient.pem> ressac-signed.enc \
#                       Ressac-<version>.dmg Ressac.app.tar        (scripts/release-crypt.sh)
#   Ressac.app.tar: `tar -C <dir> -cf Ressac.app.tar Ressac.app`  (the signed, stapled app)
#
# The encryption has no authenticity (anyone with the public certificate can encrypt): the codesign, stapler and spctl
# checks below are the real guard and are never skippable outside a test. Test hooks (dry runs only, like publish.sh):
# RESSAC_FINISH_FROM=<dir> takes an already downloaded artifact dir and never calls gh; RESSAC_FINISH_SKIP_APPLE=1 skips
# the Apple checks and counts only with RESSAC_FINISH_FROM. RESSAC_RELEASE_KEY replaces the private key's path.
set -euo pipefail
[[ -n ${RESSAC_FINISH_FROM:-} ]] || unset RESSAC_FINISH_SKIP_APPLE
cd "$(dirname "$0")/.."
source scripts/package-env.sh
source scripts/release-crypt.sh
fail() { print -u2 -- "finish: $*"; exit 1 }

repo=kodolaHQ/Ressac
name=ressac-signed-$version
key=${RESSAC_RELEASE_KEY:-$HOME/.config/ressac/release-decrypt.key}
dist=$app_dir/dist
read_update_key
[[ -n $update_key ]] || fail "RESSAC_UPDATE_KEY is empty: it must be the key the release was built with"
run_id=${1:-}
[[ -n ${RESSAC_FINISH_FROM:-} || -n $run_id ]] || { print -u2 -- "usage: finish.sh <run-id>"; exit 2 }
[[ -f $key ]] || fail "no private key at $key (scripts/release-key.sh makes it)"

# A stale file from an earlier run must not outlive a failed one (publish would pair it with the new DMG).
mkdir -p $dist
rm -f $dist/Ressac-$version.dmg $dist/Ressac-$version.mar $dist/update.xml

tmp=$(mktemp -d)
trap 'rm -rf $tmp' EXIT
if [[ -n ${RESSAC_FINISH_FROM:-} ]]; then
  from=${RESSAC_FINISH_FROM:A}
else
  step "Downloading $name from run $run_id"
  artifact_ids=($(gh api repos/$repo/actions/runs/$run_id/artifacts --jq ".artifacts[] | select(.name == \"$name\") | .id"))
  (( ${#artifact_ids} )) || fail "run $run_id has no artifact $name (wrong run, wrong version, or already deleted)"
  gh run download $run_id -R $repo -n $name -D $tmp/download
  from=$tmp/download
fi
[[ -f $from/ressac-signed.enc ]] || fail "no ressac-signed.enc in $from"

step "Decrypting"
mkdir $tmp/out
decrypt_release $key $from/ressac-signed.enc $tmp/out || fail "could not decrypt the artifact"
dmg=$tmp/out/Ressac-$version.dmg
[[ -f $dmg && -f $tmp/out/Ressac.app.tar ]] || fail "the artifact does not hold Ressac-$version.dmg and Ressac.app.tar"
mkdir $tmp/app
tar -xf $tmp/out/Ressac.app.tar -C $tmp/app || fail "Ressac.app.tar does not unpack"
signed=$tmp/app/Ressac.app
[[ -d $signed ]] || fail "Ressac.app.tar holds no Ressac.app"

step "Checking"
built=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' $signed/Contents/Info.plist 2>/dev/null || true)
[[ $built == $version ]] || fail "the app is version '$built', package.json says $version"
grep -qF "/updates/$update_key/" $signed/Contents/Resources/distribution/policies.json 2>/dev/null \
  || fail "the app's update feed is not under RESSAC_UPDATE_KEY: it was built with another key (or none)"
if [[ -z ${RESSAC_FINISH_SKIP_APPLE:-} ]]; then
  codesign --verify --deep --strict $signed || fail "the app's signature does not verify"
  xcrun stapler validate $dmg || fail "the DMG is not notarized"
  spctl -a -t open --context context:primary-signature $dmg || fail "Gatekeeper rejects the DMG"
fi

scripts/mar.sh $signed
[[ -f $dist/Ressac-$version.mar && -f $dist/update.xml ]] || fail "mar.sh built no update archive (MAR key or RESSAC_UPDATE_KEY missing?)"
mv $dmg $dist/Ressac-$version.dmg

# Last: only a build that passed every check is allowed to take its artifacts away.
if [[ -z ${RESSAC_FINISH_FROM:-} ]]; then
  for id in $artifact_ids; do gh api -X DELETE repos/$repo/actions/artifacts/$id >/dev/null; done
fi
step "Ressac $version is ready in dist/. Next:"
print -r -- "  1. Trial it in a VM, A to B (update from the previous build, then a fresh install)."
print -r -- "  2. pnpm run release:publish"
