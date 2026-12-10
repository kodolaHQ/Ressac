// SPDX-FileCopyrightText: Copyright The Lima Authors
// SPDX-License-Identifier: Apache-2.0

// Package hcs is Ressac's Lima driver for Windows hosts: Lima's hcs driver (Hyper-V, through the Host Compute
// Service), served as the external driver ressac-hcs, with the shared folders as HCS Plan 9 shares and the guest agent
// over hvsocket (see ../README.md for every change).
package hcs

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Microsoft/go-winio"
	"github.com/Microsoft/go-winio/pkg/guid"
	"github.com/Microsoft/hcsshim/hcn"
	"github.com/docker/go-units"
	"github.com/lima-vm/go-qcow2reader/image/qcow2"
	"github.com/lima-vm/go-qcow2reader/image/raw"
	"github.com/lima-vm/go-qcow2reader/image/vhdx"
	"github.com/sirupsen/logrus"

	"github.com/lima-vm/lima/v2/pkg/driver"
	"github.com/lima-vm/lima/v2/pkg/driverutil"
	"github.com/lima-vm/lima/v2/pkg/iso9660util"
	"github.com/lima-vm/lima/v2/pkg/limatype"
	"github.com/lima-vm/lima/v2/pkg/limatype/filenames"
	"github.com/lima-vm/lima/v2/pkg/reflectutil"
	"github.com/lima-vm/lima/v2/pkg/store"
)


var knownYamlProperties = []string{
	"AdditionalDisks",
	"Arch",
	"Audio",
	"CACertificates",
	"Containerd",
	"CopyToHost",
	"CPUs",
	"CPUType",
	"Disk",
	"DNS",
	"Env",
	"Firmware",
	"GuestInstallPrefix",
	"HostResolver",
	"Images",
	"Memory",
	"Message",
	"MinimumLimaVersion",
	"Mounts",
	"MountType",
	"MountTypesUnsupported",
	"MountInotify",
	"NestedVirtualization",
	"NetworkOpts",
	"Networks",
	"OS",
	"Param",
	"Plain",
	"PortForwards",
	"Probes",
	"PropagateProxyEnv",
	"Provision",
	"SSH",
	"TimeZone",
	"TPM",
	"UpgradePackages",
	"User",
	"Video",
	"VMType",
	"VMOpts",
}

// DriverVersion is set by main from the build's version.
var DriverVersion = "dev"

// The guest agent's vsock port, as ressac-vz and ressac-ch.
const vsockPort = 2222

// hostFwdPort: ressac-guest hostfwd's vsock port (guest/ressac-guest HostFwdPort).
const hostFwdPort = 5281

type LimaHcsDriver struct {
	Instance *limatype.Instance

	SSHLocalPort int

	mu             sync.Mutex
	system         hcsSystem
	runtimeID      string // the VM id hvsocket addresses
	serialListener net.Listener
	sshListener    net.Listener
	hostFwd        net.Listener
	sshAddress     string
}

var _ driver.Driver = (*LimaHcsDriver)(nil)

func New() *LimaHcsDriver {
	return &LimaHcsDriver{}
}

func (l *LimaHcsDriver) Configure(ctx context.Context, inst *limatype.Instance) (*driver.ConfiguredDriver, error) {
	cfg := inst.Config
	if cfg.MountType == nil {
		cfg.MountType = new(string)
		*cfg.MountType = limatype.NINEP
	}
	if err := validateConfig(ctx, cfg); err != nil {
		return nil, err
	}

	l.Instance = inst
	l.SSHLocalPort = inst.SSHLocalPort

	return &driver.ConfiguredDriver{
		Driver: l,
	}, nil
}

