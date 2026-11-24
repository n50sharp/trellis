package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/live"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/proc"
	"trellis.dev/core/internal/supervisor"
	"trellis.dev/core/internal/tailnet"
)

func TestPaneConfigTable(t *testing.T) {
	validHash := strings.Repeat("a", 64)

	t.Run("missing file defaults off", func(t *testing.T) {
		pc, err := loadPaneConfig(filepath.Join(t.TempDir(), "missing.toml"))
		if err != nil || pc.Enabled {
			t.Fatalf("got %+v, err=%v", pc, err)
		}
	})

	cases := []struct {
		name    string
		toml    string
		wantErr bool
		enabled bool
	}{
		{
			name:    "absent section defaults off",
			toml:    "[fleet]\nenabled = true\n",
			enabled: false,
		},
		{
			name:    "disabled explicit",
			toml:    "[pane]\nenabled = false\n",
			enabled: false,
		},
		{
			name:    "enabled missing chromium_path refuses",
			toml:    "[pane]\nenabled = true\nchromium_sha256 = \"" + validHash + "\"\n",
			wantErr: true,
		},
		{
			name:    "enabled missing chromium_sha256 refuses",
			toml:    "[pane]\nenabled = true\nchromium_path = \"/opt/chrome/chrome-headless-shell\"\n",
			wantErr: true,
		},
		{
			name:    "enabled invalid sha256 refuses",
			toml:    "[pane]\nenabled = true\nchromium_path = \"/opt/chrome/chrome-headless-shell\"\nchromium_sha256 = \"deadbeef\"\n",
			wantErr: true,
		},
		{
			name:    "unknown key refuses",
			toml:    "[pane]\nnope = 1\n",
			wantErr: true,
		},
		{
			name:    "enabled valid with retention",
			toml:    "[pane]\nenabled = true # pinned\nchromium_path = \"/opt/chrome/chrome-headless-shell\"\nchromium_sha256 = \"sha256:" + validHash + "\"\nreplay_days = 7\nreplay_irreversible_days = 30\nreplay_max_gb = 10\n",
			enabled: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			pc, err := parsePaneConfig([]byte(tc.toml))
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error for %s", tc.name)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if pc.Enabled != tc.enabled {
				t.Fatalf("Enabled=%v, want %v", pc.Enabled, tc.enabled)
			}
		})
	}
}

