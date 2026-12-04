#!/bin/zsh
# mar.sh <signed app>: the full update archive of the signed app, signed with our MAR key (scripts/mar-key.sh), and
# its update.xml: dist/Ressac-<version>.mar, dist/update.xml. Nothing is uploaded and the app is not changed.
# Runs on the Mac that holds the MAR key and the engine's object directory (mar, signmar, make_full_update.sh).
set -euo pipefail
(( $# == 1 )) || { print -u2 -- "usage: mar.sh <signed Ressac.app>"; exit 2 }
given=${1:A}
cd "$(dirname "$0")/.."
source scripts/package-env.sh
# package-env.sh's $app is the staged one: this script works on the app it is given.
app=$given
res=$app/Contents/Resources
read_update_key
[[ -d $app ]] || fail "no app at $app"

mar_p12=$HOME/.config/ressac/mar-signing.p12
# A stale update.xml or MAR from an earlier run must not outlive this one (publish would pair them with the new DMG).
rm -f $app_dir/dist/update.xml $app_dir/dist/Ressac-$version.mar
tmp=$(mktemp -d)
trap 'rm -rf $tmp' EXIT
mar_pw=$(security find-generic-password -s ressac-mar-signing -w 2>/dev/null || true)
# The key is here but its password was not given (keychain prompt denied or unanswered): stop, never ship a DMG without its update archive.
[[ -f $mar_p12 && -z $mar_pw && -n $update_key ]] && fail "the MAR key's password was not read (keychain prompt denied?): no update archive, nothing packaged"
if [[ ! -f $mar_p12 || -z $mar_pw || -z $update_key ]]; then
  print -ru2 -- "warning: no MAR key or no RESSAC_UPDATE_KEY, packaging without an update archive"
  exit 0
fi
step "Update archive"
# The key only lives in this throwaway NSS db, under $tmp, which the trap deletes.
db=$tmp/nssdb
mkdir -p $db
export DYLD_LIBRARY_PATH=$objdist/bin
$objdist/bin/certutil -N -d $db --empty-password
# The password goes through a mode-600 file: on argv any local process could read it.
(umask 077; print -rn -- "$mar_pw" > $tmp/mar-pw)
$objdist/bin/pk12util -i $mar_p12 -d $db -w $tmp/mar-pw -K '' >/dev/null || fail "pk12util could not import $mar_p12"
unsigned=$tmp/unsigned.mar
mar=$app_dir/dist/Ressac-$version.mar
gecko_version=$(sed -n 's/^Version=//p' $res/application.ini)
MAR=$objdist/host/bin/mar MOZ_PRODUCT_VERSION=$gecko_version MAR_CHANNEL_ID=ressac \
  $engine/tools/update-packaging/make_full_update.sh -q $unsigned $app ressac || fail "make_full_update.sh failed"
rm -f $mar
$objdist/bin/signmar -d $db -n ressac-mar -s $unsigned $mar || fail "signmar could not sign the update archive"
# Checked against the public certificate the app ships, not the key.
# Either cert: the backup key (dep2.der, scripts/mar-key-backup.sh) signs when the main one is gone.
certs=$app_dir/src/toolkit/mozapps/update/updater
$objdist/bin/signmar -D $certs/dep1.der -v $mar 2>/dev/null || $objdist/bin/signmar -D $certs/dep2.der -v $mar || { rm -f $mar; fail "the update archive's signature does not verify" }
unset DYLD_LIBRARY_PATH
# Firefox compares update.xml's buildID with the one compiled into the binary, not application.ini's (scripts/update-xml.mjs).
build_ids=($(strings -a $app/Contents/MacOS/ressac | grep -xE '20[0-9]{12}' || true))
(( ${#build_ids} == 1 )) || fail "expected one build ID in Contents/MacOS/ressac, found ${#build_ids}"
node scripts/update-xml.mjs $mar $res/application.ini $version $update_key ${build_ids[1]} > $app_dir/dist/update.xml
print -r -- "$mar ($(( $(stat -f %z $mar) / 1048576 )) MB), $app_dir/dist/update.xml"
