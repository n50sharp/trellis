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
	Enabled     bool
	HeartbeatS  int
	Hostname    string
	AuthKeyFile string
	ControlURL  string
}

// LoadFleetConfig reads the [fleet] keys from path. A missing file is the default (fleet off).
func LoadFleetConfig(path string) (FleetConfig, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return FleetConfig{HeartbeatS: 15}, nil
	}
	if err != nil {
		return FleetConfig{}, fmt.Errorf("read core config %q: %w", path, err)
	}
	return ParseFleetConfig(data)
}

// ParseFleetConfig parses the [fleet] table; other tables are ignored.
func ParseFleetConfig(data []byte) (FleetConfig, error) {
	c := FleetConfig{HeartbeatS: 15}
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
		switch {
		case !ok:
			err = fmt.Errorf("expected key = value")
		case key == "enabled":
			c.Enabled, err = strconv.ParseBool(val)
		case key == "heartbeat_s":
			c.HeartbeatS, err = strconv.Atoi(val)
			if err == nil && (c.HeartbeatS < 1 || c.HeartbeatS > 3600) {
				err = fmt.Errorf("heartbeat_s %d out of range 1..3600", c.HeartbeatS)
			}
		case key == "hostname":
			c.Hostname, err = unquote(val)
		case key == "authkey_file":
			c.AuthKeyFile, err = unquote(val)
		case key == "control_url":
			c.ControlURL, err = unquote(val)
		default:
			err = fmt.Errorf("unknown key %q", key)
		}
		if err != nil {
			return FleetConfig{}, errs.New(errs.EBadRequest, fmt.Sprintf("core config line %d: [fleet] %v", i+1, err))
		}
	}
	return c, nil
}
