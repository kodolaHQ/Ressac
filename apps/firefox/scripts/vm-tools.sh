# Sourced (zsh) by scripts/vm/build-image.sh, scripts/stage.sh and scripts/package-appimage.sh: the tools that run the
# machine (macOS, Linux). Lima starts the VM (limactl + its Linux guest agent), the Podman remote client talks to the
# rootful Podman inside it.
source ${${(%):-%x}:A:h}/portable.sh
lima_version=2.3.0
podman_version=5.8.10
go_version=1.26.12
# Linux hosts: the machine runs in Cloud Hypervisor (vm-driver/ch), with virtiofsd for the shared folders and passt for
# the network. CH and its edk2 firmware are release binaries (asset digests on github.com/cloud-hypervisor); virtiofsd
# (crates.io, sources only) and passt (passt.top, no pinned build) are built static in an Alpine container, from the
# crate's SHA-256 and passt's commit (scripts/vm/build-ch-tools.sh). CH's source tarball (vendored crates included) gives
# its licenses; the firmware's come from edk2 at the commit its tag names.
ch_version=55.0
ch_source_sha256=20cdf2d0cc5ff73d35ee978dab352563ccac78f83d14c686e204c07497771208
ch_firmware_tag=ch-97eeb7b09
ch_edk2_commit=97eeb7b0901da9f7b5d98a2e6a5e8694978298e9
virtiofsd_version=1.15.0
virtiofsd_sha256=aeac41b813d490bb11941595b0ba09e49b8884dbe0d47f5df2fd891c8e0ecace
passt_version=2026_10_02.cba3570
passt_commit=cba357068dc586e7540971eb40bb56c5e62c4de1
ch_build_alpine=3.24.4
# Its multi-architecture index, so a retagged image is never built from.
ch_build_alpine_digest=sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
# Per host (`uname -s`-`uname -m`): the release assets and their SHA-256 (SHA256SUMS on github.com/lima-vm/lima, the
# asset digests on github.com/containers/podman, go.dev/dl). The machine runs the host's own architecture. vm_target,
# set before sourcing, names another host: the Mac app's tools (darwin-arm64) staged on the release's Linux runner.
# windows-x86_64 is only a vm_target: Windows' tools are fetched and built on a Linux x86_64 machine
# (scripts/package-windows.sh), hence its Go.
typeset -A vm_host_keys=(Darwin-arm64 darwin-arm64 Linux-x86_64 linux-x86_64 Linux-aarch64 linux-aarch64)
vm_host=${vm_target:-${vm_host_keys[$(uname -s)-$(uname -m)]:-}}
case $vm_host in
  darwin-arm64)
    lima_tar=lima-$lima_version-Darwin-arm64.tar.gz
    lima_sha256=b7af444bd8f91d3c307477e562f2cf3bd7595d62b9429185e4fa841563578cfc
    podman_zip=podman-remote-release-darwin_arm64.zip
    podman_sha256=3f8aa144b49c9e8eaa8c8a0321e09d786660e0fdc3d42ea2913b548ba64b205e
    go_tar=go$go_version.darwin-arm64.tar.gz
    go_sha256=8b4ad658d0e26c675a8ea1577dd19720e0abaa71d1b74745fb780e271889674d
    ;;
  linux-x86_64)
    lima_tar=lima-$lima_version-Linux-x86_64.tar.gz
    lima_sha256=cc8ba97f1c801b899f7c9eda9919dfc4ce4fa2c140c53e5add15aa2d0a1936f9
    podman_zip=podman-remote-static-linux_amd64.tar.gz
    podman_sha256=6a216fef5b33ae974d524757b37b4d6032ec1c882c9430f1179633b2a5576643
    go_tar=go$go_version.linux-amd64.tar.gz
    go_sha256=625e6b3f7170876645a980a9c5813c1bba8b3182ba2d06f002b8dcbb599b9f1f
    ch_asset=cloud-hypervisor-static
    ch_sha256=ce7133bf535ed5a4e2a63ea1f26025445a5b1241f73ddfb81ff2fbcb2e803a59
    ch_firmware=CLOUDHV.fd
    ch_firmware_sha256=dc2fc8f0e43b96712d9fccc52a3a590769606412b3e1bc911d217addd3bef624
    ;;
  windows-x86_64)
    lima_tar=lima-$lima_version-Windows-AMD64.zip
    lima_sha256=fbd49036909ba3833ea8618743bd3a051eb21049c80c0772452f79ed45af99dc
    podman_zip=podman-remote-release-windows_amd64.zip
    podman_sha256=d866e18aebf67d40567acf93b18b7d78d0b1760f74f1b55a4f70d7794d59b07e
    go_tar=go$go_version.linux-amd64.tar.gz
    go_sha256=625e6b3f7170876645a980a9c5813c1bba8b3182ba2d06f002b8dcbb599b9f1f
    ;;
  linux-aarch64)
    lima_tar=lima-$lima_version-Linux-aarch64.tar.gz
    lima_sha256=7e295d243d9b9439fa05628500daff4371a6861cc7e995ac4af4a0781f736cc6
    podman_zip=podman-remote-static-linux_arm64.tar.gz
    podman_sha256=d6a5c61e43eb212070a10889e5a7b4586290da0c3fb7b0dc38e1c28f5fe7bb1d
    go_tar=go$go_version.linux-arm64.tar.gz
    go_sha256=f9d17b1a3568a74cf5ff519f43de64dd6b90460fb0fc875324b3df8aba991428
    ch_asset=cloud-hypervisor-static-aarch64
    ch_sha256=446de7552dacc83bc86d1137e7ffa7c2d204cdda4850eac4f2d2666d63c0f697
    # The aarch64 build of the firmware (ArmVirtPkg), saved under x86_64's name: the driver looks for CLOUDHV.fd.
    ch_firmware=CLOUDHV_EFI.fd
    ch_firmware_sha256=13cf4eddc44f3fac4e223b54bcf958de99539297fee8b61cca2605ab5b5009fb
    ;;
