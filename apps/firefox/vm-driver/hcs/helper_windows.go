// SPDX-FileCopyrightText: Copyright The Lima Authors
// SPDX-License-Identifier: Apache-2.0

package hcs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"strings"
	"syscall"

	"github.com/Microsoft/hcsshim/hcn"
	"github.com/sirupsen/logrus"

	"github.com/lima-vm/lima/v2/pkg/limayaml"
)

const (
	// hcsTimeoutInfinite corresponds to Win32 INFINITE.
	hcsTimeoutInfinite uint32 = 0xFFFFFFFF

	// These flags are not exported by the hcn package.
	netFlagEnableDNS     hcn.NetworkFlags = 1
	netFlagEnableDHCP    hcn.NetworkFlags = 2
	netFlagIsolateSwitch hcn.NetworkFlags = 32

	networkAddressPrefix = "192.168.10.0/24"
	networkGateway       = "192.168.10.1"
)

type computeSystemProperties struct {
	State     string `json:"State"`
	RuntimeID string `json:"RuntimeId"` // the VM id hvsocket addresses
}

var errNotFound = errors.New("not found")

// getComputeSystemProperties obtains compute system properties.
func getComputeSystemProperties(ctx context.Context, id string) (computeSystemProperties, error) {
	var properties computeSystemProperties
	system, err := hcsOpenComputeSystem(ctx, id, syscall.GENERIC_ALL)
	if err != nil {
		return properties, errNotFound
	}
	defer hcsCloseComputeSystem(system)

	op, err := hcsCreateOperation()
	if err != nil {
		return properties, fmt.Errorf("failed to create an HCS operation: %w", err)
	}
	defer hcsCloseOperation(op)

	if err := hcsGetComputeSystemProperties(ctx, system, op, "{}"); err != nil {
		return properties, fmt.Errorf("failed to get compute system properties: %w", err)
	}

	result, err := hcsWait(op, "hcsGetComputeSystemProperties", nil)
	if err != nil {
		return properties, fmt.Errorf("failed to get compute system properties: %w (result=%s)", err, result)
	}

	if err := json.Unmarshal([]byte(result), &properties); err != nil {
		return properties, fmt.Errorf("failed to decode compute system properties: %w", err)
	}

	return properties, nil
}

// share is a host folder the guest mounts over Plan 9 (hvsocket port 564).
type share struct {
	Name, Path string
	ReadOnly   bool
}

// vmConfig is what buildVMConfig needs: Lima's arguments, plus the shares and the user the hvsocket ports are open to.
type vmConfig struct {
	DiskPath, ISOPath, EndpointID, MACAddress, SerialPipe string
	CPUs                                                  int
	MemoryMiB                                             int64
	Shares                                                []share
	UserSID                                               string
}

// Plan 9 share flags (hcsshim's schema): ReadOnly is enforced by the host, the guest cannot remount it writable.
const (
	plan9ReadOnly      = 0x1
	plan9LinuxMetadata = 0x4
	plan9CaseSensitive = 0x8
)

// buildVMConfig returns the HCS compute system configuration document.
func buildVMConfig(o vmConfig) (string, error) {
	shares := []any{}
	for _, sh := range o.Shares {
		flags := plan9LinuxMetadata | plan9CaseSensitive
		if sh.ReadOnly {
			flags |= plan9ReadOnly
		}
		shares = append(shares, map[string]any{"Name": sh.Name, "AccessName": sh.Name, "Path": sh.Path, "Port": 564, "Flags": flags})
	}
	// Without it only an elevated process may connect to the guest's vsock ports (WSAEACCES).
	sddl := "D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;" + o.UserSID + ")"
	config := map[string]any{
		"SchemaVersion": map[string]any{
			"Major": 2,
			"Minor": 1,
		},
		"Owner":                             "Ressac",
		"ShouldTerminateOnLastHandleClosed": true,
		"VirtualMachine": map[string]any{
			"Chipset": map[string]any{
				"Uefi": map[string]any{
					"Console": "ComPort1",
					"BootThis": map[string]any{
						"DevicePath": "Primary disk",
						"DiskNumber": 0,
						"DeviceType": "ScsiDrive",
					},
				},
			},
			"ComputeTopology": map[string]any{
				"Memory": map[string]any{
					"Backing":  "Virtual",
					"SizeInMB": o.MemoryMiB,
				},
				"Processor": map[string]any{
					"Count": o.CPUs,
				},
			},
			"Devices": map[string]any{
				"Scsi": map[string]any{
					"Primary disk": map[string]any{
						"Attachments": map[string]any{
							"0": map[string]any{
								"Type": "VirtualDisk",
								"Path": o.DiskPath,
							},
						},
					},
					"cidata": map[string]any{
						"Attachments": map[string]any{
							"0": map[string]any{
								"Type": "Iso",
								"Path": o.ISOPath,
							},
						},
					},
				},
				"ComPorts": map[string]any{
					"0": map[string]any{
						"NamedPipe": o.SerialPipe,
					},
				},
				"Plan9": map[string]any{"Shares": shares},
				"HvSocket": map[string]any{"HvSocketConfig": map[string]any{
					"DefaultBindSecurityDescriptor":    sddl,
					"DefaultConnectSecurityDescriptor": sddl,
				}},
				"NetworkAdapters": map[string]any{
					o.EndpointID: map[string]any{
						"EndpointId": o.EndpointID,
						"MacAddress": o.MACAddress,
					},
				},
			},
		},
	}

	configBytes, err := json.Marshal(config)
	if err != nil {
		return "", err
	}

	return string(configBytes), nil
}

