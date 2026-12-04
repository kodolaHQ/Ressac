// The Ressac VM driver on Windows: Hyper-V through HCS (hcs/), served as an external Lima driver named ressac-hcs.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/lima-vm/lima/v2/pkg/driver/external/server"
	"golang.org/x/sys/windows"

	"ressac.local/vm-driver/hcs"
)

// version is set at build time by scripts/vm-tools.sh (-X main.version=…).
var version = "dev"

func main() {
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