esac

# apps/firefox, wherever this file is sourced from.
vm_tools_app=${${(%):-%x}:A:h:h}

# vm_tools_download <cache> <file> <url> <sha256>: downloads <file> into <cache> once, then checks it.
vm_tools_download() {
  setopt localoptions errreturn # called as `vm_tools_download … || fail`, where zsh turns set -e off
  local cache=$1 file=$2 url=$3 sum=$4
  [[ -n $vm_host ]] || { print -u2 -- "no VM tools for $(uname -s)-$(uname -m)"; return 1 }
  mkdir -p $cache
  if [[ ! -f $cache/$file ]]; then
    curl -fL --retry 3 -o $cache/$file.part $url || { print -u2 -- "could not download $file"; return 1 }
    mv $cache/$file.part $cache/$file
  fi
  sha256_check $sum $cache/$file || { print -u2 -- "$file does not match its SHA-256, delete it from $cache and retry"; return 1 }
}

# fetch_vm_tools <cache>: makes <cache>/lima-<version>/ hold Lima's bin/ and share/ (limactl, the host architecture's guest agent)
# and <cache>/podman-<version>/podman the remote client (limactl.exe and podman.exe for Windows). A no-op when already there.
fetch_vm_tools() {
  setopt localoptions errreturn # called as `fetch_vm_tools … || fail`, where zsh turns set -e off
  local cache=$1
  local lima=$cache/lima-$lima_version podman=$cache/podman-$podman_version exe=
  [[ $vm_host == windows-* ]] && exe=.exe
  if [[ ! -f $lima/bin/limactl$exe ]]; then
    vm_tools_download $cache $lima_tar https://github.com/lima-vm/lima/releases/download/v$lima_version/$lima_tar $lima_sha256 || return 1
    rm -rf $lima.part
    mkdir -p $lima.part
    if [[ $lima_tar == *.zip ]]; then unzip -q $cache/$lima_tar -d $lima.part; else tar -xzf $cache/$lima_tar -C $lima.part; fi
    mv $lima.part $lima
  fi
  if [[ ! -f $podman/podman$exe ]]; then
    vm_tools_download $cache $podman_zip https://github.com/containers/podman/releases/download/v$podman_version/$podman_zip $podman_sha256 || return 1
    local x
    x=$(mktemp -d)
    rm -rf $podman.part
    mkdir -p $podman.part
    if [[ $podman_zip == *.zip ]]; then
      unzip -q $cache/$podman_zip -d $x
      cp $x/podman-$podman_version/usr/bin/podman$exe $podman.part/podman$exe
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
  setopt localoptions errreturn # called as `fetch_go … || fail`, where zsh turns set -e off
  local cache=$1
  local go=$cache/go-$go_version
  [[ -x $go/bin/go ]] && return 0
  vm_tools_download $cache $go_tar https://go.dev/dl/$go_tar $go_sha256 || return 1
  rm -rf $go.part
  mkdir -p $go.part
  tar -xzf $cache/$go_tar -C $go.part
  mv $go.part/go $go && rm -rf $go.part
}

