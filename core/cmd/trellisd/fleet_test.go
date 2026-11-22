package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
	"trellis.dev/core/internal/version"
)

func fleetLedger(t *testing.T, dir string) *ledger.Writer {
	t.Helper()
	if _, err := vault.Open(dir); err != nil {
		t.Fatal(err)
	}
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-local")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return w
}

func TestServeFleetDisabledRunsNothing(t *testing.T) {
	dir := t.TempDir()
	w := fleetLedger(t, dir)
	srv := &api.Server{}
	cfg := filepath.Join(dir, "core.toml")
	if err := os.WriteFile(cfg, []byte("[fleet]\nenabled = false\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	called := false
	newFleetNode = func(tailnet.Config) (tailnet.Node, error) { called = true; return nil, nil }
	defer func() { newFleetNode = nil }()
	for _, c := range []string{cfg, filepath.Join(dir, "missing.toml")} {
		rt, err := serveFleet(context.Background(), srv, w, c, dir, "n-local", "minion", false)
		if err != nil || rt != nil || srv.Fleet != nil || called {
			t.Fatalf("fleet ran: %v %v %v", rt, err, called)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, realm.Dir, realm.RoleFile)); !os.IsNotExist(err) {
		t.Fatal("role written with the fleet off")
	}
}

func TestServeFleetOverlordOnFakeNet(t *testing.T) {
	dir := t.TempDir()
	w := fleetLedger(t, dir)
	cfg := filepath.Join(dir, "core.toml")
	if err := os.WriteFile(cfg, []byte("[fleet]\nenabled = true\nhostname = \"o\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	fn := tailnet.NewFakeNet()
	newFleetNode = func(c tailnet.Config) (tailnet.Node, error) {
		if c.Hostname != "trellis-overlord-o" {
			t.Errorf("hostname %q", c.Hostname)
		}
		return fn.AddNode(tailnet.Peer{Host: c.Hostname, Tags: []string{tailnet.TagOverlord}, Online: true}), nil
	}
	defer func() { newFleetNode = nil }()
	srv := &api.Server{}
	rt, err := serveFleet(context.Background(), srv, w, cfg, dir, "n-local", "overlord", false)
	if err != nil || rt == nil {
		t.Fatal(err)
	}
	defer rt.Close()
	st, err := rt.Status(context.Background())
	if err != nil || st.State != string(realm.StateActive) || srv.Role != "overlord" {
		t.Fatalf("%+v %v", st, err)
	}
	if role, _ := realm.LoadRole(dir); role != realm.RoleOverlord {
		t.Fatalf("role %q", role)
	}
}

func runCmd(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	code := run(args, &out, &errb)
	return code, out.String(), errb.String()
}

func TestFleetCommands(t *testing.T) {
	prev := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	defer func() { currentIsAdmin = prev }()
	dir := t.TempDir()
	if _, err := vault.Open(dir); err != nil {
		t.Fatal(err)
	}
	none := filepath.Join(dir, "no-admin.sock")
	common := []string{"--state-dir", dir, "--admin-socket", none}

	if code, _, e := runCmd(t, append([]string{"role", "set", "overlord"}, common...)...); code != 0 {
		t.Fatalf("role set: %s", e)
	}
	if code, _, e := runCmd(t, append([]string{"role", "set", "minion", "--reason", "test"}, common...)...); code != 0 {
		t.Fatalf("role change: %s", e)
	}
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-local")
	if err != nil {
		t.Fatal(err)
	}
	evs, _ := w.Read(1, 100)
	_ = w.Close()
	n := 0
	for _, e := range evs {
		if e.Kind == events.KindRoleChange {
			n++
		}
	}
	if n != 2 {
		t.Fatalf("role_change events %d", n)
	}

	code, pub, e := runCmd(t, append([]string{"node", "pubkey"}, common...)...)
	if code != 0 || len(strings.TrimSpace(pub)) != 64 {
		t.Fatalf("pubkey %q %s", pub, e)
	}
	code, out, e := runCmd(t, append([]string{"node", "add", "nodekey:m1", strings.TrimSpace(pub), "--host", "m1", "--os", "linux"}, common...)...)
	var node registry.Node
	if code != 0 || json.Unmarshal([]byte(out), &node) != nil || node.NodeID == "" {
		t.Fatalf("node add %q %s", out, e)
	}
	if code, _, _ := runCmd(t, append([]string{"node", "add", "nodekey:m1", strings.TrimSpace(pub)}, common...)...); code == 0 {
		t.Fatal("duplicate node add accepted")
	}
	if code, out, _ := runCmd(t, append([]string{"node", "list"}, common...)...); code != 0 || !strings.Contains(out, node.NodeID) {
		t.Fatalf("node list %q", out)
	}
	if code, _, e := runCmd(t, append([]string{"node", "revoke", node.NodeID}, common...)...); code != 0 {
		t.Fatalf("revoke %s", e)
	}

	// A pin exported by an overlord identity installs on a minion; realm status reads it offline.
	odir := t.TempDir()
	id, err := realm.CreateOnce(context.Background(), odir, "n-o", fleetLedger(t, odir))
	if err != nil {
		t.Fatal(err)
	}
	pin := filepath.Join(t.TempDir(), "pin.json")
	if err := realm.Export(pin, id, "nodekey:o", "100.64.0.1", "trellis-overlord-o"); err != nil {
		t.Fatal(err)
	}
	if code, _, e := runCmd(t, append([]string{"realm", "pin", pin}, common...)...); code != 0 {
		t.Fatalf("realm pin: %s", e)
	}
	code, out, e = runCmd(t, append([]string{"realm", "status"}, common...)...)
	if code != 0 || !strings.Contains(out, id.RealmID()) || !strings.Contains(out, `"stopped"`) {
		t.Fatalf("realm status %q %s", out, e)
	}
	// export-pin needs the running overlord (its tailnet node key).
	if code, _, _ := runCmd(t, "realm", "export-pin", filepath.Join(t.TempDir(), "p.json"), "--state-dir", odir, "--admin-socket", none); code == 0 {
		t.Fatal("export-pin without a running core")
	}
	// Offline promote bumps the epoch.
	code, out, e = runCmd(t, "realm", "promote", "--state-dir", odir, "--admin-socket", none)
	if code != 0 || !strings.Contains(out, `"epoch":2`) {
		t.Fatalf("promote %q %s", out, e)
	}
	currentIsAdmin = func() bool { return false }
	if code, _, _ := runCmd(t, "node", "list", "--state-dir", dir); code != 1 {
		t.Fatal("non-admin ran node list")
	}
}

// T069: the minion heartbeat reports the core version and the active aux slot's version and
// probation from the release state; aux_version is empty when no slot is active.
func TestHeartbeatInfo(t *testing.T) {
	root := t.TempDir()
	info := heartbeatInfo(root)
	if in := info(); in.CoreVersion != version.Version || in.AuxVersion != "" || in.Probation {
		t.Fatalf("no release: %+v", in)
	}
	until := time.Now().Add(time.Hour)
	st := release.State{Current: "b", ProbationUntil: &until}
	st.Slots.A.Version, st.Slots.B.Version = "1.0.0", "1.1.0"
	b, _ := json.Marshal(st)
	if err := os.MkdirAll(filepath.Join(root, "aux"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "aux", "state.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	if in := info(); in.AuxVersion != "1.1.0" || !in.Probation {
		t.Fatalf("slot b in probation: %+v", in)
	}
}
