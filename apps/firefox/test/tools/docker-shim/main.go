// docker.exe for the e2e on Windows, which runs neither shebangs nor a .cmd without a shell: starts Node on
// docker-wrapper.cjs next to it with the same arguments, and exits with its code. Built by scripts/fake-docker-exe.sh.
package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
)

func main() {
	exe, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(127)
	}
	cmd := exec.Command("node", append([]string{filepath.Join(filepath.Dir(exe), "docker-wrapper.cjs")}, os.Args[1:]...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	var exit *exec.ExitError
	if err := cmd.Run(); errors.As(err, &exit) {
		os.Exit(exit.ExitCode())
	} else if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(127)
	}
}