# vm_container_engine: the container engine that answers, podman first (the Linux build machines), else docker (the Mac's).
vm_container_engine() {
  local e
  for e in podman docker; do
    command -v $e >/dev/null && $e info >/dev/null 2>&1 && { print -r -- $e; return 0 }
  done
  print -u2 -- "no container engine answers (install podman)"
  return 1
}

# fetch_ch_tools <dir>: puts Cloud Hypervisor's machine tools in <dir> (cloud-hypervisor, CLOUDHV.fd, virtiofsd, passt
# and, on x86_64, passt.avx2, which passt runs instead when the CPU has AVX2), their licenses in <dir>/licenses and the
# sources that go out with them in <dir>/sources (see scripts/vm/build-ch-tools.sh). Downloads go to the vm-tools cache,
# <dir>/../.. A no-op when <dir>/stamp names these versions and that script.
fetch_ch_tools() {
  setopt localoptions errreturn # called as `fetch_ch_tools … || fail`, where zsh turns set -e off
  local dir=${1:A} cache=${1:A:h:h}
  local recipe=$vm_tools_app/scripts/vm/build-ch-tools.sh
  # Every pin (hashes, commits, the build image) and the recipe: changing any of them rebuilds.
  local stamp="$ch_version $ch_firmware_tag $virtiofsd_version $passt_version $ch_build_alpine $(print -r -- $ch_sha256 $ch_source_sha256 \
    $ch_firmware_sha256 $ch_edk2_commit $virtiofsd_sha256 $passt_commit $ch_build_alpine_digest | sha256_of /dev/stdin | cut -c1-12) $(sha256_of $recipe | cut -c1-12)"
  [[ $(cat $dir/stamp 2>/dev/null) == $stamp ]] && return 0
  [[ $vm_host == linux-* ]] || { print -u2 -- "Cloud Hypervisor runs on Linux hosts only"; return 1 }
  local engine
  engine=$(vm_container_engine) || return 1
  vm_tools_download $cache/ch-$ch_version $ch_asset \
    https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/v$ch_version/$ch_asset $ch_sha256 || return 1
  vm_tools_download $cache/ch-$ch_version cloud-hypervisor-v$ch_version.tar.xz \
    https://github.com/cloud-hypervisor/cloud-hypervisor/releases/download/v$ch_version/cloud-hypervisor-v$ch_version.tar.xz $ch_source_sha256 || return 1
  vm_tools_download $cache/ch-$ch_firmware_tag $ch_firmware \
    https://github.com/cloud-hypervisor/edk2/releases/download/$ch_firmware_tag/$ch_firmware $ch_firmware_sha256 || return 1
  vm_tools_download $cache/ch-sources virtiofsd-$virtiofsd_version.crate \
    https://static.crates.io/crates/virtiofsd/virtiofsd-$virtiofsd_version.crate $virtiofsd_sha256 || return 1
  rm -rf $dir.part
  mkdir -p $dir.part/sources
  cp $cache/ch-sources/virtiofsd-$virtiofsd_version.crate $cache/ch-$ch_version/cloud-hypervisor-v$ch_version.tar.xz $dir.part/sources/
  # :Z / :z: SELinux hosts (Fedora) let the container read and write these folders.
  $engine run --rm -v $dir.part:/out:Z -v $recipe:/build-ch-tools.sh:ro,z -e passt_commit=$passt_commit \
    -e passt_version=$passt_version -e virtiofsd_version=$virtiofsd_version -e ch_version=$ch_version \
    -e edk2_commit=$ch_edk2_commit docker.io/library/alpine:$ch_build_alpine@$ch_build_alpine_digest sh /build-ch-tools.sh \
    || { print -u2 -- "could not build virtiofsd and passt"; rm -rf $dir.part; return 1 }
  # CH's sources served their licenses: they do not ship (its binary is upstream's own release).
  rm $dir.part/sources/cloud-hypervisor-v$ch_version.tar.xz
  cp $cache/ch-$ch_version/$ch_asset $dir.part/cloud-hypervisor
  cp $cache/ch-$ch_firmware_tag/$ch_firmware $dir.part/CLOUDHV.fd
  chmod +x $dir.part/cloud-hypervisor
  print -r -- $stamp > $dir.part/stamp
  rm -rf $dir
  mv $dir.part $dir
}

