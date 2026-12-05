// The Ressac VM driver on Windows: Hyper-V through HCS (hcs/), served as an external Lima driver named ressac-hcs.
package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/lima-vm/lima/v2/pkg/driver/external/server"
	"golang.org/x/sys/windows"

	"ressac.local/vm-driver/hcs"
)

// version is set at build time by scripts/vm-tools.sh (-X main.version=…).
var version = "dev"

func main() {
	if len(os.Args) >= 3 && os.Args[1] == "--stop-machine" {
		os.Exit(stopMachine(os.Args[2], len(os.Args) > 3 && os.Args[3] == "--force"))
	}
	leadGroup()
	hcs.DriverVersion = version
	driver := hcs.New()
	// As main_linux.go: with no machine running, a termination exits at once, and a driver whose parent is gone exits.
	term := make(chan os.Signal, 1)
	signal.Notify(term, syscall.SIGTERM, os.Interrupt)
	go func() {
		for range term {
			if driver.Idle() {
				os.Exit(0)
			}
		}
	}()
	// Windows keeps the first parent's pid in Getppid: wait on the parent process itself.
	if parent, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(os.Getppid())); err == nil {
		go func() {
			_, _ = windows.WaitForSingleObject(parent, windows.INFINITE)
			for range time.Tick(2 * time.Second) {
				if driver.Idle() {
					os.Exit(0)
				}
			}
		}()
	}
	server.Serve(context.Background(), driver)
}

// groupLeader marks the relaunched driver (see leadGroup).
const groupLeader = "RESSAC_DRIVER_GROUP_LEADER"

// leadGroup works around Lima 2.3.0 on Windows. Lima stops an external driver with
// GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, <the pid it started>), but starts it without CREATE_NEW_PROCESS_GROUP. That
// pid names no process group, so Windows breaks every process on the console, limactl included: `limactl create`,
// `delete --force` and `stop --force` died with STATUS_CONTROL_C_EXIT. The process Lima starts relaunches the driver as
// a group leader and puts that pid in Lima's pid file, so the break reaches the driver alone. It then only waits:
// it exits with the driver, or when Lima is gone (the driver's own watch on its parent then applies).
func leadGroup() {
	instDir := ""
	for i, a := range os.Args {
		if a == "--inst-dir" && i+1 < len(os.Args) {
			instDir = os.Args[i+1]
		}
	}
	if instDir == "" || os.Getenv(groupLeader) != "" {
		return
	}
	self, err := os.Executable()
	if err != nil {
		return
	}
	cmd := exec.Command(self, os.Args[1:]...)
	cmd.Env = append(os.Environ(), groupLeader+"=1")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	// Lima's log handle (inherited stderr) forbids deleting the file while open: `limactl delete` stops the driver
	// without waiting and removes the folder at once, which failed on it. Reopened here sharing delete, for both.
	if log := shareDeleteLog(filepath.Join(instDir, "driver.stderr.log")); log != nil {
		_ = os.Stderr.Close()
		os.Stderr, cmd.Stderr = log, log
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP}
	if err := cmd.Start(); err != nil {
		return // serve from this process: Lima's stop still breaks the console, as before
	}
	signal.Ignore(os.Interrupt, syscall.SIGTERM)
	name := strings.TrimPrefix(strings.TrimSuffix(filepath.Base(self), ".exe"), "lima-driver-")
	go func() { _ = handOffPid(filepath.Join(instDir, name+".drv.pid"), os.Getpid(), cmd.Process.Pid, 10*time.Second) }()
	if parent, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(os.Getppid())); err == nil {
		go func() {
			_, _ = windows.WaitForSingleObject(parent, windows.INFINITE)
			os.Exit(0)
		}()
	}
	_ = cmd.Wait()
	os.Exit(cmd.ProcessState.ExitCode())
}

// handOffPid waits for Lima to write own's pid in pidFile (it does so after starting the process), then writes child's.
func handOffPid(pidFile string, own, child int, timeout time.Duration) error {
	for end := time.Now().Add(timeout); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if b, err := os.ReadFile(pidFile); err == nil && strings.TrimSpace(string(b)) == strconv.Itoa(own) {
			return os.WriteFile(pidFile, []byte(strconv.Itoa(child)), 0o644)
		}
	}
	return errors.New("lima did not write the driver's pid file")
}

