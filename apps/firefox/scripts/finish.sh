#!/bin/zsh
# finish.sh <run-id>: on the maintainer's Mac, takes the CI build (the release workflow's run) to a publishable state:
# downloads its artifact, decrypts it, checks it, builds the signed MAR and update.xml, moves the DMG to dist/, then
# deletes the run's artifacts. Run through scripts/env.sh (`pnpm run release:finish <run-id>`), then trial it and publish.
#
# The artifact contract with the workflow (one place, keep the workflow in step):
#   artifact name:  ressac-signed-<version>          (<version> = package.json's)
#   its one file:   ressac-signed.enc = encrypt_release <configs/release/recipient.pem> ressac-signed.enc \
#                       Ressac-<version>.dmg                (scripts/release-crypt.sh; the DMG alone, no separate app)
# The app the MAR is built from is the one inside the validated DMG, so it cannot differ from what is notarized.
#
# The encryption has no authenticity (anyone with the public certificate can encrypt): the codesign, stapler and spctl
# checks below are the real guard (the DMG is notarized, its app is signed by our Team ID, taken from
# RESSAC_SIGN_IDENTITY) and are never skippable outside a test. Test hooks (dry runs only, like publish.sh):
# RESSAC_FINISH_FROM=<dir> takes an already downloaded artifact dir and never calls gh (nor checks the run);
# RESSAC_FINISH_SKIP_APPLE=1 skips the Apple checks and counts only with RESSAC_FINISH_FROM. RESSAC_RELEASE_KEY replaces
# the private key's path.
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

# Only a successful release run of v<version> from main gets a MAR. RESSAC_FINISH_ALLOW_CI=1 also takes a -ci test run,
# another branch, or the temporary release-ci-test.yml wrapper (its runs are titled after their commit).
if [[ -z ${RESSAC_FINISH_FROM:-} ]]; then
  meta=$(gh api repos/$repo/actions/runs/$run_id --jq '[.path, .head_branch, .display_title, .conclusion] | @tsv') \
    || fail "could not read run $run_id"
  IFS=$'\t' read -r wf branch title conclusion <<< $meta
  [[ $conclusion == success ]] || fail "run $run_id did not succeed ($conclusion)"
  wf=${wf%%@*}
  if [[ $wf != .github/workflows/release.yml || $branch != main || $title != "Release v$version" ]]; then
    [[ -n ${RESSAC_FINISH_ALLOW_CI:-} ]] \
      || fail "run $run_id is not the release run of v$version on main ($wf, $branch, $title); RESSAC_FINISH_ALLOW_CI=1 takes a -ci test run or another branch"
    [[ $wf == .github/workflows/release.yml && $title == "Release v$version"(|-ci<->) || $wf == .github/workflows/release-ci-test.yml ]] \
      || fail "run $run_id is not a release run of v$version ($wf, $title)"
  fi
fi

# The catalogue ships in the app and CI skips this check (datacenter IPs are blocked by some feeds): it runs here.
# RESSAC_SKIP_FEED_CHECK=1 skips it, as in stage.sh.
if [[ -z ${RESSAC_SKIP_FEED_CHECK:-} ]]; then
  step "Feed catalogue"
  node scripts/check-feed-catalogue.ts || fail "dead feeds in the catalogue (shared/feed-catalogue.ts); RESSAC_SKIP_FEED_CHECK=1 skips the check"
fi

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
[[ -f $dmg ]] || fail "the artifact does not hold Ressac-$version.dmg"

step "Checking"
if [[ -z ${RESSAC_FINISH_SKIP_APPLE:-} ]]; then
  [[ ${RESSAC_SIGN_IDENTITY:-} =~ '^Developer ID Application: .+ \(([A-Z0-9]{10})\)$' ]] \
    || fail "RESSAC_SIGN_IDENTITY must be the 'Developer ID Application: Name (TEAMID)' identity the release was signed with"
  team=$match[1]
  xcrun stapler validate $dmg || fail "the DMG is not notarized"
  spctl -a -t open --context context:primary-signature $dmg || fail "Gatekeeper rejects the DMG"
  codesign --verify $dmg || fail "the DMG's signature does not verify"
fi
# The app is copied out of the DMG, mounted read-only, and everything below runs on that copy.
mkdir $tmp/mnt $tmp/app
hdiutil attach -readonly -nobrowse -noverify -mountpoint $tmp/mnt $dmg >/dev/null || fail "could not mount the DMG"
trap 'hdiutil detach -quiet -force $tmp/mnt 2>/dev/null; rm -rf $tmp' EXIT
[[ -d $tmp/mnt/Ressac.app ]] || fail "the DMG holds no Ressac.app"
ditto $tmp/mnt/Ressac.app $tmp/app/Ressac.app || fail "could not copy the app out of the DMG"
hdiutil detach -quiet $tmp/mnt || fail "could not unmount the DMG"
signed=$tmp/app/Ressac.app
built=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' $signed/Contents/Info.plist 2>/dev/null || true)
[[ $built == $version ]] || fail "the app is version '$built', package.json says $version"
grep -qF "/updates/$update_key/" $signed/Contents/Resources/distribution/policies.json 2>/dev/null \
  || fail "the app's update feed is not under RESSAC_UPDATE_KEY: it was built with another key (or none)"
if [[ -z ${RESSAC_FINISH_SKIP_APPLE:-} ]]; then
  codesign --verify --deep --strict $signed || fail "the app's signature does not verify"
  codesign --verify -R="anchor apple generic and certificate leaf[subject.OU] = \"$team\"" $signed \
    || fail "the app is not signed by Team ID $team"
  spctl -a -t exec $signed || fail "Gatekeeper rejects the app"
fi

zsh scripts/mar.sh $signed
[[ -f $dist/Ressac-$version.mar && -f $dist/update.xml ]] || fail "mar.sh built no update archive (MAR key or RESSAC_UPDATE_KEY missing?)"
mv $dmg $dist/Ressac-$version.dmg

# Last: only a build that passed every check is allowed to take its artifacts away, all of them (the unsigned app and
# the VM driver too: on a public repo anyone can download them until they expire).
if [[ -z ${RESSAC_FINISH_FROM:-} ]]; then
  artifact_ids=($(gh api --paginate repos/$repo/actions/runs/$run_id/artifacts --jq '.artifacts[].id'))
  for id in $artifact_ids; do gh api -X DELETE repos/$repo/actions/artifacts/$id >/dev/null; done
fi
step "Ressac $version is ready in dist/. Next:"
print -r -- "  1. Trial it in a VM, A to B (update from the previous build, then a fresh install)."
print -r -- "  2. pnpm run release:publish"
