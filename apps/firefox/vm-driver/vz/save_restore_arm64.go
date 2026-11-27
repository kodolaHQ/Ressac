//go:build darwin && arm64 && !no_vz

// SPDX-FileCopyrightText: Copyright The Lima Authors
// SPDX-License-Identifier: Apache-2.0

// Ressac: adapted from the draft lima-vm/lima#2900 (pkg/vz/save_restore_arm64.go).

package vz

import (
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/Code-Hex/vz/v3"
	"github.com/sirupsen/logrus"
)

// saveVM pauses the VM, writes its state, stops it and commits the state. Until the stop, an error resumes the
// paused VM so the caller can shut it down normally (a full disk: VZ's save fails with an I/O error). Either way,
// and on an error after the stop (fingerprint, commit), no usable state is left: the next start is a cold boot,
// from a disk cut like a power loss when the VM did not shut down (ext4's journal).
// beforePause (may be nil) runs right before the pause: it empties a restore's balloon (deflateForSave).
func saveVM(vm *vz.VirtualMachine, instDir string, beforePause func()) (err error) {
	tStart := time.Now()
	part, err := PrepareSave(instDir)
	if err != nil {
		return err
	}
	if !vm.CanPause() || !vm.CanStop() {
		return errors.New("the VM cannot be paused and stopped")
	}
	if beforePause != nil {
		beforePause()
	}
	deflate, t0 := time.Since(tStart), time.Now()
	if err = vm.Pause(); err != nil {
		return err
	}
	defer func() {
		if err == nil {
			return
		}
		AbortSave(instDir)
		if vm.State() == vz.VirtualMachineStatePaused {
			if rerr := vm.Resume(); rerr != nil {
				logrus.WithError(rerr).Error("vz: could not resume the VM after a failed save")
			}
		}
	}()
	if err = vm.SaveMachineStateToPath(part); err != nil {
		return err
	}
	saved := time.Since(t0)
	if err = vm.Stop(); err != nil {
		return err
	}
	// The disk's mtime is final only once the VM stopped.
	fp, err := CurrentFingerprint(instDir)
	if err != nil {
		return err
	}
	if err = CommitSave(instDir, fp); err != nil {
		return err
	}
	var size int64
	if st, serr := os.Stat(filepath.Join(instDir, stateName)); serr == nil {
		size = st.Size()
	}
	logrus.Infof("vz: saved the machine state in %s (%d MB), stopped and committed in %s, after %s emptying the balloon",
		saved.Round(time.Millisecond), size>>20, time.Since(t0).Round(time.Millisecond), deflate.Round(time.Millisecond))
	return nil
}

// restoreVM restores a stopped VM from statePath and resumes it. The state file is removed either way: a state is
// tried once.
func restoreVM(vm *vz.VirtualMachine, statePath string) error {
	defer os.Remove(statePath)
	t0 := time.Now()
	if err := vm.RestoreMachineStateFromURL(statePath); err != nil {
		return err
	}
	if err := vm.Resume(); err != nil {
		// Back to Stopped, so the caller can cold boot the same VM.
		if vm.CanStop() {
			_ = vm.Stop()
		}
		return err
	}
	logrus.Infof("vz: restored the machine state in %s", time.Since(t0).Round(time.Millisecond))
	return nil
}

// holdBalloonAfterRestore takes back what a restore mapped and the guest does not use: a restore makes the whole
// guest RAM resident host-side, the guest gives its free pages to the balloon within seconds. The balloon stays
// inflated: any deflate is charged back to the VM's footprint in full within 2 s (measured), used or not. It returns
// the deflate, for a guest about to run short; nil without a balloon or a size.
func holdBalloonAfterRestore(vm *vz.VirtualMachine, memory uint64) (release func()) {
	if memory == 0 {
		return nil
	}
	for _, d := range vm.MemoryBalloonDevices() {
		if b, ok := d.(*vz.VirtioTraditionalMemoryBalloonDevice); ok {
			b.SetTargetVirtualMachineMemorySize(min(max(memory/2, 768<<20), memory))
			return func() { b.SetTargetVirtualMachineMemorySize(memory) }
		}
	}
	return nil
}