func (l *LimaHcsDriver) Validate(ctx context.Context) error {
	// Configure, which deletion also uses, runs validateConfig, so this start-time check is here.
	if cfg := l.Instance.Config; cfg != nil && cfg.NetworkOpts.HostLoopback != nil && !*cfg.NetworkOpts.HostLoopback {
		return fmt.Errorf("field `networkOpts.hostLoopback: false` is not supported for vmType: %s", limatype.HCS)
	}
	return validateConfig(ctx, l.Instance.Config)
}

func validateConfig(_ context.Context, cfg *limatype.LimaYAML) error {
	if cfg == nil {
		return errors.New("configuration is nil")
	}
	// The shares are HCS Plan 9 shares mounted by the boot script; Lima's own 9p fstab lines (trans=virtio) fail, nofail.
	if cfg.MountType != nil && *cfg.MountType != limatype.NINEP {
		return fmt.Errorf("ressac-hcs: mountType %q unsupported, only 9p", *cfg.MountType)
	}
	if len(cfg.BlockDevices) > 0 {
		return fmt.Errorf("field `blockDevices` is not supported for vmType: %s", limatype.HCS)
	}
	// TODO: revise this list for HCS
	if cfg.VMType != nil {
		if unknown := reflectutil.UnknownNonEmptyFields(cfg, knownYamlProperties...); len(unknown) > 0 {
			logrus.Warnf("Ignoring: vmType %s: %+v", *cfg.VMType, unknown)
		}
	}

	if cfg.OS != nil && *cfg.OS == limatype.WINDOWS {
		return errors.New("currently Windows guest OS is only supported on QEMU")
	}

	if !limatype.IsNativeArch(*cfg.Arch) {
		return fmt.Errorf("unsupported arch: %#q", *cfg.Arch)
	}

	if cfg.TPM != nil && *cfg.TPM {
		return errors.New("field `tpm` is not supported on HCS driver")
	}

	if cfg.VMType != nil {
		if cfg.Mounts != nil {
			for i, mount := range cfg.Mounts {
				if unknown := reflectutil.UnknownNonEmptyFields(mount); len(unknown) > 0 {
					logrus.Warnf("Ignoring: vmType %s: mounts[%d]: %+v", *cfg.VMType, i, unknown)
				}
			}
		}

		if cfg.Networks != nil {
			for i, network := range cfg.Networks {
				if unknown := reflectutil.UnknownNonEmptyFields(network); len(unknown) > 0 {
					logrus.Warnf("Ignoring: vmType %s: networks[%d]: %+v", *cfg.VMType, i, unknown)
				}
			}
		}

		if cfg.Audio.Device != nil {
			audioDevice := *cfg.Audio.Device
			if audioDevice != "" {
				logrus.Warnf("Ignoring: vmType %s: `audio.device`: %+v", *cfg.VMType, audioDevice)
			}
		}

		if cfg.HostResolver.Enabled == nil {
			cfg.HostResolver.Enabled = new(false)
		}
		if *cfg.HostResolver.Enabled {
			return errors.New("the HCS driver does not support HostResolver.Enabled")
		}
	}

	return nil
}

// guestHelper is ressac-guest (vm-driver/guest, built for the guest), shipped next to this driver: the boot script
// brings it into the guest, so the image stays the same for every system.
var guestHelper = func() string {
	exe, _ := os.Executable()
	return filepath.Join(filepath.Dir(exe), "ressac-guest")
}()