var (
	kernel32      = windows.NewLazySystemDLL("kernel32.dll")
	attachConsole = kernel32.NewProc("AttachConsole")
	freeConsole   = kernel32.NewProc("FreeConsole")
)

// stopMachine (`--stop-machine <instance dir> [--force]`) stops what `limactl stop` cannot on Windows. Lima signals its
// host agent with GenerateConsoleCtrlEvent, which reaches only the caller's console: a limactl run from another console
// than `limactl start`'s (Ressac runs each in its own) stops nothing, forced or not. This attaches to the host agent's
// console and breaks it (it leads its own process group, so nothing else is reached): the agent stops the machine and
// exits. With --force, or when the agent is still there after 3 min, the driver (the machine ends with its handle) and
// the agent are terminated. Exits 0 once no host agent runs.
func stopMachine(instDir string, force bool) int {
	// A pid file can outlive its process and the pid be reused: only limactl and this driver are touched.
	ha := readPid(filepath.Join(instDir, "ha.pid"))
	if ha == 0 || waitGone(ha, 0) || !runs(ha, "limactl.exe") {
		return 0
	}
	if !force {
		signal.Ignore(os.Interrupt)
		_, _, _ = freeConsole.Call()
		r, _, attachErr := attachConsole.Call(uintptr(ha))
		if r == 0 {
			fmt.Fprintf(os.Stderr, "cannot attach to the host agent's console (pid %d): %v\n", ha, attachErr)
		} else {
			err := windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, uint32(ha))
			_, _, _ = freeConsole.Call()
			if err != nil {
				fmt.Fprintf(os.Stderr, "cannot break the host agent (pid %d): %v\n", ha, err)
			} else if waitGone(ha, 3*time.Minute) {
				return 0
			} else {
				fmt.Fprintf(os.Stderr, "the host agent (pid %d) is still there after 3 min\n", ha)
			}
		}
	}
	fmt.Fprintf(os.Stderr, "terminating the driver and the host agent (pid %d)\n", ha)
	self, _ := os.Executable()
	drv := readPid(filepath.Join(instDir, "ressac-hcs.pid"))
	for _, pid := range []int{drv, ha} {
		if pid == drv && !runs(drv, filepath.Base(self)) {
			continue
		}
		if h, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, uint32(pid)); pid != 0 && err == nil {
			_ = windows.TerminateProcess(h, 1)
			_ = windows.CloseHandle(h)
		}
	}
	if waitGone(ha, 30*time.Second) {
		return 0
	}
	return 1
}

func readPid(file string) int {
	b, _ := os.ReadFile(file)
	pid, _ := strconv.Atoi(strings.TrimSpace(string(b)))
	return pid
}

// waitGone waits up to d for the process to end; true when it has (or never was).
func waitGone(pid int, d time.Duration) bool {
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return true
	}
	defer windows.CloseHandle(h)
	ev, _ := windows.WaitForSingleObject(h, uint32(d.Milliseconds()))
	return ev == windows.WAIT_OBJECT_0
}

// runs reports whether pid is a live process of the executable named exe.
func runs(pid int, exe string) bool {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n := uint32(len(buf))
	if windows.QueryFullProcessImageName(h, 0, &buf[0], &n) != nil {
		return false
	}
	return strings.EqualFold(filepath.Base(windows.UTF16ToString(buf[:n])), exe)
}

// shareDeleteLog opens file for appending, letting others delete it while open (nil when it cannot).
func shareDeleteLog(file string) *os.File {
	name, err := windows.UTF16PtrFromString(file)
	if err != nil {
		return nil
	}
	share := uint32(windows.FILE_SHARE_READ | windows.FILE_SHARE_WRITE | windows.FILE_SHARE_DELETE)
	h, err := windows.CreateFile(name, windows.FILE_APPEND_DATA, share, nil, windows.OPEN_ALWAYS, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil
	}
	return os.NewFile(uintptr(h), file)
}
