#!/bin/sh
# Run by scripts/vm-tools.sh fetch_ch_tools in a throwaway Alpine container, /out mounted (it holds sources/ with the
# virtiofsd crate and the Cloud Hypervisor source tarball, both checked by SHA-256 on the host), environment:
# passt_commit, passt_version, virtiofsd_version, ch_version, edk2_commit. Writes to /out:
#   passt (+ passt.avx2 on x86_64) and virtiofsd, static (musl);
#   licenses/: the texts that go out with the tools (ch-tools-LICENSES.txt, one file);
#   sources/: passt's exact sources (GPL), and the Alpine recipes and upstream files of libseccomp and libcap-ng, which
#   virtiofsd links statically (LGPL-2.1: with virtiofsd's own sources, enough to relink it against a changed library).
set -eu
apk add -q --no-cache build-base coreutils git linux-headers cargo rust libseccomp-dev libseccomp-static \
  libcap-ng-dev libcap-ng-static abuild xz tar >/dev/null
mkdir -p /out/licenses /tmp/l
cd /tmp

# passt, at its commit.
git clone -q https://passt.top/passt passt
git -C passt -c advice.detachedHead=false checkout -q "$passt_commit"
[ "$(git -C passt rev-parse HEAD)" = "$passt_commit" ]
git -C passt archive --prefix="passt-$passt_version/" -o "/out/sources/passt-$passt_version.tar.gz" HEAD
make -C passt -s static >/dev/null
cp passt/passt /out/
[ ! -f passt/passt.avx2 ] || cp passt/passt.avx2 /out/

# virtiofsd, from its crate. RUSTFLAGS' crt-static only reaches the target named by --target, not the build's
# proc-macros (which cannot be static).
tar -xzf "/out/sources/virtiofsd-$virtiofsd_version.crate"
cd "virtiofsd-$virtiofsd_version"
target=$(rustc -vV | sed -n "s/^host: //p")
LIBSECCOMP_LINK_TYPE=static LIBSECCOMP_LIB_PATH=/usr/lib LIBCAPNG_LINK_TYPE=static LIBCAPNG_LIB_PATH=/usr/lib \
  RUSTFLAGS="-C target-feature=+crt-static" cargo build -q --release --locked --target "$target"
cp "target/$target/release/virtiofsd" /out/
cargo vendor -q --locked /tmp/virtiofsd-vendor >/dev/null
cd /tmp

# crate_licenses <vendor dir>: each crate's name, version and license field, then its license files.
crate_licenses() {
  for d in "$1"/*/; do
    toml="$d/Cargo.toml"
    name=$(sed -n 's/^name = "\(.*\)"/\1/p' "$toml" | head -1)
    version=$(sed -n 's/^version = "\(.*\)"/\1/p' "$toml" | head -1)
    license=$(sed -n 's/^license = "\(.*\)"/\1/p' "$toml" | head -1)
    echo "== $name $version ($license) =="
    found=
    for f in "$d"LICENSE* "$d"LICENCE* "$d"COPYING* "$d"NOTICE* "$d"license* "$d"LICENSES/*; do
      [ -f "$f" ] || continue
      echo
      cat "$f"
      found=1
    done
    if [ -z "$found" ]; then
      authors=$(sed -n 's/^authors = \[\(.*\)\]/\1/p' "$toml" | head -1)
      repo=$(sed -n 's/^repository = "\(.*\)"/\1/p' "$toml" | head -1)
      echo "(No license file in the crate: its Cargo.toml says $license, authors ${authors:-not named: those of $repo}. The Apache-2.0 and"
      echo "BSD-3-Clause texts are at the top of this file, the MIT text at the end, with these authors as its holders.)"
    fi
    echo
  done
}

# Cloud Hypervisor: its release tarball carries its licenses and every crate it builds from (vendor/).
tar -xJf "/out/sources/cloud-hypervisor-v$ch_version.tar.xz" -C /tmp
ch=/tmp/cloud-hypervisor-v$ch_version
# edk2 (the firmware): BSD-2-Clause-Patent, its License.txt at the commit the firmware was built from.
git init -q edk2 && git -C edk2 remote add origin https://github.com/cloud-hypervisor/edk2.git
git -C edk2 fetch -q --depth 1 --filter=blob:none origin "$edk2_commit"
[ "$(git -C edk2 rev-parse FETCH_HEAD)" = "$edk2_commit" ]
git -C edk2 show FETCH_HEAD:License.txt >/tmp/l/edk2-License.txt

# musl (MIT), linked into all four programs.
musl=$(apk info -e musl >/dev/null && apk list -I musl 2>/dev/null | sed -n 's/^musl-\([^ ]*\) .*/\1/p')

{
  echo "Ressac's agent machine on Linux runs with these programs, in ressac-host/vm/libexec/lima/ch-tools:"
  echo "cloud-hypervisor $ch_version, CLOUDHV.fd (edk2 $edk2_commit), virtiofsd $virtiofsd_version, passt $passt_version."
  echo "virtiofsd and passt were built from the sources in ch-tools/sources (with Alpine Linux's libseccomp and"
  echo "libcap-ng, LGPL-2.1, whose sources are there too); cloud-hypervisor and the firmware are their upstream releases."
  echo
  echo "######## cloud-hypervisor $ch_version (Apache-2.0 OR BSD-3-Clause), https://github.com/cloud-hypervisor/cloud-hypervisor"
  for f in "$ch"/LICENSES/Apache-2.0.txt "$ch"/LICENSES/BSD-3-Clause.txt; do echo; cat "$f"; done
  echo
  echo "######## The crates cloud-hypervisor is built from"
  echo
  crate_licenses "$ch/vendor"
  echo "######## CLOUDHV.fd: EDK II (BSD-2-Clause-Patent), https://github.com/cloud-hypervisor/edk2 at $edk2_commit"
  echo
  cat /tmp/l/edk2-License.txt
  echo
  echo "######## virtiofsd $virtiofsd_version (Apache-2.0 AND BSD-3-Clause), https://gitlab.com/virtio-fs/virtiofsd"
  for f in "/tmp/virtiofsd-$virtiofsd_version"/LICENSE-*; do echo; cat "$f"; done
  echo
  echo "######## The crates virtiofsd is built from"
  echo
  crate_licenses /tmp/virtiofsd-vendor
  echo "######## libseccomp and libcap-ng (LGPL-2.1-or-later), linked into virtiofsd: their sources are in"
  echo "ch-tools/sources/alpine-lgpl.tar, virtiofsd's in ch-tools/sources/virtiofsd-$virtiofsd_version.crate."
  echo
  echo "######## passt $passt_version (GPL-2.0-or-later, some files BSD-3-Clause), https://passt.top: its sources are"
  echo "ch-tools/sources/passt-$passt_version.tar.gz."
  for f in passt/LICENSES/*; do echo; echo "== ${f##*/} =="; cat "$f"; done
  echo
  echo "######## musl $musl (MIT), linked into every program above"
  echo
  # musl's COPYRIGHT, from Alpine's recipe (below) or, else, upstream's at that version.
} >/out/licenses/ch-tools-LICENSES.txt

