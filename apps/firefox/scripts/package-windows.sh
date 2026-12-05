#!/bin/zsh
# Builds the Windows x64 app on Linux: dist/Ressac-<version>-win64.zip, the app folder, and
# dist/Ressac-<version>-win64-setup.exe, Firefox's NSIS installer around it. Run through scripts/env.sh with SURFER_PLATFORM=win32 (`SURFER_PLATFORM=win32 pnpm run package`:
# scripts/package.sh hands over here). The steps follow scripts/package-appimage.sh; what differs: Windows' Node and
# llama-server, node-pty's prebuilt Windows binaries, and the machine's tools for Hyper-V (ressac-hcs).
# shortcut: no MAR and no signature: SmartScreen warns testers.
set -euo pipefail
cd "$(dirname "$0")/.."
app_dir=$PWD
repo_root=${app_dir:h:h}
engine=$app_dir/engine
source $app_dir/scripts/platform.sh
objdist=$RESSAC_OBJ/dist
work=$app_dir/dist/package-windows
# The app folder (GreD: chrome/agent/command.ts finds the host in <it>/ressac-host).
app=$work/Ressac
host=$app/ressac-host
kernel=$repo_root/packages/kernel
cache=$app_dir/dist/cache

node_version=v22.23.5
node_dir=node-$node_version-win-x64
node_zip=$node_dir.zip
node_sha256=4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3
source $app_dir/scripts/llama-server.sh
vm_target=windows-x86_64
source $app_dir/scripts/vm-tools.sh

step() { print -r -- "==> $*" }
fail() { print -u2 -- "package: $*"; exit 1 }
[[ $RESSAC_SYSTEM == Windows ]] || fail "run with SURFER_PLATFORM=win32"
(( $+commands[zip] && $+commands[unzip] )) || fail "zip or unzip is missing"

