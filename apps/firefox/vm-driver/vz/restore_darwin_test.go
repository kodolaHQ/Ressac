//go:build darwin && !no_vz

// SPDX-License-Identifier: Apache-2.0

package vz

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCidataIID(t *testing.T) {
	iso := filepath.Join(t.TempDir(), "cidata.iso")
	// As in an ISO: other files around lima.env, the id once, in plain bytes.
	if err := os.WriteFile(iso, []byte("\x00\x01instance-id: iid-1\nLIMA_CIDATA_IID=iid-1795780117\nLIMA_CIDATA_USER=u\x00"), 0o600); err != nil {
		t.Fatal(err)
	}
	if iid, err := cidataIID(iso); err != nil || iid != "iid-1795780117" {
		t.Fatalf("got %q, %v", iid, err)
	}
	if err := os.WriteFile(iso, []byte("LIMA_CIDATA_IID=$(reboot)"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := cidataIID(iso); err == nil {
		t.Fatal("a malformed id must be refused")
	}
}
