# Sourced (zsh) by scripts/vm/build-image.sh and scripts/package.sh: the tools that run the machine (macOS, Linux).
# Lima starts the VM (limactl + its Linux guest agent), the Podman remote client talks to the rootful Podman inside it.
lima_version=2.3.0
podman_version=5.8.10
go_version=1.26.11
# Per host (`uname -s`-`uname -m`): the release assets and their SHA-256 (SHA256SUMS on github.com/lima-vm/lima, the
# asset digests on github.com/containers/podman, go.dev/dl). The machine runs the host's own architecture.
# shortcut: Windows' (lima Windows-x86_64.zip with its wsl2/hcs drivers, podman windows_amd64.zip) when it is ported.
typeset -A vm_host_keys=(Darwin-arm64 darwin-arm64 Linux-x86_64 linux-x86_64 Linux-aarch64 linux-aarch64)
vm_host=${vm_host_keys[$(uname -s)-$(uname -m)]:-}
case $vm_host in
  darwin-arm64)
    lima_tar=lima-$lima_version-Darwin-arm64.tar.gz
    lima_sha256=b7af444bd8f91d3c307477e562f2cf3bd7595d62b9429185e4fa841563578cfc
    podman_zip=podman-remote-release-darwin_arm64.zip
    podman_sha256=3f8aa144b49c9e8eaa8c8a0321e09d786660e0fdc3d42ea2913b548ba64b205e
    go_tar=go$go_version.darwin-arm64.tar.gz
    go_sha256=e3a42e67a7a8acf450ebada2b074c7ca863000ca514907b7185b45e8f5cdff57
    ;;
  linux-x86_64)
    lima_tar=lima-$lima_version-Linux-x86_64.tar.gz
    lima_sha256=cc8ba97f1c801b899f7c9eda9919dfc4ce4fa2c140c53e5add15aa2d0a1936f9
    podman_zip=podman-remote-static-linux_amd64.tar.gz
    podman_sha256=6a216fef5b33ae974d524757b37b4d6032ec1c882c9430f1179633b2a5576643
    go_tar=go$go_version.linux-amd64.tar.gz
    go_sha256=9849f4e04ee35303714e34fbc3ac8ab44ea3e448a95aa182f91e3b9b79c710ec
    ;;
  linux-aarch64)
    lima_tar=lima-$lima_version-Linux-aarch64.tar.gz
    lima_sha256=7e295d243d9b9439fa05628500daff4371a6861cc7e995ac4af4a0781f736cc6
    podman_zip=podman-remote-static-linux_arm64.tar.gz
    podman_sha256=d6a5c61e43eb212070a10889e5a7b4586290da0c3fb7b0dc38e1c28f5fe7bb1d
    go_tar=go$go_version.linux-arm64.tar.gz
    go_sha256=6c2f29b458b5add0835f18b776f69c8881a6d88428f1484a6da55755e620757e
    ;;
esac

# vm_tools_sha256_ok <sum> <file>: sha256sum where there is one (Linux), else shasum (macOS).
vm_tools_sha256_ok() {
  if command -v sha256sum >/dev/null; then print -r -- "$1  $2" | sha256sum -c - >/dev/null
  else print -r -- "$1  $2" | shasum -a 256 -c - >/dev/null; fi
}
# apps/firefox, wherever this file is sourced from.
vm_tools_app=${${(%):-%x}:A:h:h}

# vm_tools_download <cache> <file> <url> <sha256>: downloads <file> into <cache> once, then checks it.
vm_tools_download() {
  local cache=$1 file=$2 url=$3 sum=$4
  mkdir -p $cache
  if [[ ! -f $cache/$file ]]; then
    curl -fL --retry 3 -o $cache/$file.part $url || { print -u2 -- "could not download $file"; return 1 }
    mv $cache/$file.part $cache/$file
  fi
  [[ -n $vm_host ]] || { print -u2 -- "no VM tools for $(uname -s)-$(uname -m)"; return 1 }
  vm_tools_sha256_ok $sum $cache/$file || { print -u2 -- "$file does not match its SHA-256, delete it from $cache and retry"; return 1 }
}

