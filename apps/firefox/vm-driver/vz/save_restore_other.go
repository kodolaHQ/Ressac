//go:build darwin && !arm64 && !no_vz

// SPDX-License-Identifier: Apache-2.0

// Ressac: Virtualization.framework saves and restores a VM only on Apple silicon.

package vz

import (
	"errors"

	"github.com/Code-Hex/vz/v3"
)

func saveVM(*vz.VirtualMachine, string, func()) error {
	return errors.New("saving the VM needs Apple silicon")
}

func restoreVM(*vz.VirtualMachine, string) error {
	return errors.New("restoring the VM needs Apple silicon")
}

func holdBalloonAfterRestore(*vz.VirtualMachine, uint64) func() { return nil }
