#!/bin/zsh
# Creates, once, the key pair the CI release artifacts are encrypted to (scripts/release-crypt.sh): the private key in
# ~/.config/ressac/release-decrypt.key (mode 600, this Mac only), the self-signed certificate in
# configs/release/recipient.pem (commit it: the CI job encrypts to it).
set -euo pipefail
app_dir=${0:A:h:h}
key=~/.config/ressac/release-decrypt.key
cert=$app_dir/configs/release/recipient.pem
ssl=/usr/bin/openssl

[[ ! -e $key ]] || { print -u2 "$key already exists: the key is made once (delete it first only if it is really lost)."; exit 1 }

tmp=$(mktemp -d)
trap 'rm -rf $tmp' EXIT
(umask 077; $ssl req -x509 -newkey rsa:4096 -sha256 -days 3650 -nodes -subj "/CN=Ressac release artifacts" \
  -keyout $tmp/key.pem -out $tmp/cert.pem 2>/dev/null)
mkdir -p ${key:h} ${cert:h}
(umask 077; cp $tmp/key.pem $key)
chmod 600 $key
cp $tmp/cert.pem $cert
chmod 644 $cert

print "Key made: $key; certificate: $cert (commit it)."
print "BACK IT UP NOW (without it no CI release artifact can be opened):"
print "  - copy $key to a USB key kept offline (not next to the MAR key's password);"
print "  - the certificate expires in 10 years; renew it from the same key and commit it:"
print "    $ssl req -x509 -new -key $key -sha256 -days 3650 -subj \"/CN=Ressac release artifacts\" -out $cert"
