// Package ch is Ressac's Lima driver for Linux hosts: the machine runs in Cloud Hypervisor (KVM), its folders shared
// by virtiofsd, its network given by passt (user mode: no root, no bridge), as macOS runs it in Virtualization.framework.
// All three are separate programs shipped in ch-tools/ next to this driver (Ressac's ressac-host/vm/libexec/lima/).
package ch

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/docker/go-units"
	"github.com/lima-vm/go-qcow2reader/image/raw"
	"github.com/sirupsen/logrus"

	"github.com/lima-vm/lima/v2/pkg/driver"
	"github.com/lima-vm/lima/v2/pkg/driverutil"
	"github.com/lima-vm/lima/v2/pkg/limatype"
	"github.com/lima-vm/lima/v2/pkg/limatype/filenames"
	"github.com/lima-vm/lima/v2/pkg/limayaml"
	"github.com/lima-vm/lima/v2/pkg/store"
)

// DriverVersion is set by main from the build's version.
var DriverVersion = "dev"

const (
	// The guest agent's vsock port, as Lima's vz driver.
	vsockPort = 2222
	// The guest's address and gateway, as Lima's user-mode network (usernet) gives them on macOS. passt maps the gateway
	// to the host's loopback, as usernet does: Lima's host resolver is reached there (its boot sends 192.168.5.3:53 to it).
	guestIP   = "192.168.5.15"
	gatewayIP = "192.168.5.2"
	prefixLen = "24"

	apiSocket   = "ch.sock"
	vsockSocket = "vsock.sock"
	netSocket   = "passt.sock"
)

// Tools are the programs the driver runs, found in ch-tools/ next to its own executable unless RESSAC_CH_TOOLS names
// their folder (scripts/vm-tools.sh fetch_ch_tools fills it).
type Tools struct {
	CloudHypervisor, Virtiofsd, Passt, Firmware string
}

func findTools() (Tools, error) {
	dir := os.Getenv("RESSAC_CH_TOOLS")
	if dir == "" {
		exe, err := os.Executable()
		if err != nil {
			return Tools{}, err
		}
		dir = filepath.Join(filepath.Dir(exe), "ch-tools")
	}
	t := Tools{
		CloudHypervisor: filepath.Join(dir, "cloud-hypervisor"),
		Virtiofsd:       filepath.Join(dir, "virtiofsd"),
		Passt:           filepath.Join(dir, "passt"),
		Firmware:        filepath.Join(dir, "CLOUDHV.fd"),
	}
	for _, p := range []string{t.CloudHypervisor, t.Virtiofsd, t.Passt, t.Firmware} {
		if _, err := os.Stat(p); err != nil {
			return Tools{}, fmt.Errorf("missing %s: %w", p, err)
		}
	}
	return t, nil
}

type LimaChDriver struct {
	Instance     *limatype.Instance
	SSHLocalPort int

	mu       sync.Mutex
	helpers  []*helper // virtiofsd…, passt, then cloud-hypervisor (last)
	vmm      *helper
	stopping bool // set by killAll: no helper is started again
	vmmDone  chan error
}

// helper is one program the machine needs, started again by mk when restart is set (see startHelper).
type helper struct {
	name    string
	mk      func() *exec.Cmd
	restart bool
	cur     *exec.Cmd
}

var _ driver.Driver = (*LimaChDriver)(nil)

func New() *LimaChDriver { return &LimaChDriver{} }

func (l *LimaChDriver) Info(_ context.Context) driver.Info {
	info := driver.Info{
		Name:      "ressac-ch",
		VsockPort: vsockPort,
		Features: driver.DriverFeatures{
			SupportedImageFormats: []string{string(raw.Type)},
		},
	}
	if l.Instance != nil {
		info.InstanceDir = l.Instance.Dir
	}
	return info
}

func (l *LimaChDriver) Configure(_ context.Context, inst *limatype.Instance) (*driver.ConfiguredDriver, error) {
	cfg := inst.Config
	if cfg.MountType == nil {
		cfg.MountType = new(string)
		*cfg.MountType = limatype.VIRTIOFS
	}
	// SSH over vsock needs systemd 256 in the guest: Alpine has OpenRC. SSH goes through passt's forward.
	if cfg.SSH.OverVsock == nil {
		cfg.SSH.OverVsock = new(bool)
	}
	l.Instance = inst
	l.SSHLocalPort = inst.SSHLocalPort
	return &driver.ConfiguredDriver{Driver: l}, nil
}

