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
	// Lima 2.3.0 starts a driver server for each limactl that needs one (create, start, the host agent), on the same
	// socket: the later one takes the socket and the earlier ones are left serving nothing once their limactl exited.
	// With no machine running, a driver whose parent is gone exits.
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
