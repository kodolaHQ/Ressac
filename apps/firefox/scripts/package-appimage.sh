#!/bin/zsh
# Builds the Linux AppImage: dist/Ressac-<version>-<arch>.AppImage. Run through scripts/env.sh (`pnpm run package`
# on Linux: scripts/package.sh hands over here). The steps follow scripts/package.sh (macOS, DMG); what differs: no
# signature (an AppImage carries none that a desktop checks), no MAR, and the app folder goes into an AppDir that
# appimagetool packs. Updates as Zen's AppImage (its build.yml): the update information appimagetool embeds and the
# .zsync it writes, for AppImageUpdate, Gear Lever or AppImageLauncher. Firefox's own updater never runs in an AppImage:
# its update mutex lives in the install folder (nsUpdateMutex.cpp), read-only here, so it reports another instance
# handling updates and Réglages › À propos shows no update row.
#
# Built on the architecture it is for (x86_64 or aarch64). What is compiled or taken from a system (node-pty, libgomp)
# comes from a container of the oldest system the AppImage runs on (scripts/linux-natives.sh), never from this machine:
# every shipped program is checked against that glibc floor.
set -euo pipefail
cd "$(dirname "$0")/.."
app_dir=$PWD
repo_root=${app_dir:h:h}
engine=$app_dir/engine
source $app_dir/scripts/platform.sh
objdist=$RESSAC_OBJ/dist
work=$app_dir/dist/package-linux
appdir=$work/AppDir
# The app folder inside the AppImage, and its host (chrome/agent/command.ts: <resources>/ressac-host).
app=$appdir/usr/lib/ressac
host=$app/ressac-host
kernel=$repo_root/packages/kernel
cache=$app_dir/dist/cache

arch=${RESSAC_ARCH:-$(uname -m)}
[[ $arch == arm64 ]] && arch=aarch64
machine=$(uname -m)
[[ $machine == arm64 ]] && machine=aarch64

node_version=v22.23.5
typeset -A node_sha256s=(x86_64 cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8 aarch64 2babb9eb5264860d540849f4b064a6fbdebcdc323657d9d382ce23d313fd5e09)
typeset -A node_archs=(x86_64 x64 aarch64 arm64)
node_dir=node-$node_version-linux-$node_archs[$arch]
node_tar=$node_dir.tar.xz
# appimagetool and the type 2 runtime it prepends, both tagged releases (SHA-256 from GitHub's asset digests).
appimagetool_version=1.9.1
typeset -A appimagetool_sha256s=(x86_64 ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0 aarch64 f0837e7448a0c1e4e650a93bb3e85802546e60654ef287576f46c71c126a9158)
# The oldest system the AppImage runs on: Ubuntu 22.04's glibc. node-pty and libgomp come from that image (by digest).
glibc_floor=2.35
natives_image=docker.io/library/ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb
runtime_version=20251108
typeset -A runtime_sha256s=(x86_64 2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d aarch64 00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444)
source $app_dir/scripts/llama-server.sh
source $app_dir/scripts/vm-tools.sh

step() { print -r -- "==> $*" }
fail() { print -u2 -- "package: $*"; exit 1 }
[[ $arch == $machine ]] || fail "build the $arch AppImage on an $arch machine (node-pty is compiled for it in a container)"
# readelf lists llama-server's libraries, objdump the glibc each program needs: without them both checks pass on nothing.
(( $+commands[objdump] && $+commands[readelf] )) || fail "binutils is missing (objdump, readelf)"
(( $+commands[unzip] )) || fail "unzip is missing (the leak check reads the omni.ja)"
[[ -n $node_sha256s[$arch] ]] || fail "no AppImage for $arch"

# download <file> <url> <sha256>: into $cache once, then checked.
download() {
  local file=$1 url=$2 sum=$3
  mkdir -p $cache
  if [[ ! -f $cache/$file ]]; then
    curl -fL --retry 3 -o $cache/$file.part $url || fail "could not download $file"
    mv $cache/$file.part $cache/$file
  fi
  print -r -- "$sum  $cache/$file" | sha256sum -c - >/dev/null || fail "$file does not match its SHA-256, delete it from $cache and retry"
}

