package budget

import (
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
)

func TestFleetConfigDefaultsOff(t *testing.T) {
	c, err := LoadFleetConfig(filepath.Join(t.TempDir(), "missing.toml"))
	if err != nil || c.Enabled || c.HeartbeatS != 15 {
		t.Fatalf("got %+v %v", c, err)
	}
	c, err = ParseFleetConfig([]byte("[budget]\nagent_daily_usd = 1\n"))
	if err != nil || c.Enabled {
		t.Fatalf("got %+v %v", c, err)
	}
}

// The two keys of a group on a plain local network (docs/v1.5.0/ax20-tailscale-optional.md D1).
func TestFleetConfigLocalNetwork(t *testing.T) {
	for _, good := range []string{
		"[fleet]\nenabled = true\n",
		"[fleet]\nnetwork = \"tailscale\"\n",
		"[fleet]\nnetwork = \"local\"\n", // a minion has no ranges
		"[fleet]\nnetwork = \"local\"\nlocal_subnets = [\"192.168.1.0/24\"]\n",
		"[fleet]\nlocal_subnets = [\"10.1.0.0/16\", \"172.20.0.0/16\", \"192.168.1.0/24\", \"fd00:1::/64\"]\nnetwork = \"local\"\n",
	} {
		if _, err := ParseFleetConfig([]byte(good)); err != nil {
			t.Errorf("%q: %v", good, err)
		}
	}
	for bad, want := range map[string]string{
		"[fleet]\nnetwork = \"lan\"\n":                                       "tailscale or local",
		"[fleet]\nnetwork = local\n":                                         "string",
		"[fleet]\nnetwork = \"local\"\nlocal_subnets = [\"8.8.8.0/24\"]\n":   "8.8.8.0/24 is not a private network range",
		"[fleet]\nnetwork = \"local\"\nlocal_subnets = [\"192.168.1.7\"]\n":  "192.168.1.7",
		"[fleet]\nnetwork = \"local\"\nlocal_subnets = \"192.168.1.0/24\"\n": "expected [",
		"[fleet]\nlocal_subnets = [\"192.168.1.0/24\"]\n":                    "local_subnets needs network = \"local\"",
		"[fleet]\nnetwork = \"local\"\nlocal_subnets = [\"10.1.0.0/16\", \"10.2.0.0/16\", \"10.3.0.0/16\", \"10.4.0.0/16\", \"10.5.0.0/16\"]\n": "one to four",
		"[fleet]\nlocal_subnets = []\n":                                        "one to four",
		"[fleet]\nnetwork = \"tailscale\"\nlocal_subnets = [\"10.0.0.0/8\"]\n": "local_subnets needs network = \"local\"",
	} {
		if _, err := ParseFleetConfig([]byte(bad)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: got %v, want an error with %q", bad, err, want)
		}
	}
	c, err := ParseFleetConfig([]byte("[fleet]\nnetwork = \"local\"\nlocal_subnets = [\"192.168.1.0/24\", \"fd00:1::/64\"]\n"))
	want := [4]netip.Prefix{netip.MustParsePrefix("192.168.1.0/24"), netip.MustParsePrefix("fd00:1::/64")}
	if err != nil || !c.Local || c.LocalSubnets != want {
		t.Fatalf("got %+v %v", c, err)
	}
	if c, _ = ParseFleetConfig([]byte("[fleet]\nnetwork = \"tailscale\"\n")); c != defaultFleetConfig() {
		t.Fatalf("the word tailscale is not the default: %+v", c)
	}
}

func TestFleetConfigParse(t *testing.T) {
	c, err := ParseFleetConfig([]byte("[budget]\nx = 1\n[fleet]\nenabled = true # on\nheartbeat_s = 5\nhostname = \"box1\"\nauthkey_file = \"/k\"\n"))
	if err != nil {
		t.Fatal(err)
	}
	if !c.Enabled || c.HeartbeatS != 5 || c.Hostname != "box1" || c.AuthKeyFile != "/k" || !c.RequireCred || c.LeaseS != 90 || c.CredTTLS != 3600 || c.KeyRotateDays != 90 || c.MaxObjectMB != 64 {
		t.Fatalf("got %+v", c)
	}
	c, err = ParseFleetConfig([]byte("[fleet]\nenabled = true\nget_dir = \"/srv/get\"\nlease_s = 10\ncred_ttl_s = 120\nkey_rotate_days = 7\nmax_object_mb = 32\nrequire_cred = false\nowner_login = \"cheng@example.com\"\n"))
	if err != nil {
		t.Fatal(err)
	}
	if c.GetDir != "/srv/get" || c.LeaseS != 10 || c.CredTTLS != 120 || c.KeyRotateDays != 7 || c.MaxObjectMB != 32 || c.RequireCred || c.OwnerLogin != "cheng@example.com" {
		t.Fatalf("s7/s8 keys got %+v", c)
	}
	for _, bad := range []string{"[fleet]\nenabled = maybe\n", "[fleet]\nheartbeat_s = 0\n", "[fleet]\nlease_s = 0\n", "[fleet]\ncred_ttl_s = 0\n", "[fleet]\nkey_rotate_days = 0\n", "[fleet]\nmax_object_mb = 0\n", "[fleet]\nrequire_cred = nope\n", "[fleet]\nowner_login = unquoted\n", "[fleet]\nnope = 1\n", "[fleet]\nhostname = box\n"} {
		if _, err := ParseFleetConfig([]byte(bad)); err == nil {
			t.Fatalf("%q: want error", bad)
		}
	}
}
