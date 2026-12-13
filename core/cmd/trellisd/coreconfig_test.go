// core.toml readers (v1.2.0 N2b; docs/spec/05-design.md section 2.3): one fixture, golden values for every table.
package main

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/nousauth"
	"trellis.dev/core/internal/telemetry"
	"trellis.dev/core/internal/vault"
)

const goldenCoreTOML = `# core config
[core]
memory_limit_mb = 2048
[budget]
timezone = "Europe/Paris" # IANA
agent_daily_usd = 5
node_monthly_usd = 100.5
[budget.agents]
coder = 2.5
"review" = 0
[fleet]
enabled = true # on
heartbeat_s = 5
hostname = "box#1"
authkey_file = "/etc/trellis/authkey"
control_url = ""
get_dir = "/srv/get"
lease_s = 10
cred_ttl_s = 120
key_rotate_days = 7
max_object_mb = 32
require_cred = false
owner_login = "cheng@example.com" # setup page
[nous]
client_id = "kheira-abc" # ours
auth = 'api_key'
[prototype]
open = true # demo
[egress]
upstream_proxy = "http://10.33.93.1:3128"
[pane]
enabled = true # pinned
chromium_path = "/opt/chrome/chrome-headless-shell"
chromium_sha256 = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
replay_days = 7
replay_irreversible_days = 30
replay_max_gb = 10
`

var (
	goldenFleet = budget.FleetConfig{Enabled: true, HeartbeatS: 5, Hostname: "box#1", AuthKeyFile: "/etc/trellis/authkey",
		GetDir: "/srv/get", LeaseS: 10, CredTTLS: 120, KeyRotateDays: 7, MaxObjectMB: 32, OwnerLogin: "cheng@example.com"}
	goldenPane = paneConfig{Enabled: true, Browser: "/opt/chrome/chrome-headless-shell",
		BrowserSHA256: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		ReplayDays:    7, ReplayIrreversibleDays: 30, ReplayMaxGB: 10}
)

func writeCoreTOML(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "core.toml")
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestCoreTOMLEveryTable(t *testing.T) {
	p := writeCoreTOML(t, goldenCoreTOML)
	b, err := budget.LoadConfig(p)
	if err != nil {
		t.Fatal(err)
	}
	paris, err := time.LoadLocation("Europe/Paris")
	if err != nil {
		t.Fatal(err)
	}
	wantBudget := budget.Config{Location: paris, AgentDailyUSD: 5, NodeMonthlyUSD: 100.5,
		Agents: map[string]float64{"coder": 2.5, "review": 0, budget.BackgroundAgent: 0}}
	if !reflect.DeepEqual(b, wantBudget) {
		t.Errorf("budget %+v", b)
	}
	if f, err := budget.LoadFleetConfig(p); err != nil || f != goldenFleet {
		t.Errorf("fleet %+v %v", f, err)
	}
	if id, mode := nousauth.ClientIDFromConfig(p), nousauth.ModeFromConfig(p); id != "kheira-abc" || mode != nousauth.ModeAPIKey {
		t.Errorf("nous %q %q", id, mode)
	}
	proto, err := loadPrototype(p)
	if err != nil || !proto.Open || proto.UpstreamProxy == nil || proto.UpstreamProxy.String() != "http://10.33.93.1:3128" {
		t.Errorf("prototype %+v %v", proto, err)
	}
	if pc, err := loadPaneConfig(p); err != nil || pc != goldenPane {
		t.Errorf("pane %+v %v", pc, err)
	}
	core, err := loadCoreConfig(p, t.Logf)
	if err != nil || core.MemoryMB != 2048 || core.Fleet != goldenFleet || core.Pane != goldenPane || core.PaneErr != nil {
		t.Errorf("loaded once %+v %v", core, err)
	}
	if !core.Prototype.Open || core.Prototype.UpstreamProxy == nil || core.Prototype.UpstreamProxy.String() != "http://10.33.93.1:3128" {
		t.Errorf("loaded once prototype %+v", core.Prototype)
	}
	if !reflect.DeepEqual(core.Budget, wantBudget) {
		t.Errorf("loaded once budget %+v", core.Budget)
	}
	if core, err = loadCoreConfig(filepath.Join(t.TempDir(), "missing.toml"), t.Logf); err != nil || core.Pane != (paneConfig{}) ||
		core.Fleet.Enabled || core.Fleet.HeartbeatS != 15 {
		t.Errorf("missing file %+v %v", core, err)
	}
}