# Alpine's recipes and upstream files of the statically linked libraries (and musl's COPYRIGHT), as
# scripts/vm/build-image.sh gathers the image's GPL sources: each at the aports commit its package was built from.
export SRCDEST=/tmp/distfiles DISTFILES_MIRROR=https://distfiles.alpinelinux.org/distfiles/v$(cut -d. -f1,2 /etc/alpine-release)
git init -q /tmp/aports && git -C /tmp/aports remote add origin https://github.com/alpinelinux/aports.git
mkdir -p /tmp/lgpl
for pkg in libseccomp libcap-ng musl; do
  origin=$(awk -v p="$pkg" '/^P:/{n=substr($0,3)} /^o:/{o=substr($0,3)} /^$/{if (n==p) print o; n=""}' /lib/apk/db/installed | head -1)
  commit=$(awk -v p="$pkg" '/^P:/{n=substr($0,3)} /^c:/{c=substr($0,3)} /^$/{if (n==p) print c; n=""}' /lib/apk/db/installed | head -1)
  git -C /tmp/aports fetch -q --depth 1 --filter=blob:none origin "$commit"
  repo=main
  git -C /tmp/aports archive FETCH_HEAD "$repo/$origin" | tar -x -C /tmp/lgpl
  (cd "/tmp/lgpl/$repo/$origin" && abuild -F fetch verify) </dev/null
done
musl_tar=$(ls /tmp/distfiles/musl-*.tar.gz | head -1)
tar -xzOf "$musl_tar" --wildcards '*/COPYRIGHT' >>/out/licenses/ch-tools-LICENSES.txt
# musl's recipe was fetched for its COPYRIGHT only: musl is MIT, not shipped as sources.
rm -rf /tmp/lgpl/main/musl
# abuild's src/: links into this container, the files themselves are next to the recipe and in distfiles/.
rm -rf /tmp/lgpl/main/*/src
mkdir -p /tmp/lgpl/distfiles
for f in /tmp/distfiles/*; do case ${f##*/} in musl-*) ;; *) cp "$f" /tmp/lgpl/distfiles/ ;; esac; done
tar -cf /out/sources/alpine-lgpl.tar -C /tmp/lgpl .
# The LGPL's own text, from libseccomp's and libcap-ng's sources (and libcap-ng's notice).
for d in libseccomp libcap-ng; do
  t=$(ls /tmp/lgpl/distfiles/$d-*.tar.gz)
  for f in $(tar -tzf "$t" | grep -E '^[^/]+/(LICENSE|COPYING|COPYING\.LIB)$'); do
    printf '\n######## %s: %s\n\n' "$d" "${f#*/}" >>/out/licenses/ch-tools-LICENSES.txt
    tar -xzOf "$t" "$f" >>/out/licenses/ch-tools-LICENSES.txt
  done
done
grep -q 'GNU LESSER GENERAL PUBLIC LICENSE' /out/licenses/ch-tools-LICENSES.txt
# The MIT text, for the crates above that name MIT and ship no license file.
cat >>/out/licenses/ch-tools-LICENSES.txt <<'EOF'

######## MIT License (for the crates above without a license file of their own; copyright: their authors)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
EOF
# What the static programs were built with (compiler, Rust, the static libraries), for the record.
apk list -I 2>/dev/null | sort >/out/sources/build-packages.txt