dev_ui_dirty=
restore_dev_ui() {
  step "Restoring the dev UI bundles"
  env -u RESSAC_PACKAGE -u RESSAC_SENTRY_DSN corepack pnpm run build:ui || { print -u2 -- "package: could not restore the dev UI, run build:ui"; exit 1 }
  dev_ui_dirty=
}
scratch=
cleanup() {
  if [[ -n $scratch ]]; then rm -rf $scratch; fi
  if [[ -n $dev_ui_dirty ]]; then restore_dev_ui; fi
}
trap cleanup EXIT

# 1. Version and telemetry, as scripts/package.sh.
version=$(node -p 'require("./package.json").version')
[[ -n $version ]] || fail "no version in package.json"
dsn=${RESSAC_SENTRY_DSN:-}
minidump_url=
if [[ -z $dsn ]]; then
  print -ru2 -- "warning: RESSAC_SENTRY_DSN is empty, packaging without telemetry"
else
  [[ $dsn =~ '^(https?)://([^@/[:space:]]+)@([^/[:space:]]+)/([0-9]+)$' ]] || fail "RESSAC_SENTRY_DSN is not a valid Sentry DSN"
  minidump_url="${match[1]}://${match[3]}/api/${match[4]}/minidump/?sentry_key=${match[2]}"
fi
# As scripts/package.sh: the feed's secret folder, updates.getressac.app/updates/<key>/ (scripts/publish.sh).
update_key=${RESSAC_UPDATE_KEY:-}
[[ -z $update_key || $update_key =~ '^[a-z0-9]{24,64}$' ]] || fail "RESSAC_UPDATE_KEY must be 24 to 64 lowercase letters or digits"
[[ -n $update_key ]] || print -ru2 -- "warning: RESSAC_UPDATE_KEY is empty, packaging without updates"
updates=https://updates.getressac.app/updates/$update_key
# The latest AppImage's name on the server (linux/): its .zsync names it, relative to itself.
latest=Ressac-$arch.AppImage
step "Packaging Ressac $version for Linux $arch"
if [[ -z ${RESSAC_SKIP_FEED_CHECK:-} ]]; then
  step "Feed catalogue"
  node scripts/check-feed-catalogue.ts || fail "dead feeds in the catalogue (shared/feed-catalogue.ts); RESSAC_SKIP_FEED_CHECK=1 skips the check"
fi

# 2. Build, as scripts/package.sh.
export RESSAC_PACKAGE=1
build_id() { grep -s '^BuildID=' $objdist/bin/application.ini || true }
before=$(build_id)
dev_ui_dirty=1
corepack pnpm run build
[[ $(build_id) != "$before" && -n $(build_id) ]] || fail "the build did not run (unimported patches? run engine:import first)"
corepack pnpm run build:host

# 3. mach stages the app folder (dist/ressac) with Firefox's own pages in Ressac's languages.
locales=($(zsh scripts/locales.sh fetch))
step "mach package-multi-locale (en-US $locales)"
(cd $engine && ./mach package-multi-locale --locales en-US $locales)
staged=$objdist/ressac
[[ -x $staged/ressac ]] || fail "mach package did not stage $staged"
rm -rf $work
mkdir -p $app:h
cp -a $staged $app
dev_files=$(find $app \( -iname '*gtest*' -o -name 'xpcshell*' \) -print)
[[ -z $dev_files ]] || fail "test files in the staged app:\n$dev_files"
if grep -q 'mozilla.com' $app/application.ini; then fail "application.ini still points at Mozilla's crash server (mozconfig MOZ_CRASHREPORTER_URL)"; fi
restore_dev_ui

# 4. Node, checked against the hash published on nodejs.org.
step "Node $node_version"
download $node_tar https://nodejs.org/dist/$node_version/$node_tar $node_sha256s[$arch]
scratch=$(mktemp -d)
# Its headers and npm's node-gyp too: node-pty is built against this very Node.
tar -xJf $cache/$node_tar -C $scratch $node_dir/bin/node $node_dir/LICENSE $node_dir/include $node_dir/lib/node_modules/npm
step "Lima, Podman, lima-driver-ressac-ch"
fetch_vm_tools $cache/vm-tools || fail "could not fetch Lima or Podman"
lima_src=$cache/vm-tools/lima-$lima_version
build_vm_driver $cache/vm-tools || fail "could not build the VM driver or its tools"
ch_out=$cache/vm-tools/ressac-ch
step "llama-server $llama_version"
fetch_llama $cache || fail "could not fetch llama-server"
llama_src=$cache/llama-$llama_version

