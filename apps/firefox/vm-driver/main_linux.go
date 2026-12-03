// The Ressac VM driver on Linux: Cloud Hypervisor (ch/), served as an external Lima driver named ressac-ch.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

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
	server.Serve(context.Background(), driver)
}
