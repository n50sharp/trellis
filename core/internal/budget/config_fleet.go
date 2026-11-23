package budget

// [fleet] table of the core config file (specs/006-m2-the-fleet/spec.md design decisions 1 and 7; T067).
// It lives beside the [budget] parser because both read the same file with the same TOML subset.

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	"trellis.dev/core/internal/errs"
)

// FleetConfig is the [fleet] table of the core config file:
//
//	[fleet]
//	enabled = true                 # default false: no fleet code runs (sprint-4/5 behaviour)
//	heartbeat_s = 15               # minion heartbeat interval
//	hostname = "box1"              # tsnet host part; default the OS hostname
//	authkey_file = "/etc/trellis/authkey"  # optional tailnet auth key file (never logged)
//	control_url = ""               # optional coordination server URL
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
}

func defaultFleetConfig() FleetConfig {
	return FleetConfig{HeartbeatS: 15, LeaseS: 90, CredTTLS: 3600, KeyRotateDays: 90, MaxObjectMB: 64, RequireCred: true}
}

// LoadFleetConfig reads the [fleet] keys from path. A missing file is the default (fleet off).
func LoadFleetConfig(path string) (FleetConfig, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return defaultFleetConfig(), nil
	}
	if err != nil {
		return FleetConfig{}, fmt.Errorf("read core config %q: %w", path, err)
	}
	return ParseFleetConfig(data)
}

// ParseFleetConfig parses the [fleet] table; other tables are ignored.
func ParseFleetConfig(data []byte) (FleetConfig, error) {
	c := defaultFleetConfig()
	section := ""
	for i, raw := range strings.Split(string(data), "\n") {
		line := strings.TrimSpace(stripComment(raw))
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section = strings.TrimSpace(line[1 : len(line)-1])
			continue
		}
		if section != "fleet" {
			continue
		}
		key, val, ok := strings.Cut(line, "=")
		key, val = strings.TrimSpace(key), strings.TrimSpace(val)
		var err error
		switch key {
		case "enabled":
			c.Enabled, err = strconv.ParseBool(val)
		case "heartbeat_s":
			c.HeartbeatS, err = parseIntRange(val, 1, 3600)
		case "hostname":
			c.Hostname, err = unquote(val)
		case "authkey_file":
			c.AuthKeyFile, err = unquote(val)
		case "control_url":
			c.ControlURL, err = unquote(val)
		case "get_dir":
			c.GetDir, err = unquote(val)
		case "lease_s":
			c.LeaseS, err = parseIntRange(val, 1, 86400)
		case "cred_ttl_s":
			c.CredTTLS, err = parseIntRange(val, 1, 86400)
		case "key_rotate_days":
			c.KeyRotateDays, err = parseIntRange(val, 1, 3650)
		case "max_object_mb":
			c.MaxObjectMB, err = parseIntRange(val, 1, 1024)
		case "require_cred":
			c.RequireCred, err = strconv.ParseBool(val)
		case "owner_login":
			c.OwnerLogin, err = unquote(val)
		default:
			if !ok {
				err = fmt.Errorf("expected key = value")
			} else {
				err = fmt.Errorf("unknown key %q", key)
			}
		}
		if err != nil {
			return FleetConfig{}, errs.New(errs.EBadRequest, fmt.Sprintf("core config line %d: [fleet] %v", i+1, err))
		}
	}
	return c, nil
}

func parseIntRange(val string, minV, maxV int) (int, error) {
	n, err := strconv.Atoi(val)
	if err == nil && (n < minV || n > maxV) {
		return 0, fmt.Errorf("%d out of range %d..%d", n, minV, maxV)
	}
	return n, err
}
