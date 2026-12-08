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
`github.com/lima-vm/lima/v2 v2.3.0`, so every dependency (`github.com/Code-Hex/vz/v3 v3.8.0`…) is at Lima's version,
except `github.com/insomniacslk/dhcp` and `golang.org/x/crypto` (with the `golang.org/x` modules they pulled), raised
past security advisories GO-2026-6237 and GO-2026-5932.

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
   `go.mod` match Lima's own `go.mod` (never below the raised ones above: run `govulncheck ./...`), and bump `lima_version` and `-X main.version=<lima>-ressac-` in `scripts/vm-tools.sh`.
4. Build, then boot and stop a machine with the matching stock `limactl`.

# lima-driver-ressac-hcs (Windows)

Lima's `hcs` driver (Hyper-V through the Host Compute Service), built as the external driver `ressac-hcs`
(`vmType: ressac-hcs`). It runs without elevation for a member of `Hyper-V Administrators` (`S-1-5-32-578`).

## What is copied (hcs)

From Lima v2.3.0: `pkg/driver/hcs/{hcs_driver_windows,hcs_api_windows,helper_windows,errors_windows}.go` → `hcs/`,
without `register.go` and Lima's tests. `main_windows.go` is `main_linux.go`'s, waiting on the parent's process handle
(Windows keeps the first parent's pid in `Getppid`).

## Every change (hcs)

- Names: the compute system, HCN network, endpoint and serial pipe are `ressac-<RID>-<sha256(SID)[:4]>-<instance>`
  (`names_windows.go`), never `lima-<instance>`: HCS names are PC-wide. Start, Stop and Delete touch only these names;
  Start first deletes this user's left endpoint and network (a killed driver leaves them).
- `buildVMConfig` takes a `vmConfig`; `Owner` is `Ressac`; it adds `Devices.Plan9.Shares` (one per Lima mount, `m<i>`,
  port 564, flags LinuxMetadata|CaseSensitive, plus ReadOnly for `writable: false`: enforced by the host) and
  `Devices.HvSocket.HvSocketConfig` granting the user's SID (else only an elevated process reaches the guest's vsock).
- `BootScripts`: `05-ressac-guest.sh` writes `ressac-guest` (`guest/ressac-guest`, a static Linux binary shipped next
  to the driver) into the guest's `/run`, loads `hv_sock 9pnet_fd 9p` and mounts each share at its `mountPoint` (`ressac-guest
  mount`): the image stays the same for every system. `mountType` must be `9p` (the default); Lima's own 9p fstab
  lines fail, `nofail`. Then the network (`guestNetwork`): HCN's NAT would give the guest the host's adapter and the
  LAN. 192.168.5.2 goes on `lo` and every TCP connection to it is DNATed to `ressac-guest hostfwd`, which hands it to
  the driver (`hostForward`, hvsocket service of vsock port 5281, this VM only), which connects the host's 127.0.0.1 on
  the original port: the host's loopback at the address Lima's user-mode network gives it on macOS and Linux. Out of
  the uplink, private, shared and link-local destinations are dropped (mangle `RESSAC-LAN`, for the guest and its
  containers; the gateway's DNS and DHCP and the replies of inbound connections kept).
- Normal mode: `GuestAgentConn` dials the guest agent (vsock 2222) through hvsocket, `ForwardGuestAgent` is false.
- SSH: `127.0.0.1:SSHLocalPort` is forwarded to the guest's sshd on the HCN network, and `SSHAddress` is `127.0.0.1`.
  Lima's client never asks an external driver for `InspectStatus` or the guest's address, so `limactl shell` goes to
  127.0.0.1. Features `DynamicSSHAddress`, `StaticSSHPort`, `SkipSocketForwarding` are off.
- `Start` writes `ressac-hcs.pid` with the driver's own pid (Lima reads the machine as Running from it; killing the
  driver ends the machine, `ShouldTerminateOnLastHandleClosed`) and removes a left `ga.sock` (Windows keeps an AF_UNIX
  socket's file after its process dies, and the next bind fails).
- `Stop` closes the compute system handle and the listeners (serial, SSH, host forward); `Idle`; `RunGUI` refuses.
- `getComputeSystemState` returns the properties (`RuntimeId`, the VM id hvsocket addresses).
- `main_windows.go` (`leadGroup`): Lima stops an external driver with `GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid)`
  but starts it without `CREATE_NEW_PROCESS_GROUP`, so the break reached every process on the console and `limactl
  create`, `delete --force` and `stop --force` killed themselves (`STATUS_CONTROL_C_EXIT`). The process Lima starts
  relaunches the driver as a process group leader, writes that pid into `ressac-hcs.drv.pid` once Lima has written its
  own, and only waits. Drop it once Lima starts external drivers in their own group.
- `main_windows.go` (`--stop-machine <instance dir> [--force]`): Lima signals its host agent the same way, which reaches
  only the caller's console, so `limactl stop`, `stop --force` and `delete --force` run from another console than
  `limactl start`'s stop nothing (Ressac runs each limactl in its own). Ressac stops the machine with this instead: it
  attaches to the host agent's console and breaks it (the agent leads its own group), waits up to 3 min, and with
  `--force` or after that terminates the driver and the agent, only when their pids still name limactl and this driver.
