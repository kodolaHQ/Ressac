#!/bin/zsh
# Signs the staged app (stage.sh's dist/package/Ressac.app) and builds dist/Ressac-<version>.dmg, notarized. macOS only.
# The signing map and entitlements are read from this checkout (configs/macos/signing, scripts/*-entitlements.plist),
# never from the app: whoever built the app cannot choose what gets signed or with which entitlements.
# Env: RESSAC_SIGN_IDENTITY (a "Developer ID Application: …" in the keychain; unset, ad hoc), RESSAC_UPDATE_KEY,
# notarization by RESSAC_NOTARY_PROFILE (a `xcrun notarytool store-credentials` profile) or by an App Store Connect
# API key: RESSAC_NOTARY_KEY (path to the .p8), RESSAC_NOTARY_KEY_ID, RESSAC_NOTARY_ISSUER.
# RESSAC_VM_DRIVER_DIR: a folder with lima-driver-ressac-vz and its licence files (vm-tools.sh driver_licences),
# placed into the app when stage.sh left it out (RESSAC_SKIP_DRIVER=1).
set -euo pipefail
# sign-app.sh's test hook: a release always signs from this checkout's map, whatever the environment says.
unset RESSAC_SIGNING_DIR
cd "$(dirname "$0")/.."
source scripts/package-env.sh
source $app_dir/scripts/portable.sh
source $app_dir/scripts/sign-app.sh
source $app_dir/scripts/dmg.sh
read_update_key
[[ -d $app ]] || fail "no staged app at $app, run stage.sh first"

tmp=$(mktemp -d)
trap 'rm -rf $tmp' EXIT
# A stale update.xml, MAR or DMG from an earlier run must not outlive this one (publish would pair them).
rm -f $app_dir/dist/update.xml $app_dir/dist/Ressac-$version.mar $app_dir/dist/Ressac-$version.dmg

step "Preparing the app"
plutil -replace CFBundleShortVersionString -string $version $app/Contents/Info.plist
# Ressac asks for macOS 13.3: the shipped llama-server (d1, search model) is built for it (Node needs 11, Firefox 10.15).
plutil -replace LSMinimumSystemVersion -string 13.3 $app/Contents/Info.plist

# The VM driver, when the app was staged without it (it is built and ad hoc signed on a Mac).
driver=$host/vm/libexec/lima/lima-driver-ressac-vz
driver_files=(lima-NOTICE lima-driver-ressac-vz-NOTICE.txt lima-driver-ressac-vz-THIRD-PARTY.txt)
if [[ ! -f $driver ]]; then
  src=${RESSAC_VM_DRIVER_DIR:-}
  [[ -n $src && -f $src/lima-driver-ressac-vz ]] || fail "the app has no VM driver and RESSAC_VM_DRIVER_DIR has none"
  for f in $driver_files; do [[ -s $src/$f ]] || fail "no $f in RESSAC_VM_DRIVER_DIR"; done
  # Built on another machine: the same leak check stage.sh ran on the app.
  leak_rc=0
  leaks=$(leak_check $src $leak_paths) || leak_rc=$?
  (( leak_rc != 2 )) || fail "the leak check could not run on $src"
  (( leak_rc == 0 )) || fail "build-machine paths found in RESSAC_VM_DRIVER_DIR:\n$leaks"
  mkdir -p ${driver:h}
  cp $src/lima-driver-ressac-vz $driver
  for f in $driver_files; do cp $src/$f $host/LICENSES/$f; done
fi
for f in $driver_files; do [[ -s $host/LICENSES/$f ]] || fail "the app has the VM driver but not its $f"; done

# The dev app's policy keeps it from updating (scripts/dev-policy.sh): the packaged app must update itself.
rm -f $res/distribution/policies.json
if grep -rq DisableAppUpdate $res/distribution 2>/dev/null; then fail "the staged app still disables updates (Contents/Resources/distribution)"; fi
# The update feed, under the secret folder, through the AppUpdateURL policy: Firefox ignores application.ini's
# [AppUpdate] URL (the binary carries its own copy). Without a key the app keeps the compiled-in public path, which
# nothing publishes to.
if [[ -n $update_key ]]; then
  feed="https://updates.getressac.app/updates/$update_key/browser/Darwin_aarch64-gcc3/ressac/update.xml"
  mkdir -p $res/distribution
  print -r -- "{\"policies\": {\"AppUpdateURL\": \"$feed\"}}" > $res/distribution/policies.json
  node -e 'if (JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).policies.AppUpdateURL !== process.argv[2]) process.exit(1)' \
    $res/distribution/policies.json "$feed" || fail "could not write the update feed policy"
fi
# The update removes what precomplete lists: regenerate it now that ressac-host is in.
(cd $res && python3 $app_dir/scripts/createprecomplete.py)

# Signature. RESSAC_SIGN_IDENTITY signs for real; unset, ad hoc.
step "Signing"
identity=${RESSAC_SIGN_IDENTITY:-}
if [[ -z $identity ]]; then
  print -ru2 -- "warning: RESSAC_SIGN_IDENTITY is empty, ad hoc signature (Gatekeeper will block the app)"
fi
# Each helper gets the entitlements `mach macos-sign -e production-without-restricted -c release` would give it
# (without-restricted: no passkey entitlement until Apple grants it, it needs a provisioning profile).
sign_app $app ${identity:--} || fail "sign_app failed"
codesign --verify --deep --strict $app || fail "codesign --verify failed"
# Captured, not piped to grep -q: under pipefail an early grep exit can SIGPIPE codesign and fail falsely.
ents=$(codesign -d --entitlements - $driver 2>/dev/null)
[[ $ents == *com.apple.security.virtualization* ]] || fail "the VM driver lost its virtualization entitlement"

# DMG, notarized when a notary profile or API key is given.
step "DMG"
ln -sfn /Applications $work/Applications
dmg=$app_dir/dist/Ressac-$version.dmg
make_dmg $work "Ressac $version" $app_dir/scripts/dmg-assets/background.tiff $dmg $tmp || fail "could not build the DMG"
if [[ -n $identity ]]; then
  codesign --timestamp --sign "$identity" $dmg
  notary=()
  if [[ -n ${RESSAC_NOTARY_PROFILE:-} ]]; then
    notary=(--keychain-profile $RESSAC_NOTARY_PROFILE)
  elif [[ -n ${RESSAC_NOTARY_KEY:-} ]]; then
    [[ -f $RESSAC_NOTARY_KEY && -n ${RESSAC_NOTARY_KEY_ID:-} && -n ${RESSAC_NOTARY_ISSUER:-} ]] \
      || fail "RESSAC_NOTARY_KEY needs RESSAC_NOTARY_KEY_ID and RESSAC_NOTARY_ISSUER, and must be a .p8 file"
    notary=(--key $RESSAC_NOTARY_KEY --key-id $RESSAC_NOTARY_KEY_ID --issuer $RESSAC_NOTARY_ISSUER)
  fi
  if (( ${#notary} )); then
    step "Notarization (a few minutes)"
    xcrun notarytool submit $dmg $notary --wait | tee $tmp/notary.txt
    grep -q 'status: Accepted' $tmp/notary.txt || fail "notarization refused, see: xcrun notarytool log <id> $notary"
    xcrun stapler staple $dmg
    spctl -a -t open --context context:primary-signature $dmg || fail "Gatekeeper rejects the DMG"
  else
    print -ru2 -- "warning: RESSAC_NOTARY_PROFILE and RESSAC_NOTARY_KEY are empty, DMG not notarized (Gatekeeper will block the app)"
  fi
fi
step "Signed: $app, $dmg"