func TestServePaneOnAndOff(t *testing.T) {
	validHash := strings.Repeat("b", 64)

	for _, on := range []bool{false, true} {
		t.Run(map[bool]string{false: "off", true: "on"}[on], func(t *testing.T) {
			dir := t.TempDir()
			w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-ov")
			if err != nil {
				t.Fatal(err)
			}
			defer w.Close()

			cfgPath := filepath.Join(dir, "core.toml")
			cfgText := "[fleet]\nenabled = true\nhostname = \"ov\"\nowner_login = \"cheng@example.com\"\n"
			if on {
				cfgText += "[pane]\nenabled = true\nchromium_path = \"/opt/chrome/chrome-headless-shell\"\nchromium_sha256 = \"" + validHash + "\"\n"
			}
			if err := os.WriteFile(cfgPath, []byte(cfgText), 0o600); err != nil {
				t.Fatal(err)
			}

			fn := tailnet.NewFakeNet()
			newFleetNode = func(c tailnet.Config) (tailnet.Node, error) {
				return fn.AddNode(tailnet.Peer{Host: c.Hostname, Tags: []string{tailnet.TagOverlord}, Online: true}), nil
			}
			defer func() { newFleetNode = nil }()

			srv := &api.Server{Ledger: w, NodeID: "n-ov", Role: "overlord", Principal: func(api.Peer) (string, error) { return "aux", nil }}
			rt, err := serveFleet(context.Background(), srv, nil, w, cfgPath, dir, "", "n-ov", "overlord", false)
			if err != nil {
				t.Fatal(err)
			}
			defer rt.Close()

			_, rPriv, _ := ed25519.GenerateKey(rand.Reader)
			pub := rPriv.Public().(ed25519.PublicKey)
			lcfg := &live.Config{
				Role:     "overlord",
				NodeID:   "overlord",
				Realm:    "r-test",
				Epoch:    func() int64 { return 1 },
				RealmKey: rPriv,
				Pins: func() envelope.Pins {
					return envelope.Pins{Realm: "r-test", Senders: map[string]ed25519.PublicKey{"overlord": pub}}
				},
			}
			procSvc := &proc.Service{Launcher: supervisor.NewLauncher(supervisor.WithLedger(w)), Ledger: w}
			procSvc.Register(srv)

			lv, pc, err := servePane(srv, procSvc, &egress.Handler{Ledger: w}, rt, (*broker.Service)(nil), lcfg, cfgPath, filepath.Join(dir, "canvas.sock"))
			if err != nil {
				t.Fatal(err)
			}
			if pc.Enabled != on || pc.OwnerLogin != "cheng@example.com" {
				t.Fatalf("pc=%+v", pc)
			}
			// An overlord with an owner login serves the canvas, so it runs the live service even with [pane]
			// off: it drives panes on minions (e2e008 S04-S06).
			if lv == nil {
				t.Fatalf("live=nil on a canvas overlord (pane on=%v)", on)
			}
			if lv != nil {
				lv.Close()
			}
			if (procSvc.PaneTunnel != nil) != on {
				t.Fatalf("PaneTunnel set=%v, want %v", procSvc.PaneTunnel != nil, on)
			}
			if on { // the hook starts a real loopback tunnel on an ephemeral port
				port, tok, bind, stop, err := procSvc.PaneTunnel("coder", "https://shop.example")
				if err != nil || port < 1 || len(tok) != 48 {
					t.Fatalf("hook = %d %q %v", port, tok, err)
				}
				bind("p-1")
				c, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port))
				if err != nil {
					t.Fatalf("dial tunnel: %v", err)
				}
				_ = c.Close()
				stop()
			}
		})
	}
}

func TestPaneTunnelFactory(t *testing.T) {
	pol := fixedDecider{effect: policy.Forbid}
	tun, tok, err := newPaneTunnel("coder", "p-1", 0, pol, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tun.Close()
	if len(tok) != 48 || tun.Addr() == "" {
		t.Fatalf("tok len=%d addr=%q", len(tok), tun.Addr())
	}
}

func TestRunPaneList(t *testing.T) {
	prev := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	defer func() { currentIsAdmin = prev }()

	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	srv := &api.Server{Ledger: w, NodeID: "n-test", Principal: func(api.Peer) (string, error) { return "admin", nil }}
	procSvc := &proc.Service{Launcher: supervisor.NewLauncher(supervisor.WithLedger(w)), Ledger: w}
	procSvc.Register(srv)

	flagName, ep := testCtlEndpoint(t)
	adminFlag := "--admin-socket"
	if flagName == "--pipe" {
		adminFlag = "--admin-pipe"
	}
	ln, err := api.Listen(ep)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	defer func() { cancel(); _ = ln.Close(); <-done }()

	var out, errb bytes.Buffer
	code := runPaneCmd([]string{"list", adminFlag, ep, "--json"}, &out, &errb)
	if code != 0 {
		t.Fatalf("runPaneCmd json code=%d stderr=%q", code, errb.String())
	}
	var res proc.ListResult
	if err := json.Unmarshal(out.Bytes(), &res); err != nil {
		t.Fatalf("decode pane list json: %v (%q)", err, out.String())
	}
	if len(res.Launches) != 0 {
		t.Fatalf("got %d launches, want 0", len(res.Launches))
	}

	out.Reset()
	errb.Reset()
	code = runPaneCmd([]string{"list", adminFlag, ep}, &out, &errb)
	if code != 0 || !strings.Contains(out.String(), "LAUNCH_ID") {
		t.Fatalf("runPaneCmd table code=%d out=%q stderr=%q", code, out.String(), errb.String())
	}
}
