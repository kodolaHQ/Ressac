#!/bin/zsh
# Builds and stages the unsigned app: dist/package/Ressac.app, without policies.json (sign.sh writes it, then signs).
# Runs on the Mac (`pnpm run package`) and on the Linux runner that cross-compiles the release.
# RESSAC_SKIP_DRIVER=1 leaves out the VM driver (Go + codesign, Mac only): sign.sh places it from RESSAC_VM_DRIVER_DIR.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/package-env.sh
kernel=$repo_root/packages/kernel

node_version=v22.23.5
node_tar=node-$node_version-darwin-arm64.tar.gz
node_sha256=e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d
# Under dist/ (git-ignored), outside $work: neither the cleanup, the leak check nor the DMG touch it.
node_cache=$app_dir/dist/cache
sentry_cli=@sentry/cli@2.58.6
source $app_dir/scripts/portable.sh
source $app_dir/scripts/llama-server.sh
# The Mac app's VM tools, also when the release's Linux runner stages it.
vm_target=darwin-arm64
source $app_dir/scripts/vm-tools.sh

# The packaged UI build blanks the dev host paths and bakes the DSN into src/ and the dev app: put the dev bundles back once the app is staged.
dev_ui_dirty=
# exit, not return: zsh skips the EXIT trap (the retry) when errexit fires on a function return.
restore_dev_ui() {
  step "Restoring the dev UI bundles"
  env -u RESSAC_PACKAGE -u RESSAC_SENTRY_DSN corepack pnpm run build:ui || { print -u2 -- "package: could not restore the dev UI, run build:ui"; exit 1 }
  dev_ui_dirty=
}
node_x=
cleanup() {
  if [[ -n $node_x ]]; then rm -rf $node_x; fi
  if [[ -n $dev_ui_dirty ]]; then restore_dev_ui; fi
}
trap cleanup EXIT

# 1. Telemetry.
dsn=${RESSAC_SENTRY_DSN:-}
minidump_url=
if [[ -z $dsn ]]; then
  print -ru2 -- "warning: RESSAC_SENTRY_DSN is empty, packaging without telemetry"
else
  # Same transform as parseDsn in shared/telemetry.ts.
  [[ $dsn =~ '^(https?)://([^@/[:space:]]+)@([^/[:space:]]+)/([0-9]+)$' ]] || fail "RESSAC_SENTRY_DSN is not a valid Sentry DSN"
  minidump_url="${match[1]}://${match[3]}/api/${match[4]}/minidump/?sentry_key=${match[2]}"
fi
step "Staging Ressac $version"

# 1b. « Ajouter un flux »'s catalogue ships in the app: a dead feed must be fixed before, not found by testers.
# RESSAC_SKIP_FEED_CHECK=1 for an offline build that goes to nobody.
if [[ -z ${RESSAC_SKIP_FEED_CHECK:-} ]]; then
  step "Feed catalogue"
  node scripts/check-feed-catalogue.ts || fail "dead feeds in the catalogue (shared/feed-catalogue.ts); RESSAC_SKIP_FEED_CHECK=1 skips the check"
fi

# 2. Build. RESSAC_PACKAGE=1 blanks the dev host paths in the store bundle; the DSN is baked in here.
export RESSAC_PACKAGE=1
build_id() { grep -s '^BuildID=' $objdist/bin/application.ini || true }
before=$(build_id)
dev_ui_dirty=1
corepack pnpm run build
# surfer build exits 0 without building when it asks, with no terminal, to go on despite unimported patches.
[[ $(build_id) != "$before" && -n $(build_id) ]] || fail "the build did not run (unimported patches? run engine:import first)"
corepack pnpm run build:host

# 3. mach directly: `surfer package` then wants locales, and its MAR would be built before our signature (mar.sh builds ours).
# Multi-locale: Firefox's own menus and pages in Ressac's languages too.
locales=($(zsh scripts/locales.sh fetch))
step "mach package-multi-locale (en-US $locales)"
(cd $engine && ./mach package-multi-locale --locales en-US $locales)
staged=$objdist/ressac/Ressac.app
[[ -d $staged ]] || fail "mach package did not stage $staged"
rm -rf $work
mkdir -p $work
copy_tree $staged $app
# The icons come from the engine's copy of the branding, refreshed only by engine:import: catch a stale one.
for icon in firefox.icns Assets.car; do
  cmp -s $app_dir/configs/branding/ressac/$icon $res/$icon || fail "$icon in the app differs from configs/branding/ressac (copy it into engine/browser/branding/ressac, or run engine:import, then package again)"
