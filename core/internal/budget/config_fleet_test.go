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
	if !c.Enabled || c.HeartbeatS != 5 || c.Hostname != "box1" || c.AuthKeyFile != "/k" {
		t.Fatalf("got %+v", c)
	}
	for _, bad := range []string{"[fleet]\nenabled = maybe\n", "[fleet]\nheartbeat_s = 0\n", "[fleet]\nnope = 1\n", "[fleet]\nhostname = box\n"} {
		if _, err := ParseFleetConfig([]byte(bad)); err == nil {
			t.Fatalf("%q: want error", bad)
		}
	}
}
