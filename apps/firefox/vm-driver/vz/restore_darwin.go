//go:build darwin && !no_vz

// SPDX-License-Identifier: Apache-2.0

// Ressac: not from Lima. What a restored guest needs from the driver beyond VZ's restore.

package vz

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/Code-Hex/vz/v3"
	"github.com/sirupsen/logrus"

	"github.com/lima-vm/lima/v2/pkg/limatype"
	"github.com/lima-vm/lima/v2/pkg/limatype/filenames"
	"github.com/lima-vm/lima/v2/pkg/sshutil"
)

func copyFile(from, to string) error {
	data, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	return os.WriteFile(to, data, 0o644)
}

// The cidata files are stored as is in the ISO, so the id reads as plain bytes.
var iidPattern = regexp.MustCompile(`LIMA_CIDATA_IID=(iid-[0-9]+)`)

func cidataIID(iso string) (string, error) {
	data, err := os.ReadFile(iso)
	if err != nil {
		return "", err
	}
	m := iidPattern.FindSubmatch(data)
	if m == nil {
		return "", errors.New("no LIMA_CIDATA_IID in " + iso)
	}
	return string(m[1]), nil
}

// guestSSH runs one command in the guest over the instance's ssh config (no control master), bounded in time:
// a paused or dying guest must not hold the caller.
func guestSSH(ctx context.Context, inst *limatype.Instance, command string) ([]byte, error) {
	sshExe, err := sshutil.NewSSHExe()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// ssh joins its arguments into one remote command line: pass the command as one argument.
	args := append(sshutil.DisableControlMasterOptsFromSSHArgs(sshExe.Args), "-F", inst.SSHConfigFile, inst.Hostname, "--", command)
	return exec.CommandContext(ctx, sshExe.Exe, args...).Output() // stdout only: ssh warnings go to stderr
}

func sleepCtx(ctx context.Context, d time.Duration) bool {
	select {
	case <-time.After(d):
		return true
	case <-ctx.Done():
		return false
	}
}

// markRestoredGuestReady writes this start's instance id where Lima's host agent waits for it (its « user session »
// and « boot scripts » requirements): a restored guest ran its boot scripts with the id of the start it booted in,
// and limactl start would wait 10 minutes for them. It reads the files back: only the host agent's check counts.
func markRestoredGuestReady(ctx context.Context, inst *limatype.Instance) error {
	iid, err := cidataIID(filepath.Join(inst.Dir, filenames.CIDataISO))
	if err != nil {
		return err
	}
	cmd := "sudo sh -c 'echo " + iid + " | tee /run/lima-ssh-ready /run/lima-boot-done >/dev/null'; cat /run/lima-ssh-ready /run/lima-boot-done"
	var out []byte
	for range 15 {
		if out, err = guestSSH(ctx, inst, cmd); err == nil && string(out) == iid+"\n"+iid+"\n" {
			logrus.Infof("vz: restored guest marked ready for %s", iid)
			return nil
		}
		if !sleepCtx(ctx, time.Second) {
			return ctx.Err()
		}
	}
	if err == nil {
		err = errors.New("the guest kept another instance id")
	}
	// Only a size from the guest reaches the log, never its output.
	return fmt.Errorf("%w (read back %d bytes)", err, len(out))
}

var memAvailablePattern = regexp.MustCompile(`(?m)^MemAvailable:[ \t]+([0-9]{1,15}) kB$`)

// memAvailable parses MemAvailable (bytes) out of /proc/meminfo.
func memAvailable(meminfo []byte) (uint64, bool) {
	m := memAvailablePattern.FindSubmatch(meminfo)
	if m == nil {
		return 0, false
	}
	kb, err := strconv.ParseUint(string(m[1]), 10, 64)
	return kb << 10, err == nil
}

// lowMemAvailable is when the held balloon is let go: the guest is about to run short.
const lowMemAvailable = 192 << 20

// balloonHold is the balloon a restore inflated, until it is let go: by the guest running short, or before a save.
type balloonHold struct {
	mu      sync.Mutex
	release func() // nil once let go
	stop    chan struct{}
	once    sync.Once
}

func newBalloonHold(release func()) *balloonHold {
	return &balloonHold{release: release, stop: make(chan struct{})}
}

// letGo deflates the balloon, once; false when it already was.
func (h *balloonHold) letGo() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.release == nil {
		return false
	}
	h.release()
	h.release = nil
	return true
}

