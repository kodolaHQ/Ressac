// The Ressac VM driver on macOS: Lima's vz driver (copied in vz/), served as an external Lima driver named ressac-vz.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/lima-vm/lima/v2/pkg/driver/external/server"

	"ressac.local/vm-driver/vz"
)

// version is set at build time by scripts/vm-tools.sh (-X main.version=…).
var version = "dev"

func main() {
	vz.DriverVersion = version
	// Lima 2.3.0's host agent sends SIGTERM only once Stop returned (the VM stopped or saved), then the server's
	// GracefulStop waits on the Start stream the host agent never closes, and the driver is SIGKILLed 10 s later:
	// a `limactl stop` of 13 s instead of 3. With no VM left running there is nothing to wait for: exit at once.
	// A SIGTERM while a VM runs keeps Lima's behaviour.
	driver := vz.New()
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
