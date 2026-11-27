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

func TestMemAvailable(t *testing.T) {
	info := []byte("MemTotal:        2980864 kB\nMemFree:          100 kB\nMemAvailable:     196608 kB\nBuffers: 1 kB\n")
	if b, ok := memAvailable(info); !ok || b != 192<<20 {
		t.Fatalf("got %d, %v", b, ok)
	}
	for _, bad := range []string{"", "MemAvailable: -5 kB\n", "MemAvailable: 12 MB\n", "XMemAvailable: 1 kB\n", "MemAvailable: 1e9 kB\n"} {
		if _, ok := memAvailable([]byte(bad)); ok {
			t.Fatalf("%q must be refused", bad)
		}
	}
}

func TestBalloonPages(t *testing.T) {
	if n, ok := balloonPages([]byte("nr_free_pages 12\nnr_balloon_pages 196608\nnr_foo 1\n")); !ok || n != 196608 {
		t.Fatalf("got %d, %v", n, ok)
	}
	for _, bad := range []string{"", "nr_balloon_pages -1\n", "nr_balloon_pages 1e5\n", "xnr_balloon_pages 3\n"} {
		if _, ok := balloonPages([]byte(bad)); ok {
			t.Fatalf("%q must be refused", bad)
		}
	}
}

func TestBalloonHoldLetsGoOnce(t *testing.T) {
	calls := 0
	h := newBalloonHold(func() { calls++ })
	if !h.letGo() || h.letGo() || calls != 1 {
		t.Fatalf("calls %d", calls)
	}
	var none *balloonHold
	none.deflateForSave(t.Context(), nil) // a cold boot holds nothing
}
