//go:build linux

// ressac-guest is the guest's half of ressac-hcs (Windows host); ressac-hcs's boot script brings it in at each boot.
//
//	ressac-guest mount <share> <dir> [ro]  mounts an HCS Plan 9 share: the kernel's 9p has no hvsocket transport, so
//	                                       this connects the host's Plan 9 server (vsock CID 2, port 564) and hands the
//	                                       socket to the kernel with trans=fd, as hcsshim's guest does.
//	ressac-guest hostfwd                   serves HostAddr:HostFwdPort, where the boot script's DNAT sends every TCP
//	                                       connection to HostAddr: each goes to the driver over vsock (port
//	                                       HostFwdPort) with its original port, and the driver connects the host's
//	                                       127.0.0.1 on it. HostAddr is what Lima's user-mode network gives the guest
//	                                       on macOS and Linux (192.168.5.2): the same host loopback, the same address.
package main

import (
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

const (
	HostAddr    = "192.168.5.2"
	HostFwdPort = 5281
	// SO_ORIGINAL_DST: the destination before the DNAT (linux/netfilter_ipv4.h).
	soOriginalDst = 80
)

func main() {
	switch {
	case len(os.Args) >= 4 && len(os.Args) <= 5 && os.Args[1] == "mount" && (len(os.Args) == 4 || os.Args[4] == "ro"):
		mount(os.Args[2], os.Args[3], len(os.Args) == 5)
	case len(os.Args) == 2 && os.Args[1] == "hostfwd":
		hostfwd()
	default:
		fail(fmt.Errorf("usage: ressac-guest mount <share> <dir> [ro] | ressac-guest hostfwd"))
	}
}

func vsock(port uint32) (int, error) {
	fd, err := unix.Socket(unix.AF_VSOCK, unix.SOCK_STREAM|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		return -1, err
	}
	if err := unix.Connect(fd, &unix.SockaddrVM{CID: unix.VMADDR_CID_HOST, Port: port}); err != nil {
		unix.Close(fd)
		return -1, err
	}
	return fd, nil
}

func mount(share, dir string, ro bool) {
	fd, err := vsock(564)
	if err != nil {
		fail(fmt.Errorf("connect to the host's Plan 9 server: %w", err))
	}
	flags := uintptr(unix.MS_NOSUID | unix.MS_NODEV)
	if ro {
		flags |= unix.MS_RDONLY // the host enforces it too (the share's ReadOnly flag)
	}
	opts := fmt.Sprintf("trans=fd,rfdno=%d,wfdno=%d,msize=262144,version=9p2000.L,aname=%s", fd, fd, share)
	if err := unix.Mount(share, dir, "9p", flags, opts); err != nil {
		fail(fmt.Errorf("mount %s on %s: %w", share, dir, err))
	}
}

func hostfwd() {
	l, err := net.Listen("tcp4", fmt.Sprintf("%s:%d", HostAddr, HostFwdPort))
	if err != nil {
		fail(err)
	}
	for {
		c, err := l.Accept()
		if err != nil {
			fail(err)
		}
		go forward(c.(*net.TCPConn))
	}
}

// forward sends the connection's original port (2 bytes, big endian), then the bytes both ways.
func forward(c *net.TCPConn) {
	defer c.Close()
	port, err := originalPort(c)
	if err != nil {
		fmt.Fprintln(os.Stderr, "ressac-guest hostfwd:", err)
		return
	}
	fd, err := vsock(HostFwdPort)
	if err != nil {
		fmt.Fprintln(os.Stderr, "ressac-guest hostfwd: the driver:", err)
		return
	}
	h := os.NewFile(uintptr(fd), "vsock")
	defer h.Close()
	if err := binary.Write(h, binary.BigEndian, port); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() { io.Copy(h, c); unix.Shutdown(fd, unix.SHUT_WR); done <- struct{}{} }()
	go func() { io.Copy(c, h); c.CloseWrite(); done <- struct{}{} }()
	<-done
	<-done
}

func originalPort(c *net.TCPConn) (uint16, error) {
	raw, err := c.SyscallConn()
	if err != nil {
		return 0, err
	}
	var port uint16
	var serr error
	err = raw.Control(func(fd uintptr) {
		// A sockaddr_in in the first 16 bytes; GetsockoptIPv6Mreq is the usual way to read it.
		m, e := unix.GetsockoptIPv6Mreq(int(fd), syscall.IPPROTO_IP, soOriginalDst)
		if e != nil {
			serr = e
			return
		}
		port = binary.BigEndian.Uint16(m.Multiaddr[2:4])
	})
	if err != nil {
		return 0, err
	}
	return port, serr
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "ressac-guest:", err)
	os.Exit(1)
}
