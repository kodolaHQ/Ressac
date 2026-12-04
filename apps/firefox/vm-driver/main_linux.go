// The Ressac VM driver on Linux: Cloud Hypervisor (ch/), served as an external Lima driver named ressac-ch.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/lima-vm/lima/v2/pkg/driver/external/server"

	"ressac.local/vm-driver/ch"
)

// version is set at build time by scripts/vm-tools.sh (-X main.version=…).
var version = "dev"

func main() {
	ch.DriverVersion = version
	// As main_darwin.go: with no machine running, a SIGTERM exits at once instead of waiting on Lima's Start stream.
	driver := ch.New()
	term := make(chan os.Signal, 1)
	signal.Notify(term, syscall.SIGTERM)
	go func() {
		for range term {
			if driver.Idle() {
				os.Exit(0)
			}
		}
	}()
	// Seen on Linux with Lima 2.3.0 (not on macOS): a create then a start left three driver servers on the same socket
	// (create, start, the host agent), the earlier ones serving nothing once their limactl exited, and Lima stops only
	// the one its .drv.pid names. Why Lima did not reuse the running server was not looked into. With no machine
	// running, a driver whose parent is gone exits.
	go func() {
		parent := os.Getppid()
		for range time.Tick(2 * time.Second) {
			if os.Getppid() != parent && driver.Idle() {
				os.Exit(0)
			}
		}
	}()
	server.Serve(context.Background(), driver)
}