// guestNetwork is the boot script's network part. HCN's NAT gives the guest a route to the host's adapter and the LAN,
// where Lima's user-mode network on macOS and Linux gives it only the internet and the host's loopback at 192.168.5.2:
//   - 192.168.5.2 on lo, every TCP connection to it sent (DNAT) to ressac-guest hostfwd, which takes it to the host's
//     127.0.0.1 through the driver (hostForward);
//   - out of the uplink, private, shared and link-local destinations refused (the gateway's DNS and DHCP kept, and the
//     replies of connections made to the guest, as Lima's SSH), for the guest and its containers alike. mangle, not
//     filter: netavark rewrites filter's FORWARD as containers come and go.
const guestNetwork = `set -- $(ip route show default)
gw=$3 dev=$5
ip addr add 192.168.5.2/32 dev lo 2>/dev/null || ip addr show dev lo | grep -q ' 192.168.5.2/32 '
for c in PREROUTING OUTPUT; do
  iptables -t nat -C $c -d 192.168.5.2/32 -p tcp -j DNAT --to-destination 192.168.5.2:5281 2>/dev/null ||
    iptables -t nat -A $c -d 192.168.5.2/32 -p tcp -j DNAT --to-destination 192.168.5.2:5281
done
for t in iptables ip6tables; do
  $t -t mangle -N RESSAC-LAN 2>/dev/null || $t -t mangle -F RESSAC-LAN
  $t -t mangle -A RESSAC-LAN -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  for c in OUTPUT FORWARD; do $t -t mangle -C $c -o "$dev" -j RESSAC-LAN 2>/dev/null || $t -t mangle -A $c -o "$dev" -j RESSAC-LAN; done
done
iptables -t mangle -A RESSAC-LAN -d "$gw" -p udp -m multiport --dports 53,67 -j RETURN
iptables -t mangle -A RESSAC-LAN -d "$gw" -p tcp --dport 53 -j RETURN
for n in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10; do iptables -t mangle -A RESSAC-LAN -d $n -j DROP; done
ip6tables -t mangle -A RESSAC-LAN -p ipv6-icmp -j RETURN
for n in fe80::/10 fc00::/7; do ip6tables -t mangle -A RESSAC-LAN -d $n -j DROP; done
start-stop-daemon -S -b -x /run/ressac-guest -- hostfwd
`

// BootScripts writes ressac-guest into the guest's /run, mounts each share (m0, m1… in the order of Lima's mounts) at
// its mountPoint, and sets up the guest's network (guestNetwork), at every boot.
func (l *LimaHcsDriver) BootScripts(_ context.Context) (map[string][]byte, error) {
	bin, err := os.ReadFile(guestHelper)
	if err != nil {
		return nil, fmt.Errorf("ressac-hcs: the guest's mount helper: %w", err)
	}
	var b strings.Builder
	b.WriteString("#!/bin/sh\nset -eu\nbase64 -d >/run/ressac-guest <<'EOF'\n")
	enc := base64.StdEncoding.EncodeToString(bin)
	for len(enc) > 76 {
		b.WriteString(enc[:76] + "\n")
		enc = enc[76:]
	}
	b.WriteString(enc + "\nEOF\nchmod 700 /run/ressac-guest\nfor m in hv_sock 9pnet_fd 9p; do modprobe $m; done\n")
	for i, m := range l.Instance.Config.Mounts {
		fmt.Fprintf(&b, "mkdir -p %s\n/run/ressac-guest mount m%d %s", shQuote(*m.MountPoint), i, shQuote(*m.MountPoint))
		if !*m.Writable {
			b.WriteString(" ro")
		}
		b.WriteString("\n")
	}
	b.WriteString(guestNetwork)
	return map[string][]byte{"05-ressac-guest.sh": []byte(b.String())}, nil
}

func shQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// InspectStatus: Lima's client never asks an external driver (its pid files decide).
func (l *LimaHcsDriver) InspectStatus(_ context.Context, _ *limatype.Instance) string { return "" }

// names gives this instance's compute system, network and endpoint for the current user.
func (l *LimaHcsDriver) names() (system, network, endpoint, sid string, err error) {
	sid, err = userSID()
	if err != nil {
		return "", "", "", "", err
	}
	system, network, endpoint = names(l.Instance.Name, l.Instance.Dir, sid)
	return system, network, endpoint, sid, nil
}

func (l *LimaHcsDriver) Delete(_ context.Context) error {
	_, network, endpoint, _, err := l.names()
	if err != nil {
		return err
	}
	return removeLeft(network, endpoint)
}