var balloonPagesPattern = regexp.MustCompile(`(?m)^nr_balloon_pages ([0-9]{1,15})$`)

func balloonPages(vmstat []byte) (uint64, bool) {
	m := balloonPagesPattern.FindSubmatch(vmstat)
	if m == nil {
		return 0, false
	}
	n, err := strconv.ParseUint(string(m[1]), 10, 64)
	return n, err == nil
}

// deflateForSave empties the balloon before a save. A state saved with its balloon inflated restores with the whole
// guest RAM charged, and the restore's same-size target inflates nothing: every other restore cost the full guest
// size. Deflating costs nothing here, a restored VM's pages are charged already and it stops right after.
// It waits for the guest's nr_balloon_pages to reach 0, at most 3 s, then the save goes on either way.
func (h *balloonHold) deflateForSave(ctx context.Context, inst *limatype.Instance) {
	if h == nil {
		return
	}
	h.once.Do(func() { close(h.stop) })
	h.letGo() // already let go by the watcher: still wait for the guest to finish deflating
	waitBalloonEmpty(ctx, 3*time.Second, func(c context.Context) ([]byte, error) { return guestSSH(c, inst, "cat /proc/vmstat") })
}

// waitBalloonEmpty polls the guest's /proc/vmstat until nr_balloon_pages is 0, for at most limit in all (a hung guest
// must not hold the stop). It returns how it ended: "empty", "unknown" (no such line: nothing to wait on), "timeout"
// or "cancelled" (the caller's context, silently).
func waitBalloonEmpty(ctx context.Context, limit time.Duration, vmstat func(context.Context) ([]byte, error)) string {
	cctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	t0 := time.Now()
	pages, read := uint64(0), false
	for {
		if out, err := vmstat(cctx); err == nil {
			if pages, read = balloonPages(out); !read {
				logrus.Info("vz: the guest reports no balloon pages, saving without waiting")
				return "unknown"
			}
			if pages == 0 {
				logrus.Infof("vz: balloon emptied for the save in %s", time.Since(t0).Round(time.Millisecond))
				return "empty"
			}
		}
		if !sleepCtx(cctx, 100*time.Millisecond) || cctx.Err() != nil {
			if ctx.Err() != nil {
				return "cancelled"
			}
			logrus.Warnf("vz: balloon not empty after %s (%d pages, read %t), saving anyway", time.Since(t0).Round(time.Millisecond), pages, read)
			return "timeout"
		}
	}
}

// watchRestoredGuest marks the restored guest ready, or stops it so that limactl start fails in seconds (Ressac then
// starts again, cold: the state is gone). Then, while a balloon is held, it reads the guest's MemAvailable every 5 s
// and deflates once, for good, when it falls under 192 MiB; a save (deflateForSave) ends it first.
func watchRestoredGuest(ctx context.Context, vm *vz.VirtualMachine, inst *limatype.Instance, sshReady <-chan any, hold *balloonHold) {
	select {
	case <-sshReady:
	case <-ctx.Done():
		return
	}
	if err := markRestoredGuestReady(ctx, inst); err != nil {
		logrus.WithError(err).Warn("vz: could not mark the restored guest ready, stopping it")
		if vm.CanStop() {
			_ = vm.Stop()
		}
		return
	}
	if hold == nil {
		return
	}
	warned := false
	for {
		select {
		case <-time.After(5 * time.Second):
		case <-hold.stop:
			return
		case <-ctx.Done():
			return
		}
		switch vm.State() {
		case vz.VirtualMachineStateStopped, vz.VirtualMachineStateError:
			return
		case vz.VirtualMachineStateRunning:
		default:
			continue // pausing for a save
		}
		out, err := guestSSH(ctx, inst, "cat /proc/meminfo")
		avail, ok := memAvailable(out)
		if err != nil || !ok {
			if !warned {
				warned = true
				logrus.WithError(err).Info("vz: cannot read the guest's MemAvailable yet, polling on")
			}
			continue
		}
		if avail < lowMemAvailable {
			if hold.letGo() {
				logrus.Infof("vz: guest MemAvailable %d MiB, deflating the balloon", avail>>20)
			}
			return
		}
	}
}

// Idle reports whether no VM runs in this driver process: never started, stopped or saved.
func (l *LimaVzDriver) Idle() bool {
	if l.machine == nil {
		return true
	}
	s := l.machine.State()
	return s == vz.VirtualMachineStateStopped || s == vz.VirtualMachineStateError
}