# fetch_vm_tools <cache>: makes <cache>/lima-<version>/ hold Lima's bin/ and share/ (limactl, the host architecture's guest agent)
# and <cache>/podman-<version>/podman the remote client. A no-op when already there.
fetch_vm_tools() {
  local cache=$1
  local lima=$cache/lima-$lima_version podman=$cache/podman-$podman_version
  if [[ ! -x $lima/bin/limactl ]]; then
    vm_tools_download $cache $lima_tar https://github.com/lima-vm/lima/releases/download/v$lima_version/$lima_tar $lima_sha256 || return 1
    rm -rf $lima.part
    mkdir -p $lima.part
    tar -xzf $cache/$lima_tar -C $lima.part
    mv $lima.part $lima
  fi
  if [[ ! -x $podman/podman ]]; then
    vm_tools_download $cache $podman_zip https://github.com/containers/podman/releases/download/v$podman_version/$podman_zip $podman_sha256 || return 1
    local x
    x=$(mktemp -d)
    rm -rf $podman.part
    mkdir -p $podman.part
    if [[ $podman_zip == *.zip ]]; then
      unzip -q $cache/$podman_zip -d $x
      cp $x/podman-$podman_version/usr/bin/podman $podman.part/podman
    else
      # Linux: one static binary, bin/podman-remote-static-linux_<arch>.
      tar -xzf $cache/$podman_zip -C $x
      cp $x/bin/podman-remote-static-* $podman.part/podman
    fi
    rm -rf $x
    mv $podman.part $podman
  fi
}

# fetch_go <cache>: makes <cache>/go-<version>/bin/go the pinned Go toolchain. A no-op when already there.
fetch_go() {
  local cache=$1
  local go=$cache/go-$go_version
  [[ -x $go/bin/go ]] && return 0
  vm_tools_download $cache $go_tar https://go.dev/dl/$go_tar $go_sha256 || return 1
  rm -rf $go.part
  mkdir -p $go.part
  tar -xzf $cache/$go_tar -C $go.part
  mv $go.part/go $go && rm -rf $go.part
}

# build_vm_driver <cache>: builds vm-driver/ into <cache>/ressac-vz/lima-driver-ressac-vz, ad hoc signed for
# Virtualization.framework, with <cache>/ressac-vz/stamp holding the hash of the sources it was built from.
# A no-op when the sources did not change.
build_vm_driver() {
  local cache=${1:A}
  local out=$cache/ressac-vz src=$vm_tools_app/vm-driver
  local bin=$out/lima-driver-ressac-vz sum
  # Names and contents of every source file, so a rename or a new file also rebuilds.
  sum=$(cd $src && find . -type f | LC_ALL=C sort | while read -r f; do print -r -- "$f"; cat "$f"; done | shasum -a 256 | cut -c1-12)
  [[ -x $bin && $(cat $out/stamp 2>/dev/null) == $sum ]] && return 0
  fetch_go $cache || return 1
  mkdir -p $out
  rm -f $bin.part
  # GOTOOLCHAIN=local: never fetch another Go; -mod=readonly: go.mod and go.sum are the whole truth.
  (cd $src && GOTOOLCHAIN=local GOMODCACHE=$cache/gomod CGO_ENABLED=1 $cache/go-$go_version/bin/go build -mod=readonly -modcacherw -trimpath \
    -ldflags "-s -w -X main.version=2.3.0-ressac-$sum" -o $bin.part .) || { print -u2 -- "could not build the VM driver"; return 1 }
  codesign --force --sign - --entitlements $vm_tools_app/scripts/limactl-entitlements.plist $out/lima-driver-ressac-vz.part || return 1
  # The .part keeps a cut build from ever leaving a half binary under the real name.
  mv $bin.part $bin
  print -r -- $sum > $out/stamp
}