# vm_image_url <machine.ts> <key>: the url of VM_IMAGES' <key> entry (arm64, x64), without .raw.zst.
vm_image_url() {
  awk -v key="  $2: {" '$0 == key { f = 1; next } f && /^  [a-z0-9]+: \{/ { exit } f && /^    url: "/ { u = $0; sub(/^    url: "/, "", u); sub(/\.raw\.zst",$/, "", u); print u; exit }' $1
}

# build_vm_driver <cache>: builds vm-driver/ into <cache>/ressac-<name>/lima-driver-ressac-<name>, with
# <cache>/ressac-<name>/stamp holding the hash of Go's version and of the sources it was built from (a no-op when they did not change).
# macOS: ressac-vz, ad hoc signed for Virtualization.framework. Linux: ressac-ch, with Cloud Hypervisor's tools next to
# it in ch-tools/, where the driver looks for them. Windows: ressac-hcs.exe, with the guest's ressac-guest (Linux)
# next to it, which its boot script brings into the machine.
build_vm_driver() {
  setopt localoptions errreturn # called as `build_vm_driver … || fail`, where zsh turns set -e off
  local cache=${1:A}
  local name
  case $vm_host in
    darwin-*) name=vz ;;
    linux-*) name=ch ;;
    windows-*) name=hcs ;;
    *) print -u2 -- "no VM driver for $(uname -s)-$(uname -m)"; return 1 ;;
  esac
  local out=$cache/ressac-$name src=$vm_tools_app/vm-driver
  local bin=$out/lima-driver-ressac-$name sum
  local -a goenv=(CGO_ENABLED=1)
  [[ $name == hcs ]] && bin+=.exe goenv=(GOOS=windows GOARCH=amd64 CGO_ENABLED=0)
  if [[ $name == ch ]]; then fetch_ch_tools $out/ch-tools || return 1; fi
  # Go's version (its standard library is in the binary), then names and contents of every source file, so a rename or a
  # new file also rebuilds.
  sum=$(cd $src && { print -r -- $go_version; find . -type f | LC_ALL=C sort | while read -r f; do print -r -- "$f"; cat "$f"; done } | sha256_of /dev/stdin | cut -c1-12)
  [[ -x $bin && $(cat $out/stamp 2>/dev/null) == $sum ]] && return 0
  fetch_go $cache || return 1
  mkdir -p $out
  rm -f $bin.part
  # GOTOOLCHAIN=local: never fetch another Go; -mod=readonly: go.mod and go.sum are the whole truth.
  (cd $src && env GOTOOLCHAIN=local GOMODCACHE=$cache/gomod $goenv $cache/go-$go_version/bin/go build -mod=readonly -modcacherw -trimpath \
    -ldflags "-s -w -X main.version=$lima_version-ressac-$sum" -o $bin.part .) || { print -u2 -- "could not build the VM driver"; return 1 }
  if [[ $name == hcs ]]; then
    (cd $src && env GOTOOLCHAIN=local GOMODCACHE=$cache/gomod GOOS=linux GOARCH=amd64 CGO_ENABLED=0 $cache/go-$go_version/bin/go build \
      -mod=readonly -modcacherw -trimpath -ldflags "-s -w" -o $out/ressac-guest ./guest/ressac-guest) \
      || { print -u2 -- "could not build ressac-guest"; return 1 }
  fi
  if [[ $name == vz ]]; then
    codesign --force --sign - --entitlements $vm_tools_app/scripts/limactl-entitlements.plist $bin.part || return 1
  fi
  # The .part keeps a cut build from ever leaving a half binary under the real name.
  mv $bin.part $bin
  print -r -- $sum > $out/stamp
}