done
dev_files=$(find $app \( -iname '*gtest*' -o -name 'xpcshell*' -o -name .lldbinit \) -print)
[[ -z $dev_files ]] || fail "test files in the staged app:\n$dev_files"
# An incremental build after the rename keeps the old launcher and helpers in dist/bin, and mach package copies them.
old_files=$(find $app -iname '*webaios*' -print)
[[ -z $old_files ]] || fail "old-name files in the staged app (stale build products, delete them from the object directory's dist/bin):\n$old_files"
if grep -q 'mozilla.com' $res/application.ini; then fail "application.ini still points at Mozilla's crash server (mozconfig MOZ_CRASHREPORTER_URL)"; fi
restore_dev_ui

# 4. Node, checked against the hash published on nodejs.org.
step "Node $node_version"
mkdir -p $node_cache
if [[ ! -f $node_cache/$node_tar ]]; then
  curl -fL --retry 3 -o $node_cache/$node_tar.part https://nodejs.org/dist/$node_version/$node_tar || fail "could not download $node_tar"
  mv $node_cache/$node_tar.part $node_cache/$node_tar
fi
sha256_check $node_sha256 $node_cache/$node_tar || fail "$node_tar does not match its SHA-256, delete it from $node_cache and retry"
node_x=$(mktemp -d)
tar -xzf $node_cache/$node_tar -C $node_x node-$node_version-darwin-arm64/bin/node node-$node_version-darwin-arm64/LICENSE
step "llama-server $llama_version"
fetch_llama $node_cache Darwin-arm64 || fail "could not fetch llama-server"
llama_src=$node_cache/llama-$llama_version
step "Lima $lima_version, Podman $podman_version"
fetch_vm_tools $node_cache/vm-tools || fail "could not fetch Lima or Podman"
lima_src=$node_cache/vm-tools/lima-$lima_version
if [[ -z ${RESSAC_SKIP_DRIVER:-} ]]; then
  step "lima-driver-ressac-vz"
  build_vm_driver $node_cache/vm-tools || fail "could not build the VM driver"
fi

