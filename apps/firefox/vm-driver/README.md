# lima-driver-ressac-vz

Lima's `vz` driver (Virtualization.framework), built as an external Lima driver named `ressac-vz`, so Ressac can change
how its machine starts and stops without forking all of Lima. The stock `limactl` finds it through `LIMA_DRIVERS_PATH`
and runs it for `vmType: ressac-vz`.

Built by `build_vm_driver` in `scripts/vm-tools.sh` (`corepack pnpm --filter firefox-ressac run vm-driver`) with the
pinned Go, into `dist/cache/vm-tools/ressac-vz/`, ad hoc signed with `scripts/limactl-entitlements.plist`.

## What is copied

From Lima v2.3.0 (`https://github.com/lima-vm/lima/archive/refs/tags/v2.3.0.tar.gz`):
- `pkg/driver/vz/*.go` and `pkg/driver/vz/boot.Linux/` → `vz/`, without `register.go` (it registers the driver inside
  `limactl`; here it is served on its own).
- `LICENSE` (Apache-2.0).

`main.go` is Lima's `cmd/lima-driver-vz/main_darwin.go` with the version line. `go.mod` requires only
`github.com/lima-vm/lima/v2 v2.3.0`, so every dependency (`github.com/Code-Hex/vz/v3 v3.8.0`…) is at Lima's version.

## Every change

- `vz/vz_driver_darwin.go`: `Info().Name` is `"ressac-vz"` instead of `"vz"`; its header line says so (`// Modified by Ressac: ...`).
- `vz/version.go` (new): `DriverVersion`, set by `main` from `main.version` (`-X main.version=2.3.0-ressac-<source hash>`).

## Rebasing on a new Lima

1. Extract the new Lima source tarball into an empty scratch folder; copy its `pkg/driver/vz/*.go` and `boot.Linux/`
   over `vz/` (drop `register.go`), and its `LICENSE`.
2. Apply every change above again (check `git diff` on `vz/` against the previous copy).
3. Set the new version in `go.mod`, run `GOTOOLCHAIN=local go mod tidy` with the pinned Go, check that the versions in
   `go.mod` match Lima's own `go.mod`, and bump `lima_version` and `-X main.version=<lima>-ressac-` in `scripts/vm-tools.sh`.
4. Build, then boot and stop a machine with the matching stock `limactl`.
