//go:build darwin && !no_vz

// SPDX-License-Identifier: Apache-2.0

package vz

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/unix"
)

const (
	stateName  = "ressac-vz.state"
	metaName   = "ressac-vz.state.json"
	saveName   = "ressac-vz.save"
	cidataCopy = "ressac-vz.cidata.iso"
	partSuffix = ".part"
)

// Fingerprint says which machine a saved state belongs to; any difference makes it unusable.
type Fingerprint struct {
	Driver      string `json:"driver"`
	MacOS       string `json:"macos"`
	LimaYAML    string `json:"limaYAML"`
	DiskSize    int64  `json:"diskSize"`
	DiskMtimeNs int64  `json:"diskMtimeNs"`
}

// Meta is the commit marker written last: the fingerprint plus the sizes of the files it vouches for.
type Meta struct {
	Fingerprint
	StateSize  int64     `json:"stateSize"`
	CidataSize int64     `json:"cidataSize"`
	SavedAt    time.Time `json:"savedAt"`
}

func CurrentFingerprint(instDir string) (Fingerprint, error) {
	fp := Fingerprint{Driver: DriverVersion}
	var err error
	if fp.MacOS, err = unix.Sysctl("kern.osversion"); err != nil {
		return fp, err
	}
	yaml, err := os.ReadFile(filepath.Join(instDir, "lima.yaml"))
	if err != nil {
		return fp, err
	}
	sum := sha256.Sum256(yaml)
	fp.LimaYAML = hex.EncodeToString(sum[:])
	st, err := os.Stat(filepath.Join(instDir, "disk"))
	if err != nil {
		return fp, err
	}
	fp.DiskSize, fp.DiskMtimeNs = st.Size(), st.ModTime().UnixNano()
	return fp, nil
}

// SaveRequested reports whether Ressac asked for a save, and consumes the request either way.
func SaveRequested(instDir string) bool {
	return os.Remove(filepath.Join(instDir, saveName)) == nil
}

func removeParts(instDir string) {
	os.Remove(filepath.Join(instDir, stateName+partSuffix))
	os.Remove(filepath.Join(instDir, metaName+partSuffix))
}

// PrepareSave clears leftovers and returns where VZ must write the machine state.
func PrepareSave(instDir string) (string, error) {
	removeParts(instDir)
	return filepath.Join(instDir, stateName+partSuffix), nil
}

func AbortSave(instDir string) { removeParts(instDir) }

func syncFile(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}

// CommitSave publishes the state, then the meta last: no meta, no usable state.
func CommitSave(instDir string, fp Fingerprint) (err error) {
	defer func() {
		if err != nil {
			AbortSave(instDir)
		}
	}()
	// The disk is cached on the Mac: its writes reach storage before a meta that vouches for them.
	if err = syncFile(filepath.Join(instDir, "disk")); err != nil {
		return err
	}
	statePart := filepath.Join(instDir, stateName+partSuffix)
	if err = syncFile(statePart); err != nil {
		return err
	}
	st, err := os.Stat(statePart)
	if err != nil {
		return err
	}
	ci, err := os.Stat(filepath.Join(instDir, cidataCopy))
	if err != nil {
		return err
	}
	if err = os.Rename(statePart, filepath.Join(instDir, stateName)); err != nil {
		return err
	}
	data, err := json.Marshal(Meta{Fingerprint: fp, StateSize: st.Size(), CidataSize: ci.Size(), SavedAt: time.Now().UTC()})
	if err != nil {
		return err
	}
	metaPart := filepath.Join(instDir, metaName+partSuffix)
	if err = os.WriteFile(metaPart, data, 0o600); err != nil {
		return err
	}
	if err = syncFile(metaPart); err != nil {
		return err
	}
	if err = os.Rename(metaPart, filepath.Join(instDir, metaName)); err != nil {
		return err
	}
	return syncFile(instDir)
}

// Discard removes the saved state (not the cidata copy, which a cold boot owns).
func Discard(instDir string) {
	os.Remove(filepath.Join(instDir, metaName))
	os.Remove(filepath.Join(instDir, stateName))
	removeParts(instDir)
}

// Take hands the state over at most once: the meta goes first, so a crash while restoring never replays it.
// On refusal everything is removed.
func Take(instDir string, now Fingerprint) (statePath, cidataPath string, ok bool, reason string) {
	metaPath := filepath.Join(instDir, metaName)
	data, err := os.ReadFile(metaPath)
	os.Remove(metaPath)
	refuse := func(why string) (string, string, bool, string) {
		Discard(instDir)
		return "", "", false, why
	}
	if err != nil {
		return refuse("no state")
	}
	var m Meta
	if json.Unmarshal(data, &m) != nil {
		return refuse("unreadable meta")
	}
	switch {
	case m.Driver != now.Driver:
		return refuse("driver changed")
	case m.MacOS != now.MacOS:
		return refuse("macOS changed")
	case m.LimaYAML != now.LimaYAML:
		return refuse("config changed")
	case m.DiskSize != now.DiskSize || m.DiskMtimeNs != now.DiskMtimeNs:
		return refuse("disk changed")
	}
	statePath = filepath.Join(instDir, stateName)
	cidataPath = filepath.Join(instDir, cidataCopy)
	if st, err := os.Stat(statePath); err != nil || st.Size() != m.StateSize {
		return refuse("state size")
	}
	if ci, err := os.Stat(cidataPath); err != nil || ci.Size() != m.CidataSize {
		return refuse("cidata size")
	}
	return statePath, cidataPath, true, ""
}