// Validate refuses what this driver cannot run: no KVM (virtualization off in the firmware, or the user not allowed
// /dev/kvm), another mount type, another architecture than the host's.
func (l *LimaChDriver) Validate(_ context.Context) error {
	if err := kvmUsable(); err != nil {
		return err
	}
	cfg := l.Instance.Config
	if cfg.MountType != nil && *cfg.MountType != limatype.VIRTIOFS {
		return fmt.Errorf("ressac-ch: mountType %q unsupported, only virtiofs", *cfg.MountType)
	}
	if cfg.Arch != nil && !limatype.IsNativeArch(*cfg.Arch) {
		return fmt.Errorf("ressac-ch: arch %q is not this host's", *cfg.Arch)
	}
	_, err := findTools()
	return err
}

// ErrNoKVM and ErrKVMDenied tell Ressac which message to show (host/machine.ts reads them in limactl's output).
var (
	ErrNoKVM     = errors.New("ressac-ch: no /dev/kvm (virtualization is off in the firmware settings, or KVM is not loaded)")
	ErrKVMDenied = errors.New("ressac-ch: /dev/kvm is not open to this user (add the user to the kvm group)")
)

func kvmUsable() error {
	f, err := os.OpenFile("/dev/kvm", os.O_RDWR|syscall.O_CLOEXEC, 0)
	if err == nil {
		return f.Close()
	}
	if errors.Is(err, os.ErrNotExist) {
		return ErrNoKVM
	}
	if errors.Is(err, os.ErrPermission) {
		return ErrKVMDenied
	}
	return fmt.Errorf("ressac-ch: /dev/kvm: %w", err)
}

func (l *LimaChDriver) Create(_ context.Context) error { return nil }

func (l *LimaChDriver) CreateDisk(ctx context.Context) error {
	return driverutil.EnsureDisk(ctx, l.Instance.Dir, *l.Instance.Config.Disk, raw.Type)
}

func (l *LimaChDriver) path(name string) string { return filepath.Join(l.Instance.Dir, name) }

func (l *LimaChDriver) pidFile() string { return l.path(filenames.PIDFile(*l.Instance.Config.VMType)) }

// startHelper starts a helper with its output in <instance>/<name>.log. The channel is closed once it has exited for
// good. With restart, a helper that exits while the machine runs is started again: a guest reboot (Lima's first boot
// on Alpine reboots) makes Cloud Hypervisor reconnect its vhost-user devices, and virtiofsd exits at the first
// disconnection. One that dies within restartMin of its start is left dead: starting it again would not heal it.
func (l *LimaChDriver) startHelper(name string, mk func() *exec.Cmd, restart bool) (<-chan struct{}, error) {
	h := &helper{name: name, mk: mk, restart: restart}
	l.mu.Lock()
	l.helpers = append(l.helpers, h)
	l.mu.Unlock()
	run := func(flags int) (*os.File, error) {
		log, err := os.OpenFile(l.path(name+".log"), os.O_CREATE|os.O_WRONLY|flags, 0o644)
		if err != nil {
			return nil, err
		}
		cmd := mk()
		cmd.Stdout, cmd.Stderr = log, log
		// Killed with the driver even when it is SIGKILLed: a machine never outlives Lima's host agent.
		cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
		logrus.Infof("ressac-ch: starting %s: %v", name, cmd.Args)
		l.mu.Lock()
		defer l.mu.Unlock()
		if l.stopping {
			log.Close()
			return nil, fmt.Errorf("ressac-ch: %s: the machine is stopping", name)
		}
		if err := cmd.Start(); err != nil {
			log.Close()
			return nil, fmt.Errorf("ressac-ch: %s: %w", name, err)
		}
		h.cur = cmd
		return log, nil
	}
	log, err := run(os.O_TRUNC)
	if err != nil {
		return nil, err
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			started := time.Now()
			err := h.cur.Wait()
			log.Close()
			l.mu.Lock()
			again := h.restart && !l.stopping
			l.mu.Unlock()
			if !again {
				return
			}
			if time.Since(started) < restartMin {
				logrus.Errorf("ressac-ch: %s exited %v after its start (%v): not started again", name, time.Since(started), err)
				return
			}
			logrus.Warnf("ressac-ch: %s exited (%v): starting it again", name, err)
			if log, err = run(os.O_APPEND); err != nil {
				logrus.WithError(err).Errorf("ressac-ch: %s", name)
				return
			}
		}
	}()
	return done, nil
}

