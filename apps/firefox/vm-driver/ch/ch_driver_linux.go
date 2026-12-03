// Package ch is Ressac's Lima driver for Linux hosts: the machine runs in Cloud Hypervisor (KVM), its folders shared
// by virtiofsd, its network given by passt (user mode: no root, no bridge), as macOS runs it in Virtualization.framework.
// All three are separate programs shipped next to this driver (Ressac's ressac-host/vm/libexec/lima/).
package ch

import (
	"bufio"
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
)

// DriverVersion is set by main from the build's version.
var DriverVersion = "dev"

const (
	// The guest agent's vsock port, as Lima's vz driver.
	vsockPort = 2222
	// The guest's address, gateway and DNS, as Lima's user-mode network (usernet) gives them on macOS: lima.yaml says
	// `dns: [192.168.5.2]`. passt maps the gateway to the host's loopback, as usernet does.
	guestIP   = "192.168.5.15"
	gatewayIP = "192.168.5.2"
	prefixLen = "24"
	// A fixed locally administered MAC: one machine per Ressac.
	guestMAC = "52:55:55:12:34:56"

	apiSocket   = "ch.sock"
	vsockSocket = "vsock.sock"
	netSocket   = "passt.sock"
)

// Tools are the programs the driver runs, found next to its own executable unless RESSAC_CH_TOOLS names their folder.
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
		dir = filepath.Dir(exe)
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

	mu      sync.Mutex
	procs   []*exec.Cmd // virtiofsd…, passt, then cloud-hypervisor (last)
	vmm     *exec.Cmd
	vmmDone chan error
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

// startHelper starts a helper with its output in <instance>/<name>.log. The channel is closed once it has exited.
func (l *LimaChDriver) startHelper(name string, cmd *exec.Cmd) (<-chan struct{}, error) {
	log, err := os.OpenFile(l.path(name+".log"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return nil, err
	}
	cmd.Stdout, cmd.Stderr = log, log
	// Killed with the driver even when it is SIGKILLed: a machine never outlives Lima's host agent.
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	logrus.Infof("ressac-ch: starting %s: %v", name, cmd.Args)
	if err := cmd.Start(); err != nil {
		log.Close()
		return nil, fmt.Errorf("ressac-ch: %s: %w", name, err)
	}
	done := make(chan struct{})
	go func() { _ = cmd.Wait(); log.Close(); close(done) }()
	l.mu.Lock()
	l.procs = append(l.procs, cmd)
	l.mu.Unlock()
	return done, nil
}

// waitSocket waits for a helper's socket to exist (it creates it once it listens).
func waitSocket(ctx context.Context, path string) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	for {
		if _, err := os.Stat(path); err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("ressac-ch: %s never appeared", path)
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
	for _, s := range []string{apiSocket, vsockSocket, netSocket} {
		_ = os.Remove(l.path(s))
	}
	ok := false
	defer func() {
		if !ok {
			l.killAll()
		}
	}()

	// One virtiofsd per shared folder: unprivileged, no sandbox of its own (it runs as the user, who owns the folders).
	var fsArgs []string
	for i, m := range cfg.Mounts {
		sock := l.path(fmt.Sprintf("virtiofs%d.sock", i))
		_ = os.Remove(sock)
		location, err := filepath.Abs(m.Location)
		if err != nil {
			return nil, err
		}
		args := []string{"--socket-path=" + sock, "--shared-dir=" + location, "--sandbox=none", "--cache=auto"}
		if m.Writable == nil || !*m.Writable {
			args = append(args, "--readonly")
		}
		if _, err := l.startHelper(fmt.Sprintf("virtiofsd%d", i), exec.Command(tools.Virtiofsd, args...)); err != nil {
			return nil, err
		}
		if err := waitSocket(ctx, sock); err != nil {
			return nil, err
		}
		fsArgs = append(fsArgs, "--fs", fmt.Sprintf("tag=%s,socket=%s", limayaml.MountTag(m.Location, *m.MountPoint), sock))
	}

	// passt in vhost-user mode: the guest's DHCP, DNS (to the host's resolver through the gateway) and its SSH port on
	// the host's 127.0.0.1 only. No other inbound port: the guest's servers stay inside, as on macOS.
	netSock := l.path(netSocket)
	if _, err := l.startHelper("passt", exec.Command(tools.Passt, "--foreground", "--vhost-user", "--socket", netSock,
		"--address", guestIP, "--netmask", prefixLen, "--gateway", gatewayIP, "--dns-forward", gatewayIP,
		"--tcp-ports", fmt.Sprintf("127.0.0.1/%d:22", l.SSHLocalPort), "--udp-ports", "none")); err != nil {
		return nil, err
	}
	if err := waitSocket(ctx, netSock); err != nil {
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
		"--disk", "path=" + l.path(filenames.Disk), "path=" + l.path(filenames.CIDataISO) + ",readonly=on",
		"--net", fmt.Sprintf("vhost_user=true,socket=%s,mac=%s", netSock, guestMAC),
		"--vsock", fmt.Sprintf("cid=3,socket=%s", l.path(vsockSocket)),
		// The guest returns unused memory to the host, as the balloon does on macOS.
		"--balloon", "size=0,free_page_reporting=on",
		"--serial", "file=" + l.path(filenames.SerialLog),
		"--console", "off",
		"--rng",
	}
	args = append(args, fsArgs...)
	vmm := exec.Command(tools.CloudHypervisor, args...)
	exited, err := l.startHelper("cloud-hypervisor", vmm)
	if err != nil {
		return nil, err
	}
	l.mu.Lock()
	l.vmm = vmm
	l.mu.Unlock()
	l.vmmDone = make(chan error, 1)
	go func() {
		<-exited
		l.vmmDone <- errors.New("ressac-ch: cloud-hypervisor exited")
		close(l.vmmDone)
	}()
	ok = true
	return l.vmmDone, nil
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
	if l.vmm == nil {
		return nil
	}
	if err := l.api(ctx, http.MethodPut, "vm.power-button"); err != nil {
		logrus.WithError(err).Warn("ressac-ch: power button")
	}
	select {
	case <-l.vmmDone:
	case <-time.After(30 * time.Second):
		_ = l.api(ctx, http.MethodPut, "vmm.shutdown")
		select {
		case <-l.vmmDone:
		case <-time.After(5 * time.Second):
		}
	}
	l.killAll()
	return nil
}

func (l *LimaChDriver) killAll() {
	l.mu.Lock()
	defer l.mu.Unlock()
	for i := len(l.procs) - 1; i >= 0; i-- {
		if p := l.procs[i].Process; p != nil {
			_ = p.Signal(syscall.SIGTERM)
		}
	}
	l.procs = nil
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
	r := bufio.NewReader(conn)
	line, err := r.ReadString('\n')
	if err != nil || !strings.HasPrefix(line, "OK ") {
		conn.Close()
		return nil, "", fmt.Errorf("ressac-ch: vsock handshake: %q %v", line, err)
	}
	if r.Buffered() > 0 {
		conn.Close()
		return nil, "", errors.New("ressac-ch: unexpected data after the vsock handshake")
	}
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
