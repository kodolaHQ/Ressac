#!/bin/zsh
# Proves the workshop's protections on the real machine: starts it from the built image (dist/vm, or RESSAC_VM_IMAGE_URL
# + RESSAC_VM_IMAGE_SHA256) in a throwaway LIMA_HOME and RESSAC_ROOT, runs security-check.ts (the kernel's integration
# tests on the machine engine, then one PASS/FAIL line per check, then measurements), and deletes everything at the end.
# Never touches ~/.ressac-vm, ~/.lima, ~/Ressac or Docker. Exits 1 on any FAIL, 2 when the forward checks were skipped.
# Needs: the Mac's 127.0.0.1:5300-5319 free (a running Docker workshop holds them), internet (npm, api.anthropic.com).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
app=$(cd "$here/../.." && pwd)
repo=$(cd "$app/../.." && pwd)
source "$app/scripts/vm-tools.sh"
fetch_vm_tools "$app/dist/cache/vm-tools"

if [ -z "${RESSAC_VM_IMAGE_URL:-}" ]; then
  zst=$(ls "$app"/dist/vm/ressac-vm-*.raw.zst(om[1]))
  RESSAC_VM_IMAGE_URL=file://$zst
  RESSAC_VM_IMAGE_SHA256=$(vm_tools_sha256 <"$zst" | cut -d' ' -f1)
fi

# A short path: the instance's sockets must stay under macOS's 104 bytes (108 on Linux).
tmp=$(mktemp -d "$([ -d /private/tmp ] && echo /private/tmp || echo /tmp)/rsc.XXXXXX")
export LIMA_HOME=$tmp/l RESSAC_ROOT=$tmp/r
cleanup() {
  "$app/dist/cache/vm-tools/lima-$lima_version/bin/limactl" delete --force ressac >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT INT TERM
mkdir -p "$LIMA_HOME" "$RESSAC_ROOT"

export RESSAC_VM_IMAGE_URL RESSAC_VM_IMAGE_SHA256 RESSAC_CONTAINER_PORTS=5300-5319
export RESSAC_LIMACTL=$app/dist/cache/vm-tools/lima-$lima_version/bin/limactl
export RESSAC_PODMAN=$app/dist/cache/vm-tools/podman-$podman_version/podman
export RESSAC_VM_TEMPLATE=$here/lima.yaml
# As host/host.ts: Ressac's storage.conf, never the host's own (podman-storage.conf).
export CONTAINERS_STORAGE_CONF=$here/podman-storage.conf
# RESSAC_VM_DRIVER=<lima-driver-ressac-vz>: the app's macOS 14+ machine. Linux always runs the machine through
# lima-driver-ressac-ch, built here. The script's own limactl calls need to find it too.
if [[ $vm_host == linux-* && -z ${RESSAC_VM_DRIVER:-} ]]; then
  build_vm_driver "$app/dist/cache/vm-tools"
  RESSAC_VM_DRIVER=$app/dist/cache/vm-tools/ressac-ch/lima-driver-ressac-ch
fi
[[ -n ${RESSAC_VM_DRIVER:-} ]] && export RESSAC_VM_DRIVER LIMA_DRIVERS_PATH=$RESSAC_VM_DRIVER
unset RESSAC_CONTAINER
"$repo/packages/kernel/node_modules/.bin/tsx" "$here/security-check.ts"