// restartMin: see startHelper.
const restartMin = 2 * time.Second

// errExited: the helper exited before its socket appeared (waitSocket).
var errExited = errors.New("exited before its socket appeared")

// waitSocket waits for a helper's socket to exist (it creates it once it listens), or for the helper to exit.
func waitSocket(ctx context.Context, path string, exited <-chan struct{}) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	for {
		if _, err := os.Stat(path); err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("ressac-ch: %s never appeared", path)
		case <-exited:
			return fmt.Errorf("ressac-ch: %w: %s (see its log in the instance folder)", errExited, path)
		case <-time.After(20 * time.Millisecond):
		}
	}
}

func (l *LimaChDriver) Start(ctx context.Context) (chan error, error) {
	tools, err := findTools()
	if err != nil {
		return nil, err
	}
	cfg := l.Instance.Config
	l.mu.Lock()
	l.stopping = false
	l.mu.Unlock()
	for _, s := range []string{apiSocket, vsockSocket, netSocket} {
		_ = os.Remove(l.path(s))
	}
	ok := false
	defer func() {
		if !ok {
			l.killAll()
		}
	}()

	// One virtiofsd per shared folder, in its own namespaces (user, mount, pid, net): a guest that took over virtiofsd
	// sees the shared folder only, and no network. The user namespace maps the user to itself, so the guest sees the
	// files' real owners. Where unprivileged user namespaces are closed (Ubuntu's AppArmor rule), it runs without one.
	sandbox := []string{"--sandbox=namespace", fmt.Sprintf("--uid-map=:%d:%d:1:", os.Getuid(), os.Getuid()),
		fmt.Sprintf("--gid-map=:%d:%d:1:", os.Getgid(), os.Getgid())}
	owner := ownerArgs(os.Getuid(), os.Getgid())
	var fsArgs []string
	for i, m := range cfg.Mounts {
		sock := l.path(fmt.Sprintf("virtiofs%d.sock", i))
		location, err := filepath.Abs(m.Location)
		if err != nil {
			return nil, err
		}
		name := fmt.Sprintf("virtiofsd%d", i)
		start := func(sandbox []string) error {
			args := append(append([]string{"--socket-path=" + sock, "--shared-dir=" + location, "--cache=auto"}, owner...), sandbox...)
			if m.Writable == nil || !*m.Writable {
				args = append(args, "--readonly")
			}
			mk := func() *exec.Cmd {
				_ = os.Remove(sock) // the socket of a previous run, which nothing listens on any more
				return exec.Command(tools.Virtiofsd, args...)
			}
			done, err := l.startHelper(name, mk, true)
			if err != nil {
				return err
			}
			return waitSocket(ctx, sock, done)
		}
		if err := start(sandbox); err != nil {
			// Only a sandboxed virtiofsd that exited falls back: a slow one still runs, and might yet serve its socket.
			if len(sandbox) == 1 || !errors.Is(err, errExited) {
				return nil, err
			}
			logrus.WithError(err).Warnf("ressac-ch: %s cannot run in its namespace sandbox (unprivileged user namespaces closed?): started without", name)
			sandbox = []string{"--sandbox=none"}
			if err := start(sandbox); err != nil {
				return nil, err
			}
		}
		fsArgs = append(fsArgs, "--fs", fmt.Sprintf("tag=%s,socket=%s", limayaml.MountTag(m.Location, *m.MountPoint), sock))
	}

	// passt in vhost-user mode: the guest's DHCP and its SSH port on the host's 127.0.0.1 only. No DNS of its own: passt
	// reads the host's resolver once, at start, and Lima's host resolver (lima.yaml) follows a network change. No other inbound port: the guest's servers stay inside, as on macOS. IPv4 only, as
	// Lima's usernet on macOS: no IPv6 in the guest, so nothing of the host's that listens on ::1 only is reachable.
	netSock := l.path(netSocket)
	mkPasst := func() *exec.Cmd {
		_ = os.Remove(netSock)
		return exec.Command(tools.Passt, "--foreground", "--vhost-user", "--ipv4-only", "--socket", netSock,
			"--address", guestIP, "--netmask", prefixLen, "--gateway", gatewayIP, "--no-dhcp-dns", "--no-dhcp-search",
			"--tcp-ports", fmt.Sprintf("127.0.0.1/%d:22", l.SSHLocalPort), "--udp-ports", "none")
	}
	passtDone, err := l.startHelper("passt", mkPasst, true)
	if err != nil {
		return nil, err
	}
	if err := waitSocket(ctx, netSock, passtDone); err != nil {
		return nil, err
	}

	memory, err := units.RAMInBytes(*cfg.Memory)
	if err != nil {
		return nil, err
	}
	args := []string{
		"--api-socket", "path=" + l.path(apiSocket),
		"--firmware", tools.Firmware,
		"--cpus", "boot=" + strconv.Itoa(*cfg.CPUs),
		// shared=on: virtiofsd and passt map the guest's memory (vhost-user).
		"--memory", fmt.Sprintf("size=%d,shared=on", memory),
		// CH requires image_type: it does not guess the format from the content.
		"--disk", "path=" + l.path(filenames.Disk) + ",image_type=raw",
		"path=" + l.path(filenames.CIDataISO) + ",image_type=raw,readonly=on",
		// Lima's MAC for the instance, as the vz driver gives it: the cidata's network-config names eth0 by it.
		"--net", fmt.Sprintf("vhost_user=true,socket=%s,mac=%s", netSock, limayaml.MACAddress(l.Instance.Dir)),
		"--vsock", fmt.Sprintf("cid=3,socket=%s", l.path(vsockSocket)),
		// The guest returns unused memory to the host, as the balloon does on macOS.
		"--balloon", "size=0,free_page_reporting=on",
		"--serial", "file=" + l.path(filenames.SerialLog),
		// The virtio console (hvc0) too, as Lima's vz driver keeps it: some images log there and not on ttyS0.
		"--console", "file=" + l.path(filenames.SerialVirtioLog),
		"--rng", "src=/dev/urandom",
	}
	args = append(args, fsArgs...)
	// Landlock: Cloud Hypervisor opens nothing beyond what its configuration names (disks, firmware, sockets, logs) and
	// the instance folder, where it reconnects to the vhost-user sockets after a guest reboot and makes the vsock ones.
	// Without Landlock in the kernel it runs as before.
	if landlockAvailable() {
		args = append(args, "--landlock", "--landlock-rules", "path="+l.Instance.Dir+",access=rw")
	} else {
		logrus.Warn("ressac-ch: the kernel has no Landlock: cloud-hypervisor runs without it")
	}
	exited, err := l.startHelper("cloud-hypervisor", func() *exec.Cmd { return exec.Command(tools.CloudHypervisor, args...) }, false)
	if err != nil {
		return nil, err
	}
	vmmDone := make(chan error, 1)
	l.mu.Lock()
	l.vmm = l.helpers[len(l.helpers)-1]
	l.vmmDone = vmmDone
	vmmPID := l.vmm.cur.Process.Pid
	l.mu.Unlock()
	// Lima reads the machine as Running only with <vmType>.pid naming a live process (the vz driver writes its own):
	// here Cloud Hypervisor's, so that `limactl stop -f` ends the machine itself.
	if err := store.WritePIDFile(l.pidFile(), vmmPID); err != nil {
		return nil, err
	}
	go func() {
		<-exited
		_ = os.Remove(l.pidFile())
		// The guest powered off or CH failed: its helpers serve nothing any more.
		l.killAll()
		vmmDone <- errors.New("ressac-ch: cloud-hypervisor exited")
		close(vmmDone)
	}()
	ok = true
	return vmmDone, nil
}

