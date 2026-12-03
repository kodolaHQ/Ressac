# Sourced (zsh): encrypts the CI release artifacts (signed app, DMG) to the maintainer's certificate
# (configs/release/recipient.pem, made by release-key.sh), so a public repo's downloadable artifact leaks nothing.
# Hybrid, because /usr/bin/openssl (LibreSSL) has no cms: a random password, wrapped with RSA-OAEP by the certificate's
# public key, keys AES-256-CBC (PBKDF2). <out.enc> is a tar of key.bin (the wrapped password) and data.bin (the
# ciphertext of a tar of the files and their SHA256SUMS). Works with LibreSSL and OpenSSL 3+ alike.
# No authenticity: anyone with the public certificate can encrypt. What comes out is checked by codesign/notarization
# and the MAR signature, not by this.
source ${${(%):-%x}:A:h}/portable.sh

# The system's openssl (LibreSSL on the Mac, OpenSSL 3 on the runner), never one a PATH entry could put first.
_release_crypt_ssl=/usr/bin/openssl
_release_crypt_enc=(enc -aes-256-cbc -pbkdf2 -iter 100000 -md sha256)

# encrypt_release <recipient.pem> <out.enc> <file>...: files are stored by their base name.
encrypt_release() (
  setopt err_exit pipe_fail
  local cert=$1 out=${2:A} f tmp
  shift 2
  (( $# )) || { print -u2 -- "usage: encrypt_release <recipient.pem> <out.enc> <file>..."; exit 2 }
  tmp=$(mktemp -d)
  trap 'rm -rf $tmp' EXIT
  mkdir $tmp/files
  for f in "$@"; do
    [[ -f $f ]] || { print -u2 -- "encrypt_release: $f is not a file"; exit 1 }
    [[ ! -e $tmp/files/${f:t} ]] || { print -u2 -- "encrypt_release: two files named ${f:t}"; exit 1 }
    [[ ${f:t} != SHA256SUMS ]] || { print -u2 -- "encrypt_release: SHA256SUMS is a reserved name"; exit 1 }
    # A link, not a copy: a 300 MB app is not duplicated; tar -h stores the file it points to.
    ln -s ${f:A} $tmp/files/${f:t}
  done
  (cd $tmp/files && for f in *(N); do print -r -- "$(sha256_of $f)  $f"; done > ../SHA256SUMS && mv ../SHA256SUMS .)
  (umask 077; $_release_crypt_ssl rand -hex 32 > $tmp/pw)
  $_release_crypt_ssl pkeyutl -encrypt -certin -inkey $cert -pkeyopt rsa_padding_mode:oaep -in $tmp/pw -out $tmp/key.bin
  (cd $tmp/files && tar -chf - *(N)) | $_release_crypt_ssl $_release_crypt_enc -salt -pass file:$tmp/pw -out $tmp/data.bin
  rm -f $out
  tar -cf $out -C $tmp key.bin data.bin
)

# decrypt_release <private.key> <in.enc> <outdir>: <outdir> must be empty; it stays empty on any failure (exit 1).
decrypt_release() (
  setopt err_exit pipe_fail
  local key=$1 in=$2 out=${3:A} tmp f line sum name
  mkdir -p $out
  [[ -z $(ls -A $out) ]] || { print -u2 -- "decrypt_release: $out is not empty"; exit 1 }
  # Next to <outdir>, so the final move is a rename on the same volume.
  tmp=$(mktemp -d ${out:h}/.release-crypt.XXXXXX)
  trap 'rm -rf $tmp' EXIT
  mkdir $tmp/files
  fail() { print -u2 -- "decrypt_release: $*"; exit 1 }
  tar -xf $in -C $tmp key.bin data.bin 2>/dev/null || fail "$in is not a release archive"
  (umask 077; $_release_crypt_ssl pkeyutl -decrypt -inkey $key -pkeyopt rsa_padding_mode:oaep -in $tmp/key.bin -out $tmp/pw 2>/dev/null) \
    || fail "the key does not open $in (wrong private key?)"
  $_release_crypt_ssl $_release_crypt_enc -d -pass file:$tmp/pw -in $tmp/data.bin 2>/dev/null | tar -xf - -C $tmp/files 2>/dev/null \
    || fail "$in does not decrypt (corrupt or truncated)"
  [[ -f $tmp/files/SHA256SUMS ]] || fail "no SHA256SUMS in $in"
  # Exactly the listed files, each with its digest: nothing extra, nothing missing, no path.
  local -a listed found
  while IFS= read -r line; do
    sum=${line%%  *} name=${line#*  }
    [[ $name != */* && $name != .* && -f $tmp/files/$name && ! -L $tmp/files/$name ]] || fail "bad entry in SHA256SUMS: $line"
    sha256_check $sum $tmp/files/$name || fail "$name does not match its SHA-256"
    listed+=($name)
  done < $tmp/files/SHA256SUMS
  found=($tmp/files/*(DN:t))
  found=(${found:#SHA256SUMS})
  [[ ${(o)listed} == ${(o)found} ]] || fail "the files in $in are not the ones SHA256SUMS lists"
  for f in $listed; do mv $tmp/files/$f $out/$f; done
)