# 5. The bundled host: the layout chrome/agent/command.ts expects (see test/host-bundle.test.ts).
step "ressac-host"
pty=$(realpath $kernel/node_modules/node-pty)
mkdir -p $host/node_modules/node-pty/prebuilds $host/kernel $host/LICENSES
cp $node_x/node-$node_version-darwin-arm64/bin/node $host/node
cp $node_x/node-$node_version-darwin-arm64/LICENSE $host/LICENSES/node-LICENSE
# llama-server and its dylibs, side by side (its rpath is @loader_path); the search model is downloaded at first use.
mkdir -p $host/llama
cp $llama_src/llama-server $llama_src/*.dylib $host/llama/
cp $llama_src/LICENSE $host/LICENSES/llama.cpp-LICENSE
# The machine (host/host.ts vmTools): Lima's own layout, so limactl finds its guest agent and templates in share/lima.
# Only the Linux aarch64 guest agent: the machine is Linux on Apple silicon (no macOS guests, no Lima plugins).
mkdir -p $host/vm/bin $host/vm/share/lima
cp $lima_src/bin/limactl $host/vm/bin/
cp $lima_src/share/lima/lima-guestagent.Linux-aarch64.gz $host/vm/share/lima/
cp -R $lima_src/share/lima/templates $host/vm/share/lima/
cp $node_cache/vm-tools/podman-$podman_version/podman $host/vm/podman
cp $app_dir/scripts/vm/lima.yaml $host/vm/lima.yaml
cp $app_dir/scripts/vm/podman-storage.conf $host/vm/podman-storage.conf
cp $lima_src/share/doc/lima/LICENSE $host/LICENSES/lima-LICENSE
if [[ -z ${RESSAC_SKIP_DRIVER:-} ]]; then
  # Our Lima driver (vm-driver/), where host/host.ts vmTools.driver looks for it; LIMA_DRIVERS_PATH points limactl there.
  mkdir -p $host/vm/libexec/lima
  cp $node_cache/vm-tools/ressac-vz/lima-driver-ressac-vz $host/vm/libexec/lima/lima-driver-ressac-vz
  driver_licences $host/LICENSES $node_cache/vm-tools || fail "could not write the VM driver's licences"
fi
# Podman's release zip carries no LICENSE: it is Apache-2.0 too, the same text as Lima's.
{ print -r -- "Podman $podman_version remote client, https://github.com/containers/podman, Apache License 2.0:"; print; cat $lima_src/share/doc/lima/LICENSE } > $host/LICENSES/podman-LICENSE
# The machine image is downloaded at first use, not shipped; its package list and GPL sources are published next to it.
vm_image=$(vm_image_url $app_dir/host/machine.ts arm64)
[[ $vm_image == https://* ]] || fail "no arm64 url in host/machine.ts VM_IMAGES"
cat > $host/LICENSES/machine-image-NOTICE.txt <<NOTICE
Ressac downloads its Linux machine image ($vm_image.raw.zst) at first use: Alpine Linux with Podman
and the workshop image. Each package in it keeps its own license. The list (name, version, origin, aports commit,
license) and the sources of every GPL-licensed package are published next to the image:
  $vm_image.packages.txt
  $vm_image.sources.tar
NOTICE
cp $app_dir/dist-host/host.mjs $host/host.mjs
cp -R $pty/package.json $pty/lib $pty/LICENSE $host/node_modules/node-pty/
cp -R $pty/prebuilds/darwin-arm64 $host/node_modules/node-pty/prebuilds/
# Only the files git tracks (their working-tree content): a stray file left in these folders never ships in the signed app.
(cd $kernel && git ls-files -z -- templates docker | tar --null -T - -cf -) | tar -xf - -C $host/kernel
[[ -f $host/kernel/docker/workshop.Dockerfile ]] || fail "kernel resources not copied"
# Only names, versions, licenses: pnpm's JSON also lists this Mac's install paths.
# firefox-ressac without --prod: its UI and host bundles ship code from its devDependencies.
(cd $kernel && corepack pnpm licenses list --prod --json) > $node_x/kernel.json
corepack pnpm licenses list --json > $node_x/app.json
node -e '
  const seen = new Map();
  for (const f of process.argv.slice(1)) for (const p of Object.values(JSON.parse(require("fs").readFileSync(f, "utf8"))).flat())
    for (const v of p.versions) seen.set(`${p.name}@${v}`, `${p.name} ${v}  ${p.license}${p.homepage ? "  " + p.homepage : ""}`);
  process.stdout.write([...seen.keys()].sort().map((k) => seen.get(k)).join("\n") + "\n");
' $node_x/kernel.json $node_x/app.json > $host/LICENSES/third-party.txt
[[ -s $host/LICENSES/third-party.txt ]] || fail "empty third-party license list"

# 6. Crash reports go to our Sentry, or nowhere.
crash_section() { sed -n '/^\[Crash Reporter\]/,/^\[/p' $res/application.ini }
if [[ -n $minidump_url ]]; then
  sed_inplace "/^\[Crash Reporter\]/,/^\[/s|^ServerURL=.*|ServerURL=$minidump_url|" $res/application.ini
  crash_section | grep -qxF "ServerURL=$minidump_url" || fail "could not set the crash ServerURL in application.ini"
else
  sed_inplace '/^\[Crash Reporter\]/,/^\[/s|^Enabled=.*|Enabled=0|' $res/application.ini
  crash_section | grep -qx 'Enabled=0' || fail "could not disable the crash reporter in application.ini"
fi

# 7. No path of this machine may ship. The dev app's update policy (scripts/dev-policy.sh) does not either: sign.sh
# writes the packaged one.
# A file the user cannot write stops the updater from replacing the app (Ressac never asks to elevate): 0.1.36 shipped one.
ro=$(find $app ! -perm -u+w -print -quit)
[[ -z $ro ]] || fail "read-only in the app, updates would stop: $ro"
step "Leak check"
leak_rc=0
leaks=$(leak_check $app $leak_paths) || leak_rc=$?
(( leak_rc != 2 )) || fail "the leak check could not run on $app"
(( leak_rc == 0 )) || fail "build-machine paths ($leak_paths) found in:\n$leaks"
rm -f $res/distribution/policies.json

# 8. Native crash symbols (optional).
if [[ -n ${SENTRY_AUTH_TOKEN:-} && -n ${SENTRY_ORG:-} && -n ${SENTRY_PROJECT:-} ]]; then
  step "Uploading symbols"
  (cd $engine && ./mach buildsymbols)
  npx --yes $sentry_cli debug-files upload --org $SENTRY_ORG --project $SENTRY_PROJECT $objdist/crashreporter-symbols
else
  print -ru2 -- "warning: SENTRY_AUTH_TOKEN, SENTRY_ORG or SENTRY_PROJECT unset, native crashes will not be symbolicated"
fi
step "Staged: $app"
