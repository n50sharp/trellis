package budget

// [fleet] table of the core config file (specs/006-m2-the-fleet/spec.md design decisions 1 and 7; T067).
// It lives beside the [budget] parser because both read the same file.

import (
	"fmt"
	"net/netip"

	"trellis.dev/core/internal/errs"
)

// FleetConfig is the [fleet] table of the core config file:
//
//	[fleet]
//	enabled = true                 # default false: no fleet code runs
//	heartbeat_s = 15               # minion heartbeat interval
//	hostname = "box1"              # tsnet host part; default the OS hostname. A local group does not read it
//	authkey_file = "/etc/trellis/authkey"  # optional tailnet auth key file (never logged)
//	control_url = ""               # optional coordination server URL
//	network = "local"              # a plain local network, no Tailscale; missing or "tailscale" = a Tailscale group
//	local_subnets = ["192.168.1.0/24"]  # local group, main machine only: where callers may come from
//
// The fleet state lives under the core state dir (realm/, tailnet/, registry.db, fleet.db, nats/).
type FleetConfig struct {
	Enabled       bool
	HeartbeatS    int
	Hostname      string
	AuthKeyFile   string
	ControlURL    string
	GetDir        string
	LeaseS        int
	CredTTLS      int
	KeyRotateDays int
	MaxObjectMB   int
	RequireCred   bool
	OwnerLogin    string
	Local         bool            // network = "local"
	LocalSubnets  [4]netip.Prefix // local_subnets, the unused ones zero (an array, so FleetConfig stays comparable)
}

func defaultFleetConfig() FleetConfig {
	return FleetConfig{HeartbeatS: 15, LeaseS: 90, CredTTLS: 3600, KeyRotateDays: 90, MaxObjectMB: 64, RequireCred: true}
}

// LoadFleetConfig reads the [fleet] keys from path. A missing file is the default (fleet off).
func LoadFleetConfig(path string) (FleetConfig, error) {
	data, err := ReadCore(path)
	if err != nil {
		return FleetConfig{}, err
	}
	return ParseFleetConfig(data)
}

// ParseFleetConfig parses the [fleet] table; other tables are ignored.
func ParseFleetConfig(data []byte) (FleetConfig, error) { return FleetTable(ParseCore(data)) }

// FleetTable reads [fleet] from an already parsed core config.
func FleetTable(doc CoreDoc) (FleetConfig, error) {
	c := defaultFleetConfig()
	err := doc.Each("fleet", "[fleet] ", func(e CoreEntry) (err error) {
		switch e.Key {
		case "enabled":
			c.Enabled, err = e.Bool()
		case "heartbeat_s":
			c.HeartbeatS, err = intRange(e, 1, 3600)
		case "hostname":
			c.Hostname, err = e.Str()
		case "authkey_file":
			c.AuthKeyFile, err = e.Str()
		case "control_url":
			c.ControlURL, err = e.Str()
		case "get_dir":
			c.GetDir, err = e.Str()
		case "lease_s":
			c.LeaseS, err = intRange(e, 1, 86400)
		case "cred_ttl_s":
			c.CredTTLS, err = intRange(e, 1, 86400)
		case "key_rotate_days":
			c.KeyRotateDays, err = intRange(e, 1, 3650)
		case "max_object_mb":
			c.MaxObjectMB, err = intRange(e, 1, 1024)
		case "require_cred":
			c.RequireCred, err = e.Bool()
		case "owner_login":
			c.OwnerLogin, err = e.Str()
		case "network":
			var v string
			if v, err = e.Str(); err == nil && v != "local" && v != "tailscale" {
				err = fmt.Errorf("network must be tailscale or local, not %q", v)
			}
			c.Local = v == "local"
		case "local_subnets":
			c.LocalSubnets, err = privateRanges(e)
		default:
			err = fmt.Errorf("unknown key %q", e.Key)
		}
		return err
	})
	if err == nil && c.LocalSubnets[0].IsValid() && !c.Local {
		err = errs.New(errs.E_BAD_REQUEST, `core config: [fleet] local_subnets needs network = "local"`)
	}
	if err != nil {
		return FleetConfig{}, err
	}
	return c, nil
}

func privateRanges(e CoreEntry) (out [4]netip.Prefix, err error) {
	list, err := e.Strings()
	if err == nil && (len(list) < 1 || len(list) > len(out)) {
		err = fmt.Errorf("local_subnets needs one to four network ranges")
	}
	if err != nil {
		return out, err
	}
	for i, s := range list {
		if out[i], err = netip.ParsePrefix(s); err != nil {
			return out, fmt.Errorf("%q is not a network range such as 192.168.1.0/24", s)
		}
		if !out[i].Masked().Addr().IsPrivate() { // lannet.New also refuses one that is only partly private
			return out, fmt.Errorf("%s is not a private network range", s)
		}
	}
	return out, nil
}

func intRange(e CoreEntry, minV, maxV int) (int, error) {
	n, err := e.Int()
	if err == nil && (n < minV || n > maxV) {
		return 0, fmt.Errorf("%d out of range %d..%d", n, minV, maxV)
	}
	return n, err
}
