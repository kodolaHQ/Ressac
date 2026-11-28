//go:build darwin && !no_vz

// SPDX-License-Identifier: Apache-2.0

package vz

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func fixture(t *testing.T) (string, Fingerprint) {
	t.Helper()
	dir := t.TempDir()
	for name, body := range map[string]string{"lima.yaml": "a: 1\n", "disk": "disk-bytes", cidataCopy: "iso"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	fp, err := CurrentFingerprint(dir)
	if err != nil {
		t.Fatal(err)
	}
	return dir, fp
}

func commit(t *testing.T, dir string, fp Fingerprint) {
	t.Helper()
	part, err := PrepareSave(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(part, []byte("machine-state"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := CommitSave(dir, fp); err != nil {
		t.Fatal(err)
	}
}

func exists(dir, name string) bool {
	_, err := os.Stat(filepath.Join(dir, name))
	return err == nil
}

func TestCommitThenTakeOnce(t *testing.T) {
	dir, fp := fixture(t)
	commit(t, dir, fp)
	st, ci, ok, reason := Take(dir, fp)
	if !ok || !exists("", st) || !exists("", ci) {
		t.Fatalf("want ok with both files, got ok=%v %q (%s)", ok, st, reason)
	}
	if _, _, ok, reason := Take(dir, fp); ok || reason != "no state" {
		t.Fatalf("second Take: ok=%v reason=%q", ok, reason)
	}
}

func TestTakeRefusesDiskTouched(t *testing.T) {
	dir, fp := fixture(t)
	commit(t, dir, fp)
	later := time.Now().Add(time.Second)
	if err := os.Chtimes(filepath.Join(dir, "disk"), later, later); err != nil {
		t.Fatal(err)
	}
	now, _ := CurrentFingerprint(dir)
	if _, _, ok, reason := Take(dir, now); ok || reason != "disk changed" {
		t.Fatalf("ok=%v reason=%q", ok, reason)
	}
	if exists(dir, stateName) {
		t.Fatal("state kept")
	}
}

func TestTakeRefusesOtherConfig(t *testing.T) {
	cases := map[string]func(dir string, fp *Fingerprint){
		"lima.yaml": func(dir string, _ *Fingerprint) {
			os.WriteFile(filepath.Join(dir, "lima.yaml"), []byte("a: 2\n"), 0o644)
		},
		"driver": func(_ string, fp *Fingerprint) { fp.Driver = "other" },
		"macos":  func(_ string, fp *Fingerprint) { fp.MacOS = "other" },
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			dir, fp := fixture(t)
			commit(t, dir, fp)
			change(dir, &fp)
			now, _ := CurrentFingerprint(dir)
			if name != "lima.yaml" {
				now = fp
			}
			if _, _, ok, _ := Take(dir, now); ok {
				t.Fatal("taken")
			}
			if exists(dir, stateName) || exists(dir, metaName) {
				t.Fatal("state kept")
			}
		})
	}
}

func TestHalfWrittenNeverTaken(t *testing.T) {
	dir, fp := fixture(t)
	part, _ := PrepareSave(dir)
	os.WriteFile(part, []byte("machine-state"), 0o600)
	os.Rename(part, filepath.Join(dir, stateName)) // crashed before the meta rename
	os.WriteFile(filepath.Join(dir, metaName+".part"), []byte("{}"), 0o600)
	if _, _, ok, _ := Take(dir, fp); ok {
		t.Fatal("taken without meta")
	}
	if exists(dir, stateName) || exists(dir, metaName+".part") {
		t.Fatal("leftovers")
	}

	dir, fp = fixture(t)
	commit(t, dir, fp)
	os.Truncate(filepath.Join(dir, stateName), 3)
	if _, _, ok, reason := Take(dir, fp); ok || reason != "state size" {
		t.Fatalf("ok=%v reason=%q", ok, reason)
	}
}

func TestFailedSaveLeavesNothing(t *testing.T) {
	dir, _ := fixture(t)
	part, _ := PrepareSave(dir)
	os.WriteFile(part, []byte("x"), 0o600)
	AbortSave(dir)
	left, _ := filepath.Glob(filepath.Join(dir, "ressac-vz.*"))
	if len(left) != 1 || filepath.Base(left[0]) != cidataCopy {
		t.Fatalf("left %v", left)
	}
}

func TestCommitWithoutDiskLeavesNothing(t *testing.T) {
	dir, fp := fixture(t)
	part, _ := PrepareSave(dir)
	os.WriteFile(part, []byte("x"), 0o600)
	os.Remove(filepath.Join(dir, "disk"))
	if err := CommitSave(dir, fp); err == nil {
		t.Fatal("want an error: the disk cannot be synced")
	}
	if exists(dir, metaName) || exists(dir, stateName) {
		t.Fatal("a save committed without its disk synced")
	}
}

func TestSaveRequestedConsumes(t *testing.T) {
	dir := t.TempDir()
	if SaveRequested(dir) {
		t.Fatal("absent")
	}
	os.WriteFile(filepath.Join(dir, "ressac-vz.save"), nil, 0o600)
	if !SaveRequested(dir) || SaveRequested(dir) {
		t.Fatal("must be true once")
	}
}

func TestCorruptMetaIsDiscarded(t *testing.T) {
	dir, fp := fixture(t)
	commit(t, dir, fp)
	os.WriteFile(filepath.Join(dir, metaName), []byte("{"), 0o600)
	if _, _, ok, _ := Take(dir, fp); ok {
		t.Fatal("taken")
	}
	if exists(dir, stateName) || exists(dir, metaName) {
		t.Fatal("kept")
	}
}