// The old [pane] and [egress] line scanners kept a # comment that followed a quoted value and then refused the line.
func TestCoreTOMLCommentAfterQuotedValue(t *testing.T) {
	p := writeCoreTOML(t, "[egress]\nupstream_proxy = \"http://h:3128\" # lab\n[pane]\nchromium_path = \"/opt/c\" # pinned\n")
	if proto, err := loadPrototype(p); err != nil || proto.UpstreamProxy == nil || proto.UpstreamProxy.Host != "h:3128" {
		t.Errorf("prototype %+v %v", proto, err)
	}
	if pc, err := loadPaneConfig(p); err != nil || pc.Browser != "/opt/c" {
		t.Errorf("pane %+v %v", pc, err)
	}
}

// A bad line outside a reader's own table is skipped by that reader.
func TestCoreTOMLBadLineElsewhereIsSkipped(t *testing.T) {
	p := writeCoreTOML(t, "not toml at all\n[other]\nk = bare\n[budget]\nagent_daily_usd = 5\n[fleet]\nheartbeat_s = 5\n"+
		"[prototype]\nopen = true\n[pane]\nreplay_days = 7\n[core]\njunk in core\nmemory_limit_mb = 2048\n"+
		"[nous]\njunk in nous\nclient_id = \"kheira-abc\"\nauth = \"api_key\"\n")
	if b, err := budget.LoadConfig(p); err != nil || b.AgentDailyUSD != 5 {
		t.Errorf("budget %+v %v", b, err)
	}
	if f, err := budget.LoadFleetConfig(p); err != nil || f.HeartbeatS != 5 {
		t.Errorf("fleet %+v %v", f, err)
	}
	if proto, err := loadPrototype(p); err != nil || !proto.Open {
		t.Errorf("prototype %+v %v", proto, err)
	}
	if pc, err := loadPaneConfig(p); err != nil || pc.ReplayDays != 7 {
		t.Errorf("pane %+v %v", pc, err)
	}
	if c, err := loadCoreConfig(p, t.Logf); err != nil || c.MemoryMB != 2048 {
		t.Errorf("core %d %v", c.MemoryMB, err)
	}
	if id, mode := nousauth.ClientIDFromConfig(p), nousauth.ModeFromConfig(p); id != "kheira-abc" || mode != nousauth.ModeAPIKey {
		t.Errorf("nous %q %q", id, mode)
	}

	// Inside an owned table the line is still refused by its owner, and only by its owner.
	budgetErr := func(p string) error { _, err := budget.LoadConfig(p); return err }
	fleetErr := func(p string) error { _, err := budget.LoadFleetConfig(p); return err }
	protoErr := func(p string) error { _, err := loadPrototype(p); return err }
	paneErr := func(p string) error { _, err := loadPaneConfig(p); return err }
	all := map[string]func(string) error{"budget": budgetErr, "fleet": fleetErr, "prototype": protoErr, "pane": paneErr}
	for _, tc := range []struct{ body, owner, want string }{
		{"[budget]\ngarbage\n", "budget", "core config line 2: expected key = value"},
		{"[fleet]\ngarbage\n", "fleet", "core config line 2: [fleet] expected key = value"},
		{"[egress]\nupstream_proxy = http://h:1\n", "prototype", "core config line 2: [egress]"},
	} {
		p := writeCoreTOML(t, tc.body)
		for name, load := range all {
			err := load(p)
			if name == tc.owner && (err == nil || !strings.Contains(err.Error(), tc.want)) {
				t.Errorf("%q: %s err = %v, want %q", tc.body, name, err, tc.want)
			}
			if name != tc.owner && err != nil {
				t.Errorf("%q: %s err = %v, want none", tc.body, name, err)
			}
		}
	}
}

// Booleans keep every spelling strconv.ParseBool takes; a quoted one is still a string.
func TestCoreTOMLOldBoolSpellings(t *testing.T) {
	body := func(v string) string {
		return "[fleet]\nenabled = " + v + "\nrequire_cred = " + v + "\n[prototype]\nopen = " + v + "\n[pane]\nenabled = " + v +
			"\nchromium_path = \"/opt/c\"\nchromium_sha256 = \"" + goldenPane.BrowserSHA256 + "\"\n"
	}
	for want, spellings := range map[bool][]string{
		true:  {"1", "t", "T", "TRUE", "true", "True"},
		false: {"0", "f", "F", "FALSE", "false", "False"},
	} {
		for _, v := range spellings {
			p := writeCoreTOML(t, body(v))
			if f, err := budget.LoadFleetConfig(p); err != nil || f.Enabled != want || f.RequireCred != want {
				t.Errorf("%s: fleet %+v %v", v, f, err)
			}
			if proto, err := loadPrototype(p); err != nil || proto.Open != want {
				t.Errorf("%s: prototype %+v %v", v, proto, err)
			}
			if pc, err := loadPaneConfig(p); err != nil || pc.Enabled != want {
				t.Errorf("%s: pane %+v %v", v, pc, err)
			}
		}
	}
	p := writeCoreTOML(t, body(`"true"`))
	_, fleetErr := budget.LoadFleetConfig(p)
	_, protoErr := loadPrototype(p)
	_, paneErr := loadPaneConfig(p)
	for name, err := range map[string]error{"fleet": fleetErr, "prototype": protoErr, "pane": paneErr} {
		if err == nil {
			t.Errorf("%s: quoted \"true\" accepted", name)
		}
	}
}

