package hcs

import (
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"strings"

	"github.com/Microsoft/hcsshim/hcn"
	"golang.org/x/sys/windows"
)

// names gives the compute system, HCN network and endpoint of an instance for one Windows user. HCS names are
// PC-wide and any member of Hyper-V Administrators can open any of them: carrying the user's SID (its last part to
// read, a hash of the whole to be unique) keeps two accounts from stopping, deleting or joining each other's machine.
// The hash takes the instance's folder too: two LIMA_HOMEs of one user (Ressac's machine and a test's) both name their
// instance `ressac`, and one's start would delete the other's network.
func names(instance, instDir, sid string) (system, network, endpoint string) {
	sum := sha256.Sum256([]byte(sid + "\x00" + strings.ToLower(filepath.Clean(instDir))))
	system = "ressac-" + sid[strings.LastIndex(sid, "-")+1:] + "-" + hex.EncodeToString(sum[:4]) + "-" + instance
	return system, system + "-net", system + "-ep"
}

// userSID is the SID of the user this driver runs as.
func userSID() (string, error) {
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", err
	}
	return u.User.Sid.String(), nil
}

type deletable interface{ Delete() error }

// Lookups by name only: removeLeft never sees, so never deletes, another user's network or endpoint.
var (
	findNetwork = func(name string) (deletable, error) {
		n, err := hcn.GetNetworkByName(name)
		if err != nil {
			return nil, err
		}
		return n, nil
	}
	findEndpoint = func(name string) (deletable, error) {
		e, err := hcn.GetEndpointByName(name)
		if err != nil {
			return nil, err
		}
		return e, nil
	}
)

// removeLeft deletes this user's endpoint then network when they exist: a killed driver leaves them, and the next
// start fails on them ("already exists", "endpoint already attached to the switch"). A failed lookup counts as absent,
// as Lima's Delete does.
func removeLeft(network, endpoint string) error {
	if e, err := findEndpoint(endpoint); err == nil {
		if err := e.Delete(); err != nil {
			return err
		}
	}
	if n, err := findNetwork(network); err == nil {
		return n.Delete()
	}
	return nil
}
