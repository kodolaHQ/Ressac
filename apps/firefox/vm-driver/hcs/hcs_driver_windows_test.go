package hcs

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"gotest.tools/v3/assert"

	"github.com/lima-vm/lima/v2/pkg/limatype"
)

func TestNamesCarryUserSid(t *testing.T) {
	s, n, e := names("ressac", `C:\Users\u\.ressac-vm\ressac`, "S-1-5-21-1-2-3-1001")
	for _, name := range []string{s, n, e} {
		assert.Assert(t, strings.Contains(name, "1001") && strings.Contains(name, "ressac"), name)
		assert.Assert(t, len(name) <= 64, name)
	}
	assert.Assert(t, s != n && n != e && s != e)
	s2, n2, e2 := names("ressac", `C:\Users\u\.ressac-vm\ressac`, "S-1-5-21-9-8-7-1001")
	assert.Assert(t, s != s2 && n != n2 && e != e2)
}

// Two LIMA_HOMEs of one user: each machine keeps its own network (a start removes only its own leftovers).
func TestNamesCarryInstanceFolder(t *testing.T) {
	sid := "S-1-5-21-1-2-3-1001"
	s, n, e := names("ressac", `C:\Users\u\.ressac-vm\ressac`, sid)
	s2, n2, e2 := names("ressac", `C:\Users\u\.ressac-vm-quality\ressac`, sid)
	assert.Assert(t, s != s2 && n != n2 && e != e2)
	// The same folder however it is spelled.
	s3, _, _ := names("ressac", `c:\users\u\.ressac-vm\ressac\`, sid)
	assert.Equal(t, s, s3)
}

func TestConfigShares(t *testing.T) {
	got, err := buildVMConfig(vmConfig{
		DiskPath: `C:\d\disk.vhdx`, ISOPath: `C:\d\cidata.iso`, EndpointID: "e", MACAddress: "m", SerialPipe: `\\.\pipe\p`,
		CPUs: 2, MemoryMiB: 2048, UserSID: "S-1-5-21-1-2-3-1001",
		Shares: []share{{Name: "data", Path: `C:\Users\u\Ressac`}, {Name: "engine", Path: `C:\Program Files\Ressac\e`, ReadOnly: true}},
	})
	assert.NilError(t, err)
	var doc struct {
		VirtualMachine struct {
			Devices struct {
				Plan9 struct {
					Shares []struct {
						Name, AccessName, Path string
						Port                   int
						Flags                  int
					}
				}
				HvSocket struct {
					HvSocketConfig struct{ DefaultBindSecurityDescriptor, DefaultConnectSecurityDescriptor string }
				}
			}
		}
	}
	assert.NilError(t, json.Unmarshal([]byte(got), &doc))
	shares := doc.VirtualMachine.Devices.Plan9.Shares
	assert.Equal(t, len(shares), 2)
	assert.Equal(t, shares[0].Name, "data")
	assert.Equal(t, shares[0].AccessName, "data")
	assert.Equal(t, shares[0].Path, `C:\Users\u\Ressac`)
	assert.Equal(t, shares[0].Port, 564)
	assert.Equal(t, shares[0].Flags&1, 0)
	assert.Equal(t, shares[1].Name, "engine")
	assert.Equal(t, shares[1].Flags&1, 1)
	hv := doc.VirtualMachine.Devices.HvSocket.HvSocketConfig
	assert.Assert(t, strings.Contains(hv.DefaultConnectSecurityDescriptor, "S-1-5-21-1-2-3-1001"), hv.DefaultConnectSecurityDescriptor)
	assert.Equal(t, hv.DefaultBindSecurityDescriptor, hv.DefaultConnectSecurityDescriptor)
}

func TestValidateRefusesOtherMountTypes(t *testing.T) {
	arch := limatype.NewArch(runtime.GOARCH)
	for mt, ok := range map[string]bool{limatype.VIRTIOFS: false, limatype.REVSSHFS: false, limatype.NINEP: true} {
		err := validateConfig(t.Context(), &limatype.LimaYAML{Arch: &arch, MountType: &mt})
		assert.Equal(t, err == nil, ok, "%s: %v", mt, err)
	}
}

type fakeObject struct {
	name    string
	deleted *[]string
}

func (f fakeObject) Delete() error { *f.deleted = append(*f.deleted, f.name); return nil }

func TestStartRemovesLeftNetwork(t *testing.T) {
	var deleted []string
	_, ownNet, ownEp := names("ressac", `C:\Users\u\.ressac-vm\ressac`, "S-1-5-21-1-2-3-1001")
	_, otherNet, otherEp := names("ressac", `C:\Users\v\.ressac-vm\ressac`, "S-1-5-21-9-8-7-1002")
	held := map[string]bool{ownNet: true, ownEp: true, otherNet: true, otherEp: true}
	find := func(name string) (deletable, error) {
		if held[name] {
			return fakeObject{name, &deleted}, nil
		}
		return nil, errors.New("not found")
	}
	defer func(n, e func(string) (deletable, error)) { findNetwork, findEndpoint = n, e }(findNetwork, findEndpoint)
	findNetwork, findEndpoint = find, find
	assert.NilError(t, removeLeft(ownNet, ownEp))
	assert.DeepEqual(t, deleted, []string{ownEp, ownNet})
}

func TestBootScriptMountsShares(t *testing.T) {
	helper := filepath.Join(t.TempDir(), "ressac-guest")
	assert.NilError(t, os.WriteFile(helper, []byte("BIN"), 0o644))
	defer func(p string) { guestHelper = p }(guestHelper)
	guestHelper = helper
	rw, ro := true, false
	a, b := "/ressac/data", "/ressac/en'gine"
	l := &LimaHcsDriver{Instance: &limatype.Instance{Config: &limatype.LimaYAML{Mounts: []limatype.Mount{
		{Location: `C:\a`, MountPoint: &a, Writable: &rw}, {Location: `C:\b`, MountPoint: &b, Writable: &ro},
	}}}}
	scripts, err := l.BootScripts(t.Context())
	assert.NilError(t, err)
	s := string(scripts["05-ressac-guest.sh"])
	assert.Assert(t, strings.Contains(s, "\n"+base64.StdEncoding.EncodeToString([]byte("BIN"))+"\n"), s)
	assert.Assert(t, strings.Contains(s, "/run/ressac-guest mount m0 '/ressac/data'\n"), s)
	assert.Assert(t, strings.Contains(s, `/run/ressac-guest mount m1 '/ressac/en'\''gine' ro`), s)
	// The network comes after the mounts: the host's loopback at 192.168.5.2, the LAN refused, the forwarder started.
	net := strings.Index(s, guestNetwork)
	assert.Assert(t, net > strings.Index(s, "mount m1"), s)
	assert.Assert(t, strings.Contains(guestNetwork, "-j DNAT --to-destination 192.168.5.2:5281"))
	assert.Assert(t, strings.Contains(guestNetwork, "for n in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10; do iptables -t mangle -A RESSAC-LAN -d $n -j DROP"))
	assert.Assert(t, strings.HasSuffix(s, "start-stop-daemon -S -b -x /run/ressac-guest -- hostfwd\n"), s)
}