// landlockAvailable: Landlock is among the kernel's active security modules.
func landlockAvailable() bool {
	lsm, err := os.ReadFile("/sys/kernel/security/lsm")
	if err != nil {
		return false
	}
	for _, m := range strings.Split(strings.TrimSpace(string(lsm)), ",") {
		if m == "landlock" {
			return true
		}
	}
	return false
}

// api sends one request to Cloud Hypervisor's REST API on its unix socket.
func (l *LimaChDriver) api(ctx context.Context, method, endpoint string) error {
	client := http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", l.path(apiSocket))
	}}}
	req, err := http.NewRequestWithContext(ctx, method, "http://localhost/api/v1/"+endpoint, http.NoBody)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("ressac-ch: %s %s: %s", method, endpoint, resp.Status)
	}
	return nil
}

// Stop asks the guest to power off (ACPI), waits 30 s, then ends the machine and its helpers.
func (l *LimaChDriver) Stop(ctx context.Context) error {
	l.mu.Lock()
	vmm, vmmDone := l.vmm, l.vmmDone
	l.mu.Unlock()
	if vmm == nil {
		return nil
	}
	if err := l.api(ctx, http.MethodPut, "vm.power-button"); err != nil {
		logrus.WithError(err).Warn("ressac-ch: power button")
	}
	select {
	case <-vmmDone:
	case <-time.After(30 * time.Second):
		_ = l.api(ctx, http.MethodPut, "vmm.shutdown")
		select {
		case <-vmmDone:
		case <-time.After(5 * time.Second):
		}
	}
	l.killAll()
	return nil
}

