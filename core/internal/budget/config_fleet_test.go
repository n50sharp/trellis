package budget

import (
	"path/filepath"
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
