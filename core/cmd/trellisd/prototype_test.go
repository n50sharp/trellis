package main

import "testing"

func TestParsePrototype(t *testing.T) {
	p, err := parsePrototype([]byte("[pane]\nenabled = false\n[prototype]\nopen = true # demo\n[egress]\nupstream_proxy = \"http://10.33.93.1:3128\"\n"))
	if err != nil || !p.Open || p.UpstreamProxy == nil || p.UpstreamProxy.Host != "10.33.93.1:3128" {
		t.Fatalf("got %+v err %v", p, err)
	}
	if p, err = parsePrototype([]byte("[fleet]\nenabled = true\n")); err != nil || p.Open || p.UpstreamProxy != nil {
		t.Fatalf("default must be closed: %+v %v", p, err)
	}
	if p, err = loadPrototype(t.TempDir() + "/missing.toml"); err != nil || p.Open {
		t.Fatalf("missing file: %+v %v", p, err)
	}
	for _, bad := range []string{"[prototype]\nopen = maybe\n", "[prototype]\nnope = 1\n", "[egress]\nupstream_proxy = \"ftp://h:1\"\n", "[egress]\nupstream_proxy = http://h:1\n"} {
		if _, err := parsePrototype([]byte(bad)); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}