func ensureNetwork(name string) (*hcn.HostComputeNetwork, error) {
	network, err := hcn.GetNetworkByName(name)
	if err == nil {
		return network, nil
	}

	if !hcn.IsNotFoundError(err) {
		return nil, fmt.Errorf("failed to look up the HCN network %#q: %w", name, err)
	}

	network = &hcn.HostComputeNetwork{
		Name:          name,
		SchemaVersion: hcn.V2SchemaVersion(),
		Type:          hcn.ICS,
		Flags:         netFlagEnableDNS | netFlagEnableDHCP | hcn.EnableNonPersistent | netFlagIsolateSwitch,
		Ipams: []hcn.Ipam{{
			Type: "Static",
			Subnets: []hcn.Subnet{{
				IpAddressPrefix: networkAddressPrefix,
				Routes: []hcn.Route{{
					NextHop:           networkGateway,
					DestinationPrefix: "0.0.0.0/0",
				}},
			}},
		}},
	}

	return network.Create()
}

func ensureEndpoint(network *hcn.HostComputeNetwork, name, instDir string) (*hcn.HostComputeEndpoint, error) {
	endpoint, err := hcn.GetEndpointByName(name)
	if err == nil {
		if endpoint.HostComputeNetwork != network.Id {
			return nil, fmt.Errorf("endpoint %#q already exists on a different network", name)
		}
		return endpoint, nil
	}
	if !hcn.IsNotFoundError(err) {
		return nil, err
	}

	endpoint = &hcn.HostComputeEndpoint{
		Name:               name,
		SchemaVersion:      hcn.V2SchemaVersion(),
		HostComputeNetwork: network.Id,
		MacAddress:         hnsMACAddress(instDir),
	}

	return endpoint.Create()
}

// hnsMACAddress converts MAC address notation saved in limayaml struct to the one HNS expects.
func hnsMACAddress(instDir string) string {
	return strings.ToUpper(strings.ReplaceAll(limayaml.MACAddress(instDir), ":", "-"))
}

// createComputeSystem creates (but does not start) an HCS compute system.
func createComputeSystem(_ context.Context, id, config string) (hcsSystem, error) {
	system, err := hcsCreateComputeSystem(id, config)
	if err != nil {
		return 0, fmt.Errorf("create compute system error: %w", err)
	}

	return system, nil
}

func startComputeSystem(_ context.Context, system hcsSystem) error {
	return hcsStartComputeSystem(system)
}

func terminateComputeSystem(_ context.Context, system hcsSystem) error {
	return hcsTerminateComputeSystem(system)
}

// serveSerial accepts connections from the guest port.
// It appends everything it reads to logPath and return when ln is closed.
func serveSerial(ln net.Listener, logPath string) {
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		logrus.WithError(err).Errorf("failed to open the serial log %#q", logPath)
		return
	}
	defer f.Close()

	for {
		conn, err := ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			logrus.WithError(err).Warn("failed to accept a serial connection")
			return
		}
		logrus.Debugf("serial: the guest connected to %s", ln.Addr())
		if _, err := io.Copy(f, conn); err != nil {
			logrus.WithError(err).Debug("serial: copy finished with an error")
		}
		conn.Close()
	}
}

func execFsutil(ctx context.Context, disk string) error {
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "fsutil", "sparse", "setflag", disk, "0")
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("failed to run %v: stdout=%#q, stderr=%#q: %w", cmd.Args, stdout.String(), stderr.String(), err)
	}
	return nil
}
