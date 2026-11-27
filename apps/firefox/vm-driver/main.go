// The Ressac VM driver: Lima's vz driver (copied in vz/), served as an external Lima driver named ressac-vz.
package main

import (
	"context"

	"github.com/lima-vm/lima/v2/pkg/driver/external/server"

	"ressac.local/vm-driver/vz"
)

// version is set at build time by scripts/vm-tools.sh (-X main.version=…).
var version = "dev"

func main() {
	vz.DriverVersion = version
	server.Serve(context.Background(), vz.New())
}
