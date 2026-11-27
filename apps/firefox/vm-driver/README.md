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

- `vz/vz_driver_darwin.go`: `Info().Name` is `"ressac-vz"` instead of `"vz"`. `Stop`: when `ressac-vz.save` exists,
  `saveVM` and return; any save failure falls back to the stock shutdown (or returns at once when VZ already ended
  the VM, as on a full disk).
- `vz/vm_darwin.go`: `startVM` removes `ressac-vz.save`, then `Take`s a saved state matching the current fingerprint:
  restore (`restoreVM`, `holdBalloonAfterRestore`, `watchRestoredGuest`) or cold boot. A cold boot copies `cidata.iso` to
  `ressac-vz.cidata.iso`; a failed restore rewrites that copy from `cidata.iso` and cold boots the same VM. The state
  goroutine ignores a stale Stopped notice (state not Stopped any more). `attachDisks` attaches `ressac-vz.cidata.iso`
  instead of `cidata.iso`.
- `vz/version.go` (new): `DriverVersion`, set by `main` from `main.version` (`-X main.version=2.3.0-ressac-<source hash>`).
- `vz/state.go` (new): saved-state files, fingerprint, atomic commit, take-once.
- `vz/save_restore_arm64.go` (new, adapted from the draft lima-vm/lima#2900): `saveVM` (pause, save to `.part`, stop,
  commit), `restoreVM`, `holdBalloonAfterRestore` (target `min(max(memory/2, 768 MiB), memory)`, kept: any deflate
  is charged back to the VM's footprint in full).
  `vz/save_restore_other.go`: the same, failing, off Apple silicon.
- `vz/restore_darwin.go` (new): `watchRestoredGuest`. Over ssh, `markRestoredGuestReady` writes this start's instance
  id (read from `cidata.iso`) into `/run/lima-ssh-ready` and `/run/lima-boot-done`, which Lima's host agent waits for,
  and reads them back; if that fails the VM is stopped, so `limactl start` fails in seconds instead of Lima's 10 min
  (Ressac starts again: cold). Then, while the balloon is held, the guest's MemAvailable is read every 5 s and the
  balloon deflated once, for good, under 192 MiB. Before a save, `deflateForSave` ends that watcher and empties the
  balloon (guest `nr_balloon_pages` 0, at most 3 s): a state saved inflated would restore with the whole guest RAM
  charged. `Idle`.
- `main.go`: on SIGTERM with no VM running, exit at once. Lima 2.3.0's server otherwise waits on the open Start stream
  and the host agent SIGKILLs the driver 10 s later (every `limactl stop` took 13 s instead of 3).

`scripts/vm/pause-check.sh <image.raw>` checks all of this on a real machine (not run by CI).

## Rebasing on a new Lima

1. Extract the new Lima source tarball into an empty scratch folder; copy its `pkg/driver/vz/*.go` and `boot.Linux/`
   over `vz/` (drop `register.go`), and its `LICENSE`.
2. Apply every change above again (check `git diff` on `vz/` against the previous copy).
3. Set the new version in `go.mod`, run `GOTOOLCHAIN=local go mod tidy` with the pinned Go, check that the versions in
   `go.mod` match Lima's own `go.mod`, and bump `lima_version` and `-X main.version=<lima>-ressac-` in `scripts/vm-tools.sh`.
4. Build, then boot and stop a machine with the matching stock `limactl`.