// serve_egress_test.go (not editable here) still calls serveEgress by path: the loadPrototype + wireEgress pair.
func serveEgress(srv *api.Server, path, coreConfig string, rec *telemetry.Recorder, v *vault.Vault) (*egress.Handler, error) {
	proto, err := loadPrototype(coreConfig)
	if err != nil {
		return nil, err
	}
	return wireEgress(srv, path, proto, rec, v)
}

// A table's bad line fails the load for budget and fleet; for pane it is only reported in PaneErr.
func TestCoreTOMLLoadErrorsByTable(t *testing.T) {
	load := func(body string) (coreConfig, error) { return loadCoreConfig(writeCoreTOML(t, body), t.Logf) }
	if c, err := load("[pane]\nnope = 1\n"); err != nil || c.PaneErr == nil {
		t.Errorf("pane: err %v, PaneErr %v", err, c.PaneErr)
	}
	for _, name := range []string{"budget", "fleet"} {
		want := name + ": E_BAD_REQUEST: core config line 2"
		if _, err := load("[" + name + "]\nnope = 1\n"); err == nil || !strings.HasPrefix(err.Error(), want) {
			t.Errorf("%s: err = %v, want prefix %q", name, err, want)
		}
	}
}

type lockedBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuf) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// countingFIFO makes a named pipe at path that serves body to each reader and counts the readers.
func countingFIFO(t *testing.T, path, body string) *atomic.Int32 {
	t.Helper()
	if out, err := exec.Command("mkfifo", path).CombinedOutput(); err != nil {
		t.Fatalf("mkfifo: %v %s", err, out)
	}
	reads := new(atomic.Int32)
	var stopped atomic.Bool
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			f, err := os.OpenFile(path, os.O_WRONLY, 0) // blocks until a reader opens
			if err != nil {
				return
			}
			if stopped.Load() {
				_ = f.Close()
				return
			}
			reads.Add(1)
			_, _ = f.WriteString(body)
			_ = f.Close()
			time.Sleep(200 * time.Millisecond) // the reader sees EOF before the next open
		}
	}()
	t.Cleanup(func() {
		stopped.Store(true)
		f, err := os.OpenFile(path, os.O_RDWR, 0) // never blocks on a pipe; unblocks the writer's open
		if err != nil {
			t.Error(err)
			return
		}
		defer f.Close()
		<-done
	})
	return reads
}

// The gate: one serve start reads core.toml exactly once, and a bad line in a table nobody reads is only logged.
func TestCoreTOMLReadOncePerServeStart(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("named pipe made with mkfifo")
	}
	dir, err := os.MkdirTemp("", "ct") // short: unix socket path limit
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	at := func(name string) string { return filepath.Join(dir, name) }
	reads := countingFIFO(t, at("core.toml"), "[other]\nk = bare\n[core]\nmemory_limit_mb = 2048\n")
	prevLimit := debug.SetMemoryLimit(-1) // serve sets it for the whole test process
	t.Cleanup(func() { debug.SetMemoryLimit(prevLimit) })

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stderr := new(lockedBuf)
	pr, pw := io.Pipe()
	ready := make(chan struct{})
	go func() {
		for sc := bufio.NewScanner(pr); sc.Scan(); {
			if sc.Text() == "READY" {
				close(ready)
			}
		}
	}()
	var code int
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer pw.Close()
		code = runServe(ctx, []string{"--ledger", at("state/ledger.db"), "--state-dir", at("state"), "--socket", at("s.sock"),
			"--core-config", at("core.toml"), "--egress", at("egress.toml"), "--admin-socket", at("a.sock"),
			"--isolation", "off", "--sandbox-config", at("sandbox.toml"), "--homes-dir", at("homes"),
			"--workspaces-dir", at("ws"), "--release-root", at("release")}, pw, stderr)
	}()
	select {
	case <-ready:
	case <-done:
		t.Fatalf("serve exited %d before READY after %d reads of core.toml: %s", code, reads.Load(), stderr.String())
	case <-time.After(60 * time.Second):
		t.Fatalf("no READY after %d reads of core.toml: %s", reads.Load(), stderr.String())
	}
	cancel()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("serve did not exit")
	}
	if n := reads.Load(); n != 1 {
		t.Errorf("core.toml read %d times in one serve start, want 1", n)
	}
	if !strings.Contains(stderr.String(), "core config line 2: not valid TOML") {
		t.Errorf("bad line not logged: %s", stderr.String())
	}
}
