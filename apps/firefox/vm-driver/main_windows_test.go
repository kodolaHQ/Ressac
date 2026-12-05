package main

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func TestHandOffPidWaitsForLimaThenWritesTheLeader(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "ressac-hcs.drv.pid")
	go func() { time.Sleep(100 * time.Millisecond); _ = os.WriteFile(pidFile, []byte("111"), 0o644) }()
	if err := handOffPid(pidFile, 111, 222, 5*time.Second); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(pidFile); string(b) != "222" {
		t.Fatalf("pid file %q, want 222", b)
	}
}

func TestHandOffPidLeavesAnotherPidAlone(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "ressac-hcs.drv.pid")
	_ = os.WriteFile(pidFile, []byte("333"), 0o644)
	if err := handOffPid(pidFile, 111, 222, 200*time.Millisecond); err == nil {
		t.Fatal("handed off over another process's pid")
	}
	if b, _ := os.ReadFile(pidFile); string(b) != "333" {
		t.Fatalf("pid file %q, want 333", b)
	}
}

func TestStopMachineLeavesAnotherProgramAlone(t *testing.T) {
	// ha.pid naming a live process that is not limactl (this test): nothing is signalled or terminated.
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "ha.pid"), []byte(strconv.Itoa(os.Getpid())), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "ressac-hcs.pid"), []byte(strconv.Itoa(os.Getpid())), 0o644)
	if code := stopMachine(dir, true); code != 0 {
		t.Fatalf("exit %d", code)
	}
}

func TestStopMachineWithNoHostAgent(t *testing.T) {
	if code := stopMachine(t.TempDir(), false); code != 0 {
		t.Fatalf("exit %d", code)
	}
}

func TestShareDeleteLogLetsTheFolderGo(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "rsc-check")
	_ = os.Mkdir(dir, 0o755)
	log := shareDeleteLog(filepath.Join(dir, "driver.stderr.log"))
	if log == nil {
		t.Fatal("not opened")
	}
	defer log.Close()
	if _, err := log.WriteString("still logging\n"); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(dir); err != nil {
		t.Fatalf("the folder could not be removed while the log is open: %v", err)
	}
}