# download <file> <url> <sha256>: into $cache once, then checked.
download() {
  local file=$1 url=$2 sum=$3
  mkdir -p $cache
  if [[ ! -f $cache/$file ]]; then
    curl -fL --retry 3 -o $cache/$file.part $url || fail "could not download $file"
    mv $cache/$file.part $cache/$file
  fi
  sha256_check $sum $cache/$file || fail "$file does not match its SHA-256, delete it from $cache and retry"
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

# 1. Version and telemetry, as scripts/package-appimage.sh.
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
step "Packaging Ressac $version for Windows x64"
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
[[ -f $staged/ressac.exe ]] || fail "mach package did not stage $staged"
rm -rf $work
mkdir -p $work
cp -a $staged $app
# The icon comes from the engine's copy of the branding, refreshed only by engine:import, and the build does not
# rebuild ressac.exe's resources when it changes (engine:import's copy is always newer): catch a stale one.
cmp -s $app_dir/configs/branding/ressac/firefox.ico $engine/browser/branding/ressac/firefox.ico \
  || fail "firefox.ico in the engine differs from configs/branding/ressac (run engine:import, delete $RESSAC_OBJ/browser/app/ressac.exe.res, then package again)"
# The .ico holds the logo's PNGs as they are: the 256 px one must be inside ressac.exe.
python3 -c 'import sys; sys.exit(open(sys.argv[2], "rb").read() not in open(sys.argv[1], "rb").read())' $app/ressac.exe $app_dir/configs/branding/ressac/logo256.png \
  || fail "ressac.exe has an old icon (delete $RESSAC_OBJ/browser/app/ressac.exe.res, then package again)"
dev_files=$(find $app \( -iname '*gtest*' -o -iname 'xpcshell*' -o -iname '*.pdb' \) -print)
[[ -z $dev_files ]] || fail "test or debug files in the staged app:\n$dev_files"
[[ -f $app/vcruntime140.dll && -f $app/msvcp140.dll ]] || fail "MSVC's runtime is not in the app (configs/windows/mozconfig --with-redist)"
if grep -q 'mozilla.com' $app/application.ini; then fail "application.ini still points at Mozilla's crash server (mozconfig MOZ_CRASHREPORTER_URL)"; fi
restore_dev_ui

# 4. Node and llama-server, checked against their published hashes.
step "Node $node_version"
download $node_zip https://nodejs.org/dist/$node_version/$node_zip $node_sha256
scratch=$(mktemp -d)
unzip -q $cache/$node_zip $node_dir/node.exe $node_dir/LICENSE -d $scratch || fail "could not extract $node_zip"
step "llama-server $llama_version"
fetch_llama $cache Windows-x86_64 || fail "could not fetch llama-server"
llama_src=$cache/llama-$llama_version

# 5. The bundled host: the layout chrome/agent/command.ts expects (see test/host-bundle.test.ts).
step "ressac-host"
pty=$(realpath $kernel/node_modules/node-pty)
mkdir -p $host/node_modules/node-pty/prebuilds/win32-x64 $host/kernel $host/LICENSES $host/llama
cp $scratch/$node_dir/node.exe $host/node.exe
cp $scratch/$node_dir/LICENSE $host/LICENSES/node-LICENSE
# llama-server, its DLLs and ggml's CPU backends side by side (Windows looks next to the program first), with MSVC's
# runtime it links: a fresh Windows has none, and the app's copy is not on llama-server's search path.
cp $llama_src/*.exe $llama_src/*.dll $host/llama/
cp $app/vcruntime140*.dll $app/msvcp140*.dll $host/llama/
cp $llama_src/LICENSE $host/LICENSES/llama.cpp-LICENSE
cp $llama_src/LICENSE-LLVM-OpenMP $host/LICENSES/libomp-LICENSE
cp $app_dir/dist-host/host.mjs $host/host.mjs
cp -R $pty/package.json $pty/lib $pty/LICENSE $host/node_modules/node-pty/
# node-pty's prebuilt Windows binaries (ConPTY and winpty), without their debug symbols.
(cd $pty/prebuilds/win32-x64 && tar --exclude='*.pdb' -cf - .) | tar -xf - -C $host/node_modules/node-pty/prebuilds/win32-x64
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

# The machine (host/machine.ts shippedVmTools): Lima's own layout, so limactl finds its guest agent and templates in
# share/lima; Podman's remote client; our driver and, next to it, the guest's ressac-9p-mount. Its own cache: the Linux
# build's tools live in vm-tools/.
step "Lima, Podman, lima-driver-ressac-hcs"
vm_cache=$cache/vm-tools-win
fetch_vm_tools $vm_cache || fail "could not fetch Lima or Podman"
build_vm_driver $vm_cache || fail "could not build the VM driver"
lima_src=$vm_cache/lima-$lima_version
mkdir -p $host/vm/bin $host/vm/share/lima $host/vm/libexec/lima
cp $lima_src/bin/limactl.exe $host/vm/bin/
cp $lima_src/share/lima/lima-guestagent.Linux-x86_64.gz $host/vm/share/lima/
cp -R $lima_src/share/lima/templates $host/vm/share/lima/
cp $vm_cache/podman-$podman_version/podman.exe $host/vm/podman.exe
cp $app_dir/scripts/vm/lima.yaml $host/vm/lima.yaml
cp $app_dir/scripts/vm/podman-storage.conf $host/vm/podman-storage.conf
cp $app_dir/scripts/windows/hyperv-setup.ps1 $host/vm/hyperv-setup.ps1
cp $vm_cache/ressac-hcs/lima-driver-ressac-hcs.exe $vm_cache/ressac-hcs/ressac-9p-mount $host/vm/libexec/lima/
cp $lima_src/share/doc/lima/LICENSE $host/LICENSES/lima-LICENSE
driver_licences $host/LICENSES $vm_cache hcs || fail "could not write the VM driver's licences"
# Podman's release carries no LICENSE: it is Apache-2.0 too, the same text as Lima's.
{ print -r -- "Podman $podman_version remote client, https://github.com/containers/podman, Apache License 2.0:"; print; cat $lima_src/share/doc/lima/LICENSE } > $host/LICENSES/podman-LICENSE
# The machine image is downloaded at first use, not shipped; its package list and GPL sources are published next to it.
vm_image=$(vm_image_url $app_dir/host/machine.ts x64)
[[ $vm_image == https://* ]] || fail "no x64 url in host/machine.ts VM_IMAGES"
cat > $host/LICENSES/machine-image-NOTICE.txt <<NOTICE
Ressac downloads its Linux machine image ($vm_image.raw.zst) at first use: Alpine Linux with Podman
and the workshop image. Each package in it keeps its own license. The list (name, version, origin, aports commit,
license) and the sources of every GPL-licensed package are published next to the image:
  $vm_image.packages.txt
  $vm_image.sources.tar
NOTICE

# 6. Crash reports go to our Sentry, or nowhere.
crash_section() { sed -n '/^\[Crash Reporter\]/,/^\[/p' $app/application.ini }
if [[ -n $minidump_url ]]; then
  sed -i "/^\[Crash Reporter\]/,/^\[/s|^ServerURL=.*|ServerURL=$minidump_url|" $app/application.ini
  crash_section | grep -xF "ServerURL=$minidump_url" >/dev/null || fail "could not set the crash ServerURL in application.ini"
else
  sed -i '/^\[Crash Reporter\]/,/^\[/s|^Enabled=.*|Enabled=0|' $app/application.ini
  crash_section | grep -x 'Enabled=0' >/dev/null || fail "could not disable the crash reporter in application.ini"
fi

# about:buildconfig names the compilers and the Windows SDK in this machine's ~/.mozbuild: written as ~ there.
buildconfig=chrome/toolkit/content/global/buildconfig.html
x=$(mktemp -d)
(cd $x && unzip -q $app/omni.ja $buildconfig) || fail "no $buildconfig in omni.ja"
sed -i "s|$HOME/|~/|g" $x/$buildconfig
(cd $x && zip -q $app/omni.ja $buildconfig) || fail "could not update $buildconfig in omni.ja"
rm -rf $x

# 7. No path of this machine may ship.
step "Leak check"
leaks=$(grep -rl --binary-files=text -e "$HOME" -e "$repo_root" $app || true)
for omni in $app/omni.ja $app/browser/omni.ja; do
  [[ -f $omni ]] || fail "$omni is missing"
  # No grep -q: it would stop unzip midway, and pipefail would then read the pipe as no match.
  unzip -p $omni | grep -aF -e "$HOME" -e "$repo_root" >/dev/null && leaks+=$'\n'"inside $omni"
done
[[ -z $leaks ]] || fail "this machine's paths ($HOME) found in:\n$leaks"
rm -f $app/distribution/policies.json
if grep -rq DisableAppUpdate $app/distribution 2>/dev/null; then fail "the staged app still disables updates (distribution/)"; fi

# 8. The zip: a Ressac folder to unpack anywhere but ~\Ressac, Ressac's data folder.
out=$app_dir/dist/Ressac-$version-win64.zip
rm -f $out
(cd $work && zip -qry $out Ressac) || fail "could not write $out"
step "Done: $out ($(( $(stat -c %s $out) / 1048576 )) MB)"

# 9. The installers, as Mozilla's own (`mach repackage installer`): Firefox's NSIS setup.exe, the zip's Ressac folder
# as its `core` in a 7-Zip archive, behind 7-Zip's self-extractor. One per language of the app, as Firefox ships them:
# en-US from the engine, the others from the l10n folder scripts/locales.sh fills. What Firefox's would show is
# Ressac's: surfer writes Zen's addresses into branding.nsi (Windows' installed apps), the version is the engine's
# (surfer.json displayVersion, which never moves for a Ressac release), the wizard and the file carry Firefox's icon.
python3 -c 'import pefile, PIL' 2>/dev/null || fail "python3 needs pefile and pillow (scripts/installer-icon.py)"
nsi=$engine/browser/branding/ressac/branding.nsi
sed -i -E 's#https://(www\.)?zen-browser\.app[^"]*#https://getressac.app#; s#https://github\.com/zen-browser/[^"]*#https://getressac.app#' $nsi
if grep -qi zen $nsi; then fail "Zen's addresses left in $nsi"; fi
python3 $app_dir/scripts/installer-icon.py $engine/other-licenses/7zstub/firefox/7zSD.Win32.sfx $app_dir/configs/branding/ressac \
  $work/7zSD.Win32.sfx || fail "could not put the logo on the self-extractor"
nsis=$RESSAC_OBJ/browser/installer/windows
l10n=$(sed -n 's/^L10NBASEDIR = //p' $RESSAC_OBJ/config/autoconf.mk)
for locale in en-US $locales; do
  step "Installer ($locale)"
  strings=()
  if [[ $locale != en-US ]]; then
    [[ -f $l10n/$locale/browser/installer/nsisstrings.properties ]] || fail "no $locale installer strings in $l10n (scripts/locales.sh fetch)"
    strings=(PPL_LOCALE_ARGS=$l10n/$locale/browser/installer)
  fi
  make -C $nsis stage_installer AB_CD=$locale $strings || fail "could not stage the $locale installer"
  sed -i "s/^!define AppVersion .*/!define AppVersion \"$version\"/" $nsis/instgen/defines.nsi
  grep -qx "!define AppVersion \"$version\"" $nsis/instgen/defines.nsi || fail "could not set the installer's version"
  cp $app_dir/configs/branding/ressac/firefox.ico $nsis/instgen/setup.ico
  # MAKE=true: the rule would stage again first, and undo the two changes above.
  make -C $nsis instgen/setup.exe MAKE=true || fail "could not build the $locale setup.exe"
  installer=$app_dir/dist/Ressac-$version-win64-setup-${locale%%-*}.exe
  rm -f $installer
  (cd $engine && ./mach repackage installer --tag browser/installer/windows/app.tag \
    --setupexe $app_dir/$nsis/instgen/setup.exe --package $out --package-name Ressac \
    --sfx-stub $work/7zSD.Win32.sfx --use-upx --output $installer) || fail "could not build the $locale installer"
  step "Done: $installer ($(( $(stat -c %s $installer) / 1048576 )) MB)"
done