func (l *LimaHcsDriver) Start(ctx context.Context) (_ chan error, err error) {
	inst := l.Instance
	diskPath := filepath.Join(inst.Dir, filenames.Disk) + ".vhdx"
	isoPath := filepath.Join(inst.Dir, filenames.CIDataISO)
	vmID, networkName, endpointName, sid, err := l.names()
	if err != nil {
		return nil, err
	}

	// A killed driver leaves its endpoint and network, and the guest agent's socket file (Windows keeps an AF_UNIX
	// socket's file once its process is gone): the next start would fail on them.
	if err := removeLeft(networkName, endpointName); err != nil {
		return nil, fmt.Errorf("failed to remove the left HCN network: %w", err)
	}
	if err := os.Remove(filepath.Join(inst.Dir, filenames.GuestAgentSock)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	network, err := ensureNetwork(networkName)
	if err != nil {
		return nil, err
	}
	endpoint, err := ensureEndpoint(network, endpointName, inst.Dir)
	if err != nil {
		return nil, err
	}

	pipeName := `\\.\pipe\` + vmID + `-com1`
	ln, err := winio.ListenPipe(pipeName, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to listen on %#q: %w", pipeName, err)
	}
	l.serialListener = ln
	go serveSerial(ln, filepath.Join(inst.Dir, filenames.SerialLog))

	for _, p := range []string{diskPath, isoPath} {
		if err := hcsGrantVMAccess(vmID, p); err != nil {
			return nil, fmt.Errorf("failed to grant VM access to %#q: %w", p, err)
		}
	}

	memBytes, err := units.RAMInBytes(*inst.Config.Memory)
	if err != nil {
		return nil, err
	}
	var shares []share
	for i, m := range inst.Config.Mounts {
		shares = append(shares, share{Name: "m" + strconv.Itoa(i), Path: m.Location, ReadOnly: !*m.Writable})
	}
	config, err := buildVMConfig(vmConfig{
		DiskPath: diskPath, ISOPath: isoPath, EndpointID: endpoint.Id, MACAddress: endpoint.MacAddress, SerialPipe: pipeName,
		CPUs: *inst.Config.CPUs, MemoryMiB: memBytes >> 20, Shares: shares, UserSID: sid,
	})
	if err != nil {
		return nil, err
	}
	logrus.Debugf("HCS compute system config: %s", config)

	system, err := createComputeSystem(ctx, vmID, config)
	if err != nil {
		return nil, err
	}
	l.mu.Lock()
	l.system = system
	l.mu.Unlock()
	// Lima's host agent calls no Stop after a failed Start: the system would keep its name (every next start fails on
	// "already exists") and this driver would never be idle. Ended here, the driver exits and Lima's next start cleans up.
	defer func() {
		if err == nil {
			return
		}
		l.mu.Lock()
		defer l.mu.Unlock()
		_ = terminateComputeSystem(context.Background(), l.system)
		hcsCloseComputeSystem(l.system)
		l.system = 0
	}()
	if err := startComputeSystem(ctx, system); err != nil {
		return nil, err
	}
	// Lima reads the machine as Running only with <vmType>.pid naming a live process: this driver's own, whose exit
	// ends the machine (ShouldTerminateOnLastHandleClosed), so `limactl stop -f` stops it.
	pidFile := filepath.Join(inst.Dir, filenames.PIDFile(*inst.Config.VMType))
	if err := store.WritePIDFile(pidFile, os.Getpid()); err != nil {
		return nil, err
	}
	props, err := getComputeSystemProperties(ctx, vmID)
	if err != nil {
		return nil, err
	}
	l.mu.Lock()
	l.runtimeID = props.RuntimeID
	l.mu.Unlock()

	for i := range 50 {
		endpoint, err = hcn.GetEndpointByName(endpointName)
		if err != nil {
			logrus.Warnf("failed in GetEndpointByName: %s", err.Error())
			time.Sleep(2 * time.Second)
			continue
		}
		if len(endpoint.IpConfigurations) == 0 {
			if i == 49 {
				return nil, fmt.Errorf("HNS did not assign an IP address to the endpoint %#q", endpoint.Name)
			}
			time.Sleep(2 * time.Second)
			continue
		}
		l.sshAddress = endpoint.IpConfigurations[0].IpAddress
		logrus.Infof("HCS: the guest is expected to get %s (MAC %s)", l.sshAddress, endpoint.MacAddress)
		break
	}
	if err := l.sshProxy(); err != nil {
		return nil, err
	}
	if err := l.hostForward(props.RuntimeID); err != nil {
		return nil, err
	}

	errCh := make(chan error, 1)
	go func() {
		result, waitErr := hcsWaitForComputeSystemExit(ctx, system, hcsTimeoutInfinite)
		_ = os.Remove(pidFile)
		if waitErr != nil {
			errCh <- fmt.Errorf("HCS compute system exited: %w (result=%s)", waitErr, result)
			return
		}
		errCh <- nil
	}()
	return errCh, nil
}

// sshProxy forwards 127.0.0.1:SSHLocalPort to the guest's sshd on the HCN network. Lima's client never asks an
// external driver for the guest's address: limactl shell goes to 127.0.0.1, as with ressac-ch.
func (l *LimaHcsDriver) sshProxy() error {
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(l.SSHLocalPort)))
	if err != nil {
		return err
	}
	l.sshListener = ln
	target := net.JoinHostPort(l.sshAddress, "22")
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				g, err := net.DialTimeout("tcp", target, 10*time.Second)
				if err != nil {
					return
				}
				defer g.Close()
				go func() { _, _ = io.Copy(g, c); _ = g.(*net.TCPConn).CloseWrite() }()
				_, _ = io.Copy(c, g)
			}()
		}
	}()
	return nil
}

// hostForward serves ressac-guest hostfwd's connections (hvsocket, vsock port hostFwdPort from this VM only): each
// starts with the port the guest asked of 192.168.5.2 (2 bytes, big endian), then goes to 127.0.0.1 on that port, as
// Lima's user-mode network does on macOS and Linux. The guest reaches the host's loopback only this way: its HCN
// adapter is refused by the guest's own rules (BootScripts).
func (l *LimaHcsDriver) hostForward(runtimeID string) error {
	vmID, err := guid.FromString(runtimeID)
	if err != nil {
		return fmt.Errorf("ressac-hcs: no VM id: %w", err)
	}
	ln, err := winio.ListenHvsock(&winio.HvsockAddr{VMID: vmID, ServiceID: winio.VsockServiceID(hostFwdPort)})
	if err != nil {
		return fmt.Errorf("ressac-hcs: the host forward: %w", err)
	}
	l.hostFwd = ln
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				var port uint16
				if err := binary.Read(c, binary.BigEndian, &port); err != nil || port == 0 {
					return
				}
				h, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(int(port))), 10*time.Second)
				if err != nil {
					return
				}
				defer h.Close()
				go func() { _, _ = io.Copy(h, c); _ = h.(*net.TCPConn).CloseWrite() }()
				_, _ = io.Copy(c, h)
			}()
		}
	}()
	return nil
}

func (l *LimaHcsDriver) RunGUI(_ context.Context) error {
	return errors.New("ressac-hcs: no display")
}

func (l *LimaHcsDriver) Stop(ctx context.Context) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.system == 0 {
		return nil
	}
	if err := terminateComputeSystem(ctx, l.system); err != nil {
		return err
	}
	hcsCloseComputeSystem(l.system)
	l.system = 0
	for _, ln := range []net.Listener{l.serialListener, l.sshListener, l.hostFwd} {
		if ln != nil {
			_ = ln.Close()
		}
	}
	_, network, endpoint, _, err := l.names()
	if err != nil {
		return err
	}
	return removeLeft(network, endpoint)
}

// Idle: no machine running (main exits on SIGTERM then, as ressac-ch).
func (l *LimaHcsDriver) Idle() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.system == 0
}

// GuestAgentConn dials the guest agent's vsock port through hvsocket (the compute system lets this user connect).
func (l *LimaHcsDriver) GuestAgentConn(ctx context.Context) (net.Conn, string, error) {
	l.mu.Lock()
	id := l.runtimeID
	l.mu.Unlock()
	vmID, err := guid.FromString(id)
	if err != nil {
		return nil, "", fmt.Errorf("ressac-hcs: no VM id: %w", err)
	}
	conn, err := winio.Dial(ctx, &winio.HvsockAddr{VMID: vmID, ServiceID: winio.VsockServiceID(vsockPort)})
	if err != nil {
		return nil, "", err
	}
	return conn, "vsock", nil
}

func (l *LimaHcsDriver) Info(_ context.Context) driver.Info {
	var info driver.Info
	info.Name = "ressac-hcs"
	info.VsockPort = vsockPort
	if l.Instance != nil {
		info.InstanceDir = l.Instance.Dir
	}
	info.Features = driver.DriverFeatures{
		// HCS natively uses VHDX only, RAW and QCOW2 are added here to avoid the default conversion to RAW.
		SupportedImageFormats: []string{string(raw.Type), string(qcow2.Type), string(vhdx.Type)},
	}
	return info
}

func (l *LimaHcsDriver) SSHAddress(_ context.Context) (string, error) { return "127.0.0.1", nil }

func (l *LimaHcsDriver) Create(_ context.Context) error {
	return nil
}

func (l *LimaHcsDriver) CreateDisk(ctx context.Context) error {
	disk := filepath.Join(l.Instance.Dir, filenames.Disk)
	_, err := os.Stat(disk)
	diskExisted := err == nil
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if !diskExisted {
		// driverutil.EnsureDisk would split an ISO image into `iso` plus an empty
		// disk, but HCS attaches only the VHDX disk and `cidata.iso`.
		image := filepath.Join(l.Instance.Dir, filenames.Image)
		isISO, err := iso9660util.IsISO9660(image)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if isISO {
			return fmt.Errorf("the HCS driver cannot boot from the ISO 9660 image %#q; use a disk image instead", image)
		}
	}
	if err := driverutil.EnsureDisk(ctx, l.Instance.Dir, *l.Instance.Config.Disk, vhdx.Type); err != nil {
		return err
	}
	if !diskExisted {
		if err := execFsutil(ctx, disk); err != nil {
			return fmt.Errorf("failed to clear the sparse flag on %#q: %w", disk, err)
		}
	}
	link := disk + ".vhdx"
	if _, err := os.Stat(link); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return os.Link(disk, link)
}

func (l *LimaHcsDriver) ChangeDisplayPassword(_ context.Context, _ string) error {
	return nil
}

func (l *LimaHcsDriver) DisplayConnection(_ context.Context) (string, error) {
	return "", nil
}

func (l *LimaHcsDriver) CreateSnapshot(_ context.Context, _ string) error {
	return errUnimplemented
}

func (l *LimaHcsDriver) ApplySnapshot(_ context.Context, _ string) error {
	return errUnimplemented
}

func (l *LimaHcsDriver) DeleteSnapshot(_ context.Context, _ string) error {
	return errUnimplemented
}

func (l *LimaHcsDriver) ListSnapshots(_ context.Context) ([]driver.Snapshot, error) {
	return nil, errUnimplemented
}

func (l *LimaHcsDriver) ForwardGuestAgent(_ context.Context) bool { return false }

func (l *LimaHcsDriver) AdditionalSetupForSSH(_ context.Context) error {
	return nil
}
