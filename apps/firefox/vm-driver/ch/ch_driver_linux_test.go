package ch

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lima-vm/lima/v2/pkg/limatype"
)

func testDriver(t *testing.T) *LimaChDriver {
	return &LimaChDriver{Instance: &limatype.Instance{Dir: t.TempDir()}}
}

// A fake of Cloud Hypervisor's hybrid vsock socket: reads « CONNECT <port>\n », writes answer.
func fakeVsock(t *testing.T, l *LimaChDriver, answer string) {
	ln, err := net.Listen("unix", l.path(vsockSocket))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		got, _ := bufio.NewReader(c).ReadString('\n')
		if got != fmt.Sprintf("CONNECT %d\n", vsockPort) {
			return
		}
		_, _ = io.WriteString(c, answer)
		time.Sleep(time.Second) // the caller reads before the close
	}()
}

func TestGuestAgentConnKeepsTheAgentsFirstBytes(t *testing.T) {
	l := testDriver(t)
	// The guest agent writes right behind CH's answer: those bytes are the caller's.
	fakeVsock(t, l, "OK 1073741824\nGRPC")
	conn, kind, err := l.GuestAgentConn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	b := make([]byte, 4)
	if _, err := io.ReadFull(conn, b); err != nil || string(b) != "GRPC" || kind != "vsock" {
		t.Fatalf("got %q %q %v", b, kind, err)
	}
}

func TestGuestAgentConnRefused(t *testing.T) {
	l := testDriver(t)
	fakeVsock(t, l, "ERR no listener\n")
	if _, _, err := l.GuestAgentConn(context.Background()); err == nil {
		t.Fatal("a refused CONNECT must fail")
	}
}

func TestWaitSocketTellsAnExitFromATimeout(t *testing.T) {
	exited := make(chan struct{})
	close(exited)
	if err := waitSocket(context.Background(), filepath.Join(t.TempDir(), "s"), exited); !errors.Is(err, errExited) {
		t.Fatalf("an exited helper: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := waitSocket(ctx, filepath.Join(t.TempDir(), "s"), make(chan struct{})); err == nil || errors.Is(err, errExited) {
		t.Fatalf("a helper still running: %v", err)
	}
}

func TestStartHelperRestartsOnlyAHelperThatRan(t *testing.T) {
	l := testDriver(t)
	var runs atomic.Int32
	// The first run lives past restartMin then exits (a guest reboot): started again. The second dies at once: left dead.
	mk := func() *exec.Cmd {
		if runs.Add(1) == 1 {
			return exec.Command("sleep", fmt.Sprint((restartMin + 200*time.Millisecond).Seconds()))
		}
		return exec.Command("false")
	}
	done, err := l.startHelper("h", mk, true)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(restartMin + 10*time.Second):
		t.Fatal("never gave up")
	}
	if n := runs.Load(); n != 2 {
		t.Fatalf("%d runs, want 2", n)
	}
}

func TestOwnerArgsShowTheUsersFilesAsTheWorkshopUsers(t *testing.T) {
	if got := ownerArgs(1000, 1000); len(got) != 0 {
		t.Fatalf("uid 1000: no translation expected, got %v", got)
	}
	got := fmt.Sprint(ownerArgs(1002, 1002))
	if got != "[--translate-uid=map:1000:1002:1 --translate-gid=map:1000:1002:1]" {
		t.Fatalf("uid 1002: got %s", got)
	}
	if got := fmt.Sprint(ownerArgs(1000, 100)); got != "[--translate-gid=map:1000:100:1]" {
		t.Fatalf("gid 100: got %s", got)
	}
}