# driver_licences <out_dir> [<cache>] [<name>]: writes the driver's licence files into <out_dir> (lima-NOTICE,
# lima-driver-ressac-<name>-NOTICE.txt, lima-driver-ressac-<name>-THIRD-PARTY.txt), read from the module cache
# build_vm_driver <cache> built it from (default: dist/cache/vm-tools, where package builds it). <name>: vz (default) or hcs.
driver_licences() (
  setopt err_exit pipe_fail
  local out=${1:A} cache=${${2:-$vm_tools_app/dist/cache/vm-tools}:A} name=${3:-vz}
  local -a goenv=(CGO_ENABLED=1)
  [[ $name == hcs ]] && goenv=(GOOS=windows GOARCH=amd64 CGO_ENABLED=0)
  local go=$cache/go-$go_version mod_path mod_version mod_dir go_mods f
  local -a mod_files
  mkdir -p $out
  # Lima's NOTICE (Apache-2.0 4(d)) is not in its release tarball: the driver's module cache has the source.
  # install -m: the module cache is read-only, and a read-only file in the app blocks its updates (0.1.36).
  install -m 644 $cache/gomod/github.com/lima-vm/lima/v2@v$lima_version/NOTICE $out/lima-NOTICE
  {
    print -r -- "lima-driver-ressac-$name is derived from Lima $lima_version pkg/driver/$name (https://github.com/lima-vm/lima),"
    print -r -- "Apache License 2.0 (lima-LICENSE, lima-NOTICE), modified by Ressac. What was copied and every change:"
    print
    if [[ $name == hcs ]]; then
      sed -n '/^## What is copied (hcs)/,$p' $vm_tools_app/vm-driver/README.md
    else
      sed -n '/^## What is copied$/,/^## Rebasing/p' $vm_tools_app/vm-driver/README.md | sed '$d'
    fi
  } > $out/lima-driver-ressac-$name-NOTICE.txt
  grep -q '^## Every change' $out/lima-driver-ressac-$name-NOTICE.txt || { print -u2 -- "no change list in vm-driver/README.md"; exit 1 }
  # The LICENSE/NOTICE of every module the driver links, read from the module cache it was built from.
  go_mods=$(cd $vm_tools_app/vm-driver && env GOTOOLCHAIN=local GOMODCACHE=$cache/gomod $goenv GOFLAGS=-mod=readonly \
    $go/bin/go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' . | sort -u) \
    || { print -u2 -- "go list could not read the VM driver's modules"; exit 1 }
  [[ -n $go_mods ]] || { print -u2 -- "no Go module listed for the VM driver"; exit 1 }
  : > $out/lima-driver-ressac-$name-THIRD-PARTY.txt
  while read -r mod_path mod_version mod_dir; do
    # Any case: some modules name it License (and (#i) does not reach a [cs] class).
    () { setopt localoptions extendedglob; mod_files=($mod_dir/(#i)(licence|license|notice|copying)*(N.)) }
    (( ${#mod_files} )) || { print -u2 -- "no licence file for the Go module $mod_path $mod_version in $mod_dir"; exit 1 }
    { print -r -- "== $mod_path $mod_version =="; for f in $mod_files; do print; cat $f; done; print } >> $out/lima-driver-ressac-$name-THIRD-PARTY.txt
  done <<< $go_mods
  # The Go runtime and standard library are linked in too (BSD-3-Clause); go list gives them no module.
  [[ -f $go/LICENSE ]] || { print -u2 -- "no LICENSE in Go $go_version"; exit 1 }
  { print -r -- "== Go $go_version (standard library and runtime) =="; print; cat $go/LICENSE; print } >> $out/lima-driver-ressac-$name-THIRD-PARTY.txt
)