# 5. The bundled host: the layout chrome/agent/command.ts expects (see test/host-bundle.test.ts).
step "ressac-host"
pty=$(realpath $kernel/node_modules/node-pty)
step "node-pty and libgomp (Ubuntu 22.04)"
natives=$scratch/natives
mkdir -p $natives/out $natives/src
# node-pty and its build dependency (node-addon-api, a pnpm symlink next to it), links resolved, without a build of here.
(cd ${pty:h} && tar -chf - --exclude=node-pty/build node-pty node-addon-api) | tar -xf - -C $natives/src
engine_bin=$(vm_container_engine) || fail "no container engine (podman or docker) to build node-pty"
$engine_bin run --rm -v $natives/src:/src:ro,Z -v $scratch/$node_dir:/node:ro,Z -v $natives/out:/out:Z \
  -v $app_dir/scripts/linux-natives.sh:/linux-natives.sh:ro,z $natives_image sh /linux-natives.sh \
  || fail "could not build node-pty in $natives_image"
mkdir -p $host/node_modules/node-pty/build/Release $host/kernel $host/LICENSES $host/llama
cp $scratch/$node_dir/bin/node $host/node
cp $scratch/$node_dir/LICENSE $host/LICENSES/node-LICENSE
# llama-server, its libraries and ggml's CPU backends side by side (its runpath is $ORIGIN); libgomp, which ggml links
# and a desktop may lack, from Ubuntu 22.04 (GPL-3.0 with the GCC Runtime Library Exception): a baseline CPU's.
cp $llama_src/llama-server $llama_src/*.so* $host/llama/
cp $llama_src/LICENSE $host/LICENSES/llama.cpp-LICENSE
cp $natives/out/libgomp.so.1 $host/llama/libgomp.so.1
{
  print -r -- "llama/libgomp.so.1: GCC's OpenMP runtime, from Ubuntu 22.04 ($(grep libgomp1 $natives/out/versions.txt)),"
  print -r -- "GPL-3.0-or-later WITH GCC-exception-3.1, https://gcc.gnu.org. Its copyright file (with the exception's text), then"
  print -r -- "the GPL-3.0."
  print; cat $natives/out/libgomp-copyright; print; cat $natives/out/GPL-3
} > $host/LICENSES/libgomp-NOTICE.txt
# The machine (host/host.ts vmTools), as scripts/package.sh ships it on macOS: Lima's own layout, so limactl finds its
# guest agent (this architecture's only) and templates in share/lima; Podman's remote client; our driver and, in
# ch-tools/ next to it, Cloud Hypervisor, its firmware, virtiofsd and passt (see scripts/vm/build-ch-tools.sh).
# shortcut: this part repeats scripts/package.sh's for the files both ship; one shared function once Windows comes.
mkdir -p $host/vm/bin $host/vm/share/lima $host/vm/libexec/lima
cp $lima_src/bin/limactl $host/vm/bin/
cp $lima_src/share/lima/lima-guestagent.Linux-$arch.gz $host/vm/share/lima/
cp -R $lima_src/share/lima/templates $host/vm/share/lima/
cp $cache/vm-tools/podman-$podman_version/podman $host/vm/podman
cp $app_dir/scripts/vm/lima.yaml $host/vm/lima.yaml
cp $app_dir/scripts/vm/podman-storage.conf $host/vm/podman-storage.conf
cp $ch_out/lima-driver-ressac-ch $host/vm/libexec/lima/
mkdir -p $host/vm/libexec/lima/ch-tools
for f in cloud-hypervisor CLOUDHV.fd virtiofsd passt; do cp $ch_out/ch-tools/$f $host/vm/libexec/lima/ch-tools/; done
[[ ! -f $ch_out/ch-tools/passt.avx2 ]] || cp $ch_out/ch-tools/passt.avx2 $host/vm/libexec/lima/ch-tools/
# Their sources that must go with them: passt's (GPL), virtiofsd's and the LGPL libraries it links.
cp -R $ch_out/ch-tools/sources $host/vm/libexec/lima/ch-tools/sources
cp $ch_out/ch-tools/licenses/ch-tools-LICENSES.txt $host/LICENSES/
# Every vm/ file's SHA-256: host/machine.ts vmToolsCopy keys its copy out of the AppImage mount on this list.
(cd $host/vm && find . -type f ! -name content.sha256 -print0 | sort -z | xargs -0 sha256sum) > $host/vm/content.sha256
cp $lima_src/share/doc/lima/LICENSE $host/LICENSES/lima-LICENSE
# Lima's NOTICE (Apache-2.0 4(d)) is not in its release tarball: the driver's module cache has the source.
install -m 644 $cache/vm-tools/gomod/github.com/lima-vm/lima/v2@v$lima_version/NOTICE $host/LICENSES/lima-NOTICE
# The driver is Ressac's own code (vm-driver/ch); the LICENSE/NOTICE of every module it links, from its module cache.
go_mods=$(cd $app_dir/vm-driver && GOTOOLCHAIN=local GOMODCACHE=$cache/vm-tools/gomod CGO_ENABLED=1 GOFLAGS=-mod=readonly \
  $cache/vm-tools/go-$go_version/bin/go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' . | sort -u) \
  || fail "go list could not read the VM driver's modules"
[[ -n $go_mods ]] || fail "no Go module listed for the VM driver"
third=$host/LICENSES/lima-driver-ressac-ch-THIRD-PARTY.txt
: > $third
while read -r mod_path mod_version mod_dir; do
  () { setopt localoptions extendedglob; mod_files=($mod_dir/(#i)(licence|license|notice|copying)*(N.)) }
  (( ${#mod_files} )) || fail "no licence file for the Go module $mod_path $mod_version in $mod_dir"
  { print -r -- "== $mod_path $mod_version =="; for f in $mod_files; do print; cat $f; done; print } >> $third
done <<< $go_mods
[[ -f $cache/vm-tools/go-$go_version/LICENSE ]] || fail "no LICENSE in Go $go_version"
{ print -r -- "== Go $go_version (standard library and runtime) =="; print; cat $cache/vm-tools/go-$go_version/LICENSE; print } >> $third
# Podman's release carries no LICENSE: it is Apache-2.0 too, the same text as Lima's.
{ print -r -- "Podman $podman_version remote client, https://github.com/containers/podman, Apache License 2.0:"; print; cat $lima_src/share/doc/lima/LICENSE } > $host/LICENSES/podman-LICENSE
# The machine image is downloaded at first use, not shipped; its package list and GPL sources are published next to it.
typeset -A image_keys=(x86_64 x64 aarch64 arm64)
vm_image=$(vm_image_url $app_dir/host/machine.ts $image_keys[$arch])
[[ $vm_image == https://* ]] || fail "no $image_keys[$arch] url in host/machine.ts VM_IMAGES"
cat > $host/LICENSES/machine-image-NOTICE.txt <<NOTICE
Ressac downloads its Linux machine image ($vm_image.raw.zst) at first use: Alpine Linux with Podman
and the workshop image. Each package in it keeps its own license. The list (name, version, origin, aports commit,
license) and the sources of every GPL-licensed package are published next to the image:
  $vm_image.packages.txt
  $vm_image.sources.tar
NOTICE
cp $app_dir/dist-host/host.mjs $host/host.mjs
cp -R $pty/package.json $pty/lib $pty/LICENSE $host/node_modules/node-pty/
cp $natives/out/pty.node $host/node_modules/node-pty/build/Release/
(cd $kernel && git ls-files -z -- templates docker | tar --null -T - -cf -) | tar -xf - -C $host/kernel
[[ -f $host/kernel/docker/workshop.Dockerfile ]] || fail "kernel resources not copied"
(cd $kernel && corepack pnpm licenses list --prod --json) > $scratch/kernel.json
corepack pnpm licenses list --json > $scratch/app.json
node -e '
  const seen = new Map();
  for (const f of process.argv.slice(1)) for (const p of Object.values(JSON.parse(require("fs").readFileSync(f, "utf8"))).flat())
    for (const v of p.versions) seen.set(`${p.name}@${v}`, `${p.name} ${v}  ${p.license}${p.homepage ? "  " + p.homepage : ""}`);
  process.stdout.write([...seen.keys()].sort().map((k) => seen.get(k)).join("\n") + "\n");
' $scratch/kernel.json $scratch/app.json > $host/LICENSES/third-party.txt
[[ -s $host/LICENSES/third-party.txt ]] || fail "empty third-party license list"

# 6. Crash reports go to our Sentry, or nowhere.
crash_section() { sed -n '/^\[Crash Reporter\]/,/^\[/p' $app/application.ini }
if [[ -n $minidump_url ]]; then
  sed -i "/^\[Crash Reporter\]/,/^\[/s|^ServerURL=.*|ServerURL=$minidump_url|" $app/application.ini
  crash_section | grep -xF "ServerURL=$minidump_url" >/dev/null || fail "could not set the crash ServerURL in application.ini"
else
  sed -i '/^\[Crash Reporter\]/,/^\[/s|^Enabled=.*|Enabled=0|' $app/application.ini
  crash_section | grep -x 'Enabled=0' >/dev/null || fail "could not disable the crash reporter in application.ini"
fi

# about:buildconfig lists the compiler with its sysroot, in this machine's ~/.mozbuild (macOS's SDK path is fixed):
# written as ~ in the packaged page.
buildconfig=chrome/toolkit/content/global/buildconfig.html
x=$(mktemp -d)
(cd $x && unzip -q $app/omni.ja $buildconfig) || fail "no $buildconfig in omni.ja"
sed -i "s|$HOME/|~/|g" $x/$buildconfig
(cd $x && zip -q $app/omni.ja $buildconfig) || fail "could not update $buildconfig in omni.ja"
rm -rf $x

# No program may need a glibc above the floor, nor (x86_64) more than the baseline instruction set but those picked by
# CPU at run time: ggml's backends (llama-server) and passt.avx2 (passt).
step "glibc floor ($glibc_floor)"
too_new=
while IFS= read -r -d '' f; do
  [[ $(head -c 4 $f) == $'\x7fELF' ]] || continue
  # || true: a static program has no GLIBC_ symbol, and grep finding none fails the pipe.
  need=$( { objdump -T $f 2>/dev/null | grep -o 'GLIBC_[0-9.]*' || true } | sed 's/GLIBC_//' | sort -uV | tail -1)
  [[ -z $need || $(print -l $need $glibc_floor | sort -V | tail -1) == $glibc_floor ]] || too_new+="$f needs GLIBC_$need"$'\n'
  if [[ $arch == x86_64 && ${f:t} != libggml-cpu-* && ${f:t} != *.avx2 ]] && readelf -n $f 2>/dev/null | grep -q 'x86 ISA used:.*x86-64-v[2-4]'; then
    too_new+="$f is built for x86-64-v2 or above"$'\n'
  fi
done < <(find $app/ressac-host -type f -print0)
[[ -z $too_new ]] || fail "programs beyond the AppImage's floor (glibc $glibc_floor, baseline CPU):\n$too_new"

# 7. No path of this machine may ship.
step "Leak check"
leaks=$(grep -rl --binary-files=text -e "$HOME" -e "$repo_root" $app || true)
# The omni.ja are compressed: grep sees their insides only unzipped.
for omni in $app/omni.ja $app/browser/omni.ja; do
  [[ -f $omni ]] || fail "$omni is missing"
  # No grep -q: it would stop unzip midway, and pipefail would then read the pipe as no match.
  unzip -p $omni | grep -aF -e "$HOME" -e "$repo_root" >/dev/null && leaks+=$'\n'"inside $omni"
done
[[ -z $leaks ]] || fail "this machine's paths ($HOME) found in:\n$leaks"
rm -f $app/distribution/policies.json
if grep -rq DisableAppUpdate $app/distribution 2>/dev/null; then fail "the staged app still disables updates (distribution/)"; fi

# 8. The AppDir: AppRun starts the app (relaunch.ts restarts the AppImage file itself, $APPIMAGE), the desktop entry
# and the icon at the root, as appimagetool wants them, and in usr/share for the desktop's own integration.
step "AppDir"
remoting=$(sed -n 's/^RemotingName=//p' $app/application.ini)
[[ -n $remoting ]] || fail "no RemotingName in application.ini"
cat > $appdir/AppRun <<'APPRUN'
#!/bin/sh
# One profile: Gecko keys a profile to its install folder, and the AppImage mounts in a new one at each launch.
export MOZ_LEGACY_PROFILES=1
exec "${APPDIR:-$(dirname "$(readlink -f "$0")")}/usr/lib/ressac/ressac" "$@"
APPRUN
chmod +x $appdir/AppRun
mkdir -p $appdir/usr/share/applications $appdir/usr/share/icons/hicolor/256x256/apps $appdir/usr/share/icons/hicolor/512x512/apps
# StartupWMClass: the window's class, Gecko's remoting name, so the dock groups the window under this entry.
cat > $appdir/usr/share/applications/ressac.desktop <<DESKTOP
[Desktop Entry]
Type=Application
Name=Ressac
GenericName=Web Browser
GenericName[fr]=Navigateur web
Comment=A browser with an AI agent in its own workshop
Comment[fr]=Un navigateur avec un agent IA dans son propre atelier
Exec=ressac %u
Icon=ressac
Terminal=false
Categories=Network;WebBrowser;
MimeType=text/html;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;
StartupNotify=true
StartupWMClass=$remoting
X-AppImage-Version=$version
DESKTOP
cp $app_dir/configs/branding/ressac/logo256.png $appdir/usr/share/icons/hicolor/256x256/apps/ressac.png
cp $app_dir/configs/branding/ressac/logo512.png $appdir/usr/share/icons/hicolor/512x512/apps/ressac.png
cp $appdir/usr/share/applications/ressac.desktop $appdir/ressac.desktop
cp $app_dir/configs/branding/ressac/logo256.png $appdir/ressac.png
ln -s ressac.png $appdir/.DirIcon

# 9. The AppImage: squashfs (zstd) behind the pinned runtime. appimagetool is itself an AppImage: extracted and run, so
# the build machine needs no FUSE.
step "AppImage"
download appimagetool-$appimagetool_version-$arch.AppImage https://github.com/AppImage/appimagetool/releases/download/$appimagetool_version/appimagetool-$arch.AppImage $appimagetool_sha256s[$arch]
download appimage-runtime-$runtime_version-$arch https://github.com/AppImage/type2-runtime/releases/download/$runtime_version/runtime-$arch $runtime_sha256s[$arch]
chmod +x $cache/appimagetool-$appimagetool_version-$arch.AppImage
out=$app_dir/dist/Ressac-$version-$arch.AppImage
# A stale .zsync from an earlier run must not outlive this one (publish would pair them).
rm -f $out $app_dir/dist/$latest.zsync
# Built under its name on the server: the .zsync names the file by the name it was built under. appimagetool writes
# the .zsync in its current folder.
built=$work/$latest
rm -f $built $built.zsync
upinfo=()
[[ -z $update_key ]] || upinfo=(-u "zsync|$updates/linux/$latest.zsync")
(cd $work && ARCH=$arch APPIMAGE_EXTRACT_AND_RUN=1 $cache/appimagetool-$appimagetool_version-$arch.AppImage --no-appstream \
  --comp zstd $upinfo --runtime-file $cache/appimage-runtime-$runtime_version-$arch $appdir $latest) || fail "appimagetool failed"
[[ -x $built ]] || fail "no AppImage written"
mv $built $out
if [[ -n $update_key ]]; then
  [[ -f $built.zsync ]] || fail "appimagetool wrote no .zsync"
  mv $built.zsync $app_dir/dist/$latest.zsync
fi
step "Done: $out ($(( $(stat -c %s $out) / 1048576 )) MB)"
