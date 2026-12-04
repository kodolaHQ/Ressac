//go:build linux

// ressac-9p-mount <share> <dir> [ro] mounts an HCS Plan 9 share (Windows host, ressac-hcs): the kernel's 9p has no
// hvsocket transport, so this connects the host's Plan 9 server (vsock CID 2, port 564) and hands the socket to the
// kernel with trans=fd, as hcsshim's guest does. ressac-hcs's boot script brings it in at each boot.
package main

import (
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

func main() {
	if len(os.Args) < 3 || len(os.Args) > 4 || (len(os.Args) == 4 && os.Args[3] != "ro") {
		fail(fmt.Errorf("usage: ressac-9p-mount <share> <dir> [ro]"))
	}
	share, dir := os.Args[1], os.Args[2]
	fd, err := unix.Socket(unix.AF_VSOCK, unix.SOCK_STREAM|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		fail(err)
	}
	if err := unix.Connect(fd, &unix.SockaddrVM{CID: unix.VMADDR_CID_HOST, Port: 564}); err != nil {
		fail(fmt.Errorf("connect to the host's Plan 9 server: %w", err))
	}
	flags := uintptr(unix.MS_NOSUID | unix.MS_NODEV)
	if len(os.Args) == 4 {
		flags |= unix.MS_RDONLY // the host enforces it too (the share's ReadOnly flag)
	}
	opts := fmt.Sprintf("trans=fd,rfdno=%d,wfdno=%d,msize=262144,version=9p2000.L,aname=%s", fd, fd, share)
	if err := unix.Mount(share, dir, "9p", flags, opts); err != nil {
		fail(fmt.Errorf("mount %s on %s: %w", share, dir, err))
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "ressac-9p-mount:", err)
	os.Exit(1)
}