func (l *LimaChDriver) killAll() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.stopping = true
	for i := len(l.helpers) - 1; i >= 0; i-- {
		if c := l.helpers[i].cur; c != nil && c.Process != nil {
			_ = c.Process.Signal(syscall.SIGTERM)
		}
	}
	l.helpers = nil
	l.vmm = nil
}

// Idle: no machine running (main exits on SIGTERM then, see main.go).
func (l *LimaChDriver) Idle() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.vmm == nil
}

// GuestAgentConn connects to the guest agent's vsock port through Cloud Hypervisor's hybrid vsock: its unix socket
// takes « CONNECT <port>\n » and answers « OK <host port>\n ».
func (l *LimaChDriver) GuestAgentConn(ctx context.Context) (net.Conn, string, error) {
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", l.path(vsockSocket))
	if err != nil {
		return nil, "", err
	}
	if _, err := fmt.Fprintf(conn, "CONNECT %d\n", vsockPort); err != nil {
		conn.Close()
		return nil, "", err
	}
	// Byte by byte: the guest agent (a gRPC server) writes as soon as it accepts, right behind CH's answer on the same
	// stream, and those bytes belong to the caller.
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	var line []byte
	b := make([]byte, 1)
	for len(line) < 64 && (len(line) == 0 || line[len(line)-1] != '\n') {
		if _, err = conn.Read(b); err != nil {
			break
		}
		line = append(line, b[0])
	}
	if err != nil || !strings.HasPrefix(string(line), "OK ") || line[len(line)-1] != '\n' {
		conn.Close()
		return nil, "", fmt.Errorf("ressac-ch: vsock handshake: %q %v", line, err)
	}
	_ = conn.SetReadDeadline(time.Time{})
	return conn, "vsock", nil
}

func (l *LimaChDriver) ForwardGuestAgent(_ context.Context) bool { return false }

func (l *LimaChDriver) SSHAddress(_ context.Context) (string, error) { return "127.0.0.1", nil }

func (l *LimaChDriver) AdditionalSetupForSSH(_ context.Context) error { return nil }

func (l *LimaChDriver) Delete(_ context.Context) error { return nil }

func (l *LimaChDriver) InspectStatus(_ context.Context, _ *limatype.Instance) string { return "" }

func (l *LimaChDriver) BootScripts(_ context.Context) (map[string][]byte, error) { return nil, nil }

func (l *LimaChDriver) RunGUI(_ context.Context) error { return errors.New("ressac-ch: no display") }

func (l *LimaChDriver) ChangeDisplayPassword(_ context.Context, _ string) error {
	return errors.New("ressac-ch: no display")
}

func (l *LimaChDriver) DisplayConnection(_ context.Context) (string, error) { return "", nil }

var errNoSnapshots = errors.New("ressac-ch: snapshots unsupported")

func (l *LimaChDriver) CreateSnapshot(_ context.Context, _ string) error { return errNoSnapshots }
func (l *LimaChDriver) ApplySnapshot(_ context.Context, _ string) error  { return errNoSnapshots }
func (l *LimaChDriver) DeleteSnapshot(_ context.Context, _ string) error { return errNoSnapshots }
func (l *LimaChDriver) ListSnapshots(_ context.Context) ([]driver.Snapshot, error) {
	return nil, errNoSnapshots
}

// workshopUID is the uid (and gid) of the workshop container's user (`node` in its image).
const workshopUID = 1000

// ownerArgs makes the guest see the user's files as the workshop user's, whatever the user's own uid: virtiofs checks
// permissions in the guest (default_permissions), so a folder of mode 0700 owned by uid 1002 was closed to `node`
// (1000), and the agent could not read its session's MCP config. Nothing in the guest but root (which bypasses the
// check) and the workshop touches the shared folders.
func ownerArgs(uid, gid int) []string {
	var args []string
	if uid != workshopUID {
		args = append(args, fmt.Sprintf("--translate-uid=map:%d:%d:1", workshopUID, uid))
	}
	if gid != workshopUID {
		args = append(args, fmt.Sprintf("--translate-gid=map:%d:%d:1", workshopUID, gid))
	}
	return args
}
