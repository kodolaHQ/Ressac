//go:build darwin && !no_vz

// SPDX-License-Identifier: Apache-2.0

// Ressac: not from Lima. What a restored guest needs from the driver beyond VZ's restore.

package vz

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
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

// markRestoredGuestReady writes this start's instance id where Lima's host agent waits for it (its « user session »
// and « boot scripts » requirements): a restored guest ran its boot scripts with the id of the start it booted in,
// and limactl start would wait 10 minutes for them.
func markRestoredGuestReady(ctx context.Context, inst *limatype.Instance, sshReady <-chan any) {
	iid, err := cidataIID(filepath.Join(inst.Dir, filenames.CIDataISO))
	if err != nil {
		logrus.WithError(err).Warn("vz: restored guest, but this start's instance id is unknown")
		return
	}
	select {
	case <-sshReady:
	case <-ctx.Done():
		return
	}
	sshExe, err := sshutil.NewSSHExe()
	if err != nil {
		logrus.WithError(err).Warn("vz: no ssh to mark the restored guest ready")
		return
	}
	args := append(sshutil.DisableControlMasterOptsFromSSHArgs(sshExe.Args), "-F", inst.SSHConfigFile, inst.Hostname, "--",
		// ssh joins its arguments into one remote command line: a single argument keeps the pipe under sudo.
		"sudo sh -c 'echo "+iid+" | tee /run/lima-ssh-ready /run/lima-boot-done >/dev/null'")
	var out []byte
	for range 30 {
		if out, err = exec.CommandContext(ctx, sshExe.Exe, args...).CombinedOutput(); err == nil {
			logrus.Infof("vz: restored guest marked ready for %s", iid)
			return
		}
		select {
		case <-time.After(time.Second):
		case <-ctx.Done():
			return
		}
	}
	logrus.WithError(err).Warnf("vz: could not mark the restored guest ready: %s", out)
}

// Idle reports whether no VM runs in this driver process: never started, stopped or saved.
func (l *LimaVzDriver) Idle() bool {
	if l.machine == nil {
		return true
	}
	s := l.machine.State()
	return s == vz.VirtualMachineStateStopped || s == vz.VirtualMachineStateError
}
