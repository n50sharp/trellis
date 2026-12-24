package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"flag"
	"net"
	"net/netip"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/lannet"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/netpolicy"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/supervisor"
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

func fleetCfg(t *testing.T, path string) budget.FleetConfig {
	t.Helper()
	c, err := budget.LoadFleetConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	return c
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
		rt, err := serveFleet(context.Background(), srv, nil, w, fleetCfg(t, c), dir, "", "n-local", "minion", false)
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
	rt, err := serveFleet(context.Background(), srv, nil, w, fleetCfg(t, cfg), dir, "", "n-local", "overlord", false)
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

// lanMainNode is the real node of a local main machine on free ports of 127.0.0.1, with no name lookup.
type lanMainNode struct{ *lannet.Node }

func (n lanMainNode) Listen(network, _ string) (net.Listener, error) {
	return n.Node.Listen(network, "127.0.0.1:0")
}
func (n lanMainNode) LocalName(context.Context) string { return "" }
func (n lanMainNode) Self() tailnet.Peer {
	p := n.Node.Self()
	p.Addrs = []netip.Addr{netip.MustParseAddr("127.0.0.1")}
	return p
}

// serveLocal runs serveFleet with keys added to an enabled [fleet] table.
func serveLocal(t *testing.T, role, keys string) (*fleetd.Runtime, string, error) {
	t.Helper()
	dir := t.TempDir()
	w := fleetLedger(t, dir)
	cfg := filepath.Join(dir, "core.toml")
	if err := os.WriteFile(cfg, []byte("[fleet]\nenabled = true\nhostname = \"other\"\n"+keys), 0o600); err != nil {
		t.Fatal(err)
	}
	rt, err := serveFleet(context.Background(), &api.Server{}, nil, w, fleetCfg(t, cfg), dir, "", "n-local", role, false)
	if rt != nil {
		t.Cleanup(rt.Close)
	}
	if _, serr := os.Stat(filepath.Join(dir, "tailnet")); !os.IsNotExist(serr) {
		t.Errorf("a tailnet folder in a local group (%v)", serr)
	}
	return rt, dir, err
}

func TestServeFleetLocalMainMachine(t *testing.T) {
	host, err := os.Hostname()
	if err != nil {
		t.Fatal(err)
	}
	name := lannet.MachineName(host)
	nets := []netip.Prefix{netip.MustParsePrefix("192.168.77.0/24")}
	newFleetNode = func(c tailnet.Config) (tailnet.Node, error) {
		n, err := lannet.New(lannet.Config{StateDir: c.StateDir, Main: true, Name: c.Hostname, Networks: nets})
		return lanMainNode{n}, err
	}
	defer func() { newFleetNode = nil }()
	rt, dir, err := serveLocal(t, "overlord", "network = \"local\"\nlocal_subnets = [\"192.168.77.0/24\"]\n")
	if err != nil {
		t.Fatal(err)
	}
	st := rt.RealmStatus()
	if st.Network != "local" || st.Host != name || st.PageFingerprint == "" || st.State != string(realm.StateActive) {
		t.Fatalf("status = %+v, want the computer's own name %q", st, name)
	}
	crt, err := os.ReadFile(filepath.Join(dir, "lan", "page.crt"))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := pem.Decode(crt)
	if leaf, err := x509.ParseCertificate(b.Bytes); err != nil || !slices.Contains(leaf.DNSNames, name) {
		t.Fatalf("page certificate %+v %v, want the name %q", leaf, err, name)
	}
}

// The node here is the one serveFleet builds itself: a machine opens no port, so nothing has to be moved.
func TestServeFleetLocalMachine(t *testing.T) {
	rt, dir, err := serveLocal(t, "minion", "network = \"local\"\n")
	if err != nil {
		t.Fatal(err)
	}
	st, err := rt.Status(context.Background())
	if err != nil || st.Network != "local" || !strings.HasPrefix(st.NodeKey, "lan:") {
		t.Fatalf("status = %+v %v", st, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "lan", "ca.key")); !os.IsNotExist(err) {
		t.Fatalf("a machine has no certificate authority (%v)", err)
	}
}

func TestServeFleetLocalMistakesStopTheStart(t *testing.T) {
	for _, c := range []struct{ role, keys, want string }{
		{"overlord", "network = \"local\"\n", "one to four private network ranges"},
		{"overlord", "network = \"local\"\nlocal_subnets = [\"10.0.0.0/7\"]\n", "10.0.0.0/7 is not a private network range"},
		{"minion", "network = \"local\"\nlocal_subnets = [\"192.168.77.0/24\"]\n", "only the main machine has network ranges"},
	} {
		rt, dir, err := serveLocal(t, c.role, c.keys)
		if rt != nil || err == nil || !strings.Contains(err.Error(), c.want) || !strings.Contains(err.Error(), "local_subnets") || strings.Contains(err.Error(), "\n") {
			t.Errorf("%s with %q: %v, want one line with %q", c.role, c.keys, err, c.want)
		}
		if _, err := os.Stat(filepath.Join(dir, "lan", "ca.key")); !os.IsNotExist(err) {
			t.Errorf("%s with %q: a certificate authority was made (%v)", c.role, c.keys, err)
		}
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

type testPipeConn struct {
	net.Conn
}

func (testPipeConn) Peer() api.Peer { return api.Peer{PID: 1} }

func connectAuxPing(t *testing.T, srv *api.Server) func() {
	t.Helper()
	srvSide, cliSide := net.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		srv.ServeConn(context.Background(), testPipeConn{Conn: srvSide})
	}()
	if _, err := cliSide.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"health.ping","params":{"loop_seq":1,"status":"ok"}}` + "\n")); err != nil {
		t.Fatal(err)
	}
	if _, err := bufio.NewReader(cliSide).ReadBytes('\n'); err != nil {
		t.Fatal(err)
	}
	return func() {
		_ = cliSide.Close()
		<-done
	}
}

func writeTestReleaseState(t *testing.T, releaseRoot, current, verA, verB string, probation *time.Time) {
	t.Helper()
	st := release.State{Current: current, ProbationUntil: probation}
	st.Slots.A.Version, st.Slots.B.Version = verA, verB
	b, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(releaseRoot, "aux"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(releaseRoot, "aux", "state.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

// The minion heartbeat reports the core version, aux version (empty when aux is stopped),
// restart count from the supervisor/API server, and probation from the release state.
func TestHeartbeatInfo(t *testing.T) {
	root := t.TempDir()
	srv := &api.Server{Principal: func(api.Peer) (string, error) { return "aux", nil }}
	info := heartbeatInfo(root, nil, srv)
	if in := info(); in.CoreVersion != version.Version || in.AuxVersion != "" || in.Restarts != 0 || in.Probation {
		t.Fatalf("no release: %+v", in)
	}

	until := time.Now().Add(time.Hour)
	writeTestReleaseState(t, root, "b", "1.0.0", "1.1.0", &until)

	// With release state present on disk, aux stopped still reports aux_version="".
	if in := info(); in.AuxVersion != "" || in.Restarts != 0 || !in.Probation {
		t.Fatalf("aux stopped: %+v", in)
	}

	// Aux running (first session): reports slot b version, restarts=0, probation=true.
	close1 := connectAuxPing(t, srv)
	if in := info(); in.AuxVersion != "1.1.0" || in.Restarts != 0 || !in.Probation {
		t.Fatalf("aux running #1: %+v", in)
	}

	// Aux stops/crashes: aux_version clears back to "".
	close1()
	if in := info(); in.AuxVersion != "" || in.Restarts != 0 || !in.Probation {
		t.Fatalf("aux stopped after #1: %+v", in)
	}

	// Aux restarts: aux_version returns and restarts increments.
	close2 := connectAuxPing(t, srv)
	if in := info(); in.AuxVersion != "1.1.0" || in.Restarts != 1 || !in.Probation {
		t.Fatalf("aux restarted #2: %+v", in)
	}
	close2()

	// When the supervisor launcher tracks KindAux launches, it drives running and restarts.
	u, err := user.Current()
	if err == nil {
		self, exeErr := os.Executable()
		if exeErr == nil {
			l := supervisor.NewLauncher()
			lInfo := heartbeatInfo(root, l, srv)
			sp := supervisor.Spec{
				Principal: "aux", Kind: supervisor.KindAux, OSUser: u.Username,
				Exe: self, Args: []string{"-test.run=^$"}, Dir: root,
			}
			if launch1, lErr := l.Launch(context.Background(), sp); lErr == nil {
				ch, _ := l.Watch(launch1.ID)
				<-ch
				if in := lInfo(); in.AuxVersion != "" || in.Restarts != 0 {
					t.Fatalf("launcher aux exited: %+v", in)
				}
				if launch2, lErr := l.Launch(context.Background(), sp); lErr == nil {
					ch2, _ := l.Watch(launch2.ID)
					<-ch2
					if in := lInfo(); in.Restarts != 1 || in.AuxVersion != "" {
						t.Fatalf("launcher aux restarted+exited: %+v", in)
					}
				}
			}
		}
	}
}

// --release-root is honoured by both setupProc and serveFleet, and fleet.status on
// the overlord observes empty aux_version while aux is stopped and restarts/version when aux runs.
func TestServeFleetReleaseRootAndHeartbeat(t *testing.T) {
	newServeFS := func() (*flag.FlagSet, *procFlags, *string) {
		fs := flag.NewFlagSet("serve", flag.ContinueOnError)
		sd := fs.String("state-dir", "", "core state directory")
		return fs, addProcFlags(fs), sd
	}
	stateDir := filepath.Join(t.TempDir(), "state")
	customReleaseRoot := t.TempDir()
	fs, pf, _ := newServeFS()
	if err := fs.Parse([]string{"--state-dir", stateDir, "--release-root", customReleaseRoot}); err != nil {
		t.Fatal(err)
	}
	if got := resolveReleaseRoot(fs, pf, stateDir); got != customReleaseRoot {
		t.Fatalf("resolveReleaseRoot(--release-root) = %q, want %q", got, customReleaseRoot)
	}
	fsDefault, pfDefault, _ := newServeFS()
	if err := fsDefault.Parse([]string{"--state-dir", stateDir}); err != nil {
		t.Fatal(err)
	}
	if got, want := resolveReleaseRoot(fsDefault, pfDefault, stateDir), filepath.Dir(stateDir); got != want {
		t.Fatalf("resolveReleaseRoot(default) = %q, want %q", got, want)
	}

	// Put a decoy release state in filepath.Dir(stateDir) and the real one in customReleaseRoot.
	writeTestReleaseState(t, filepath.Dir(stateDir), "a", "9.9.9-wrong", "", nil)
	until := time.Now().Add(time.Hour)
	writeTestReleaseState(t, customReleaseRoot, "b", "1.0.0", "2.3.4", &until)

	fn := tailnet.NewFakeNet()
	nodes := map[string]*tailnet.FakeNode{
		"trellis-overlord-o": fn.AddNode(tailnet.Peer{Host: "trellis-overlord-o", Tags: []string{tailnet.TagOverlord}, Online: true}),
		"trellis-m-m1":       fn.AddNode(tailnet.Peer{Host: "trellis-m-m1", Tags: []string{tailnet.TagMinion}, Online: true}),
	}
	newFleetNode = func(c tailnet.Config) (tailnet.Node, error) {
		return nodes[c.Hostname], nil
	}
	defer func() { newFleetNode = nil }()

	ovDir := t.TempDir()
	ovW := fleetLedger(t, ovDir)
	ovCfg := filepath.Join(ovDir, "core.toml")
	if err := os.WriteFile(ovCfg, []byte("[fleet]\nenabled = true\nhostname = \"o\"\nheartbeat_s = 1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ovSrv := &api.Server{}
	ovRT, err := serveFleet(context.Background(), ovSrv, nil, ovW, fleetCfg(t, ovCfg), ovDir, "", "n-ov", "overlord", false)
	if err != nil {
		t.Fatal(err)
	}
	defer ovRT.Close()

	// Pin and register minion.
	mnDir := filepath.Join(t.TempDir(), "core-state")
	mnW := fleetLedger(t, mnDir)
	pin := filepath.Join(t.TempDir(), "pin.json")
	ovPeer := nodes["trellis-overlord-o"].Self()
	addr, _ := ovPeer.Addr()
	ovID, err := realm.LoadIdentity(ovDir)
	if err != nil {
		t.Fatal(err)
	}
	if err := realm.Export(pin, ovID, ovPeer.NodeKey, addr.String(), ovPeer.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mnDir, pin, false); err != nil {
		t.Fatal(err)
	}
	pub, err := fleetd.NodePub(mnDir)
	if err != nil {
		t.Fatal(err)
	}
	mnNodeID := ""
	if n, err := ovRT.Registry().Add(context.Background(), nodes["trellis-m-m1"].Self().NodeKey, pub, "m1", "linux"); err != nil {
		t.Fatal(err)
	} else {
		mnNodeID = n.NodeID
	}

	mnCfg := filepath.Join(t.TempDir(), "minion.toml")
	if err := os.WriteFile(mnCfg, []byte("[fleet]\nenabled = true\nhostname = \"m1\"\nheartbeat_s = 1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	mnSrv := &api.Server{Principal: func(api.Peer) (string, error) { return "aux", nil }}
	// Start aux session 1, close it, start session 2 so restarts=1 and aux is currently running.
	close1 := connectAuxPing(t, mnSrv)
	close1()
	close2 := connectAuxPing(t, mnSrv)
	defer close2()

	mnRT, err := serveFleet(context.Background(), mnSrv, nil, mnW, fleetCfg(t, mnCfg), mnDir, customReleaseRoot, "n-m1", "minion", false)
	if err != nil {
		t.Fatal(err)
	}
	defer mnRT.Close()

	deadline := time.Now().Add(10 * time.Second)
	for {
		st, err := ovRT.Status(context.Background())
		if err == nil && len(st.Health) == 1 && st.Health[0].NodeID == mnNodeID && st.Health[0].Info.AuxVersion == "2.3.4" {
			if st.Health[0].Info.Restarts != 1 || !st.Health[0].Info.Probation {
				t.Fatalf("unexpected health info: %+v", st.Health[0])
			}
			break
		}
		if time.Now().After(deadline) {
			st, _ := ovRT.Status(context.Background())
			t.Fatalf("timed out waiting for minion health with custom release root: %+v", st.Health)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

// Tests for the CLI in a group on a plain local network (no Tailscale), ax35.

const notInLocalGroup = "not used in a group on a local network\n"

// localFleetCore answers realm.status and fleet.doctor like the running core of a local main machine.
type localFleetCore struct {
	api.Fleet
	doctorAsked *atomic.Bool
}

func (localFleetCore) RealmStatus() fleetd.RealmStatus {
	return fleetd.RealmStatus{Network: "local", Addr: "192.168.77.5", Host: "main-pc", NodeKey: "lan:ov", RealmID: "realm-1", RealmPub: "pub-1", Epoch: 1}
}

func (f localFleetCore) Doctor(context.Context) ([]netpolicy.Finding, error) {
	f.doctorAsked.Store(true)
	return []netpolicy.Finding{{Code: "fake_finding", Message: "a finding of the running core", Fix: "none"}}, nil
}

// serveLocalCore runs a fake running core on an admin endpoint.
func serveLocalCore(t *testing.T) (ep string, doctorAsked *atomic.Bool) {
	t.Helper()
	w := fleetLedger(t, t.TempDir())
	doctorAsked = new(atomic.Bool)
	srv := &api.Server{Ledger: w, Principal: func(api.Peer) (string, error) { return "admin", nil }, Fleet: localFleetCore{doctorAsked: doctorAsked}}
	_, ep = testCtlEndpoint(t)
	ln, err := api.Listen(ep)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	t.Cleanup(func() { cancel(); _ = ln.Close(); <-done })
	return ep, doctorAsked
}

const localCoreTOML = "[fleet]\nenabled = true\nnetwork = \"local\"\nlocal_subnets = [\"192.168.77.0/24\"]\n"

func writeTestFile(t *testing.T, path, body string) string {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestNodeInviteLocalGroup(t *testing.T) {
	prev := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	defer func() { currentIsAdmin = prev }()
	ep, _ := serveLocalCore(t)

	dir := t.TempDir()
	getDir := t.TempDir()
	for _, name := range []string{"install.sh", "install.ps1", "SHA256SUMS"} {
		writeTestFile(t, filepath.Join(getDir, name), "x\n")
	}
	cfg := writeTestFile(t, filepath.Join(dir, "core.toml"), localCoreTOML+"get_dir = \""+filepath.ToSlash(getDir)+"\"\n")
	args := append([]string{"node", "invite", "--os", "windows", "--state-dir", t.TempDir(), "--core-config", cfg}, testAdminArgs(ep)...)

	t.Run("without an authkey file", func(t *testing.T) {
		code, out, e := runCmd(t, args...)
		if code != 0 || strings.Count(out, "\n") != 1 || !strings.Contains(out, "http://192.168.77.5:4443/get/install.ps1") {
			t.Fatalf("code %d, stdout %q, stderr %q", code, out, e)
		}
	})
	t.Run("authkey-file is refused", func(t *testing.T) {
		ak := writeTestFile(t, filepath.Join(t.TempDir(), "pending.authkey"), "tskey-auth-test\n")
		code, out, e := runCmd(t, append(slices.Clone(args), "--authkey-file", ak)...)
		if code != 2 || out != "" || e != notInLocalGroup {
			t.Fatalf("code %d, stdout %q, stderr %q, want code 2 and stderr %q", code, out, e, notInLocalGroup)
		}
	})
}

func TestDoctorFleetLocalGroup(t *testing.T) {
	ep, asked := serveLocalCore(t)
	_, none := testCtlEndpoint(t)
	dir := t.TempDir()
	cfg := writeTestFile(t, filepath.Join(dir, "core.toml"), localCoreTOML)
	policy := writeTestFile(t, filepath.Join(dir, "policy.json"), "{}")
	missing := filepath.Join(dir, "no-policy.json")

	for _, c := range []struct{ name, policy, ep, want string }{
		{"policy file", policy, none, notInLocalGroup},
		{"policy file that does not exist", missing, none, notInLocalGroup},
		{"policy file, running core", policy, ep, notInLocalGroup},
		{"no policy file", "", none, ""},
		{"no policy file, running core", "", ep, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			asked.Store(false)
			sock, pipe := testEPArgs(c.ep)
			var errb bytes.Buffer
			rep, err := runDoctorFleet(cfg, c.policy, sock, pipe, &errb)
			if err != nil || rep == nil {
				t.Fatalf("report %+v, err %v", rep, err)
			}
			b, err := json.Marshal(rep)
			if err != nil {
				t.Fatal(err)
			}
			if errb.String() != c.want {
				t.Errorf("stderr = %q, want %q", errb.String(), c.want)
			}
			if len(rep.Findings) != 0 || strings.Contains(strings.ToLower(errb.String()+string(b)), "tailnet") {
				t.Errorf("report = %s, stderr = %q", b, errb.String())
			}
			if asked.Load() {
				t.Error("the running core was asked for findings")
			}
		})
	}

	// Guard: a Tailscale group still checks the policy file.
	t.Run("tailscale group", func(t *testing.T) {
		ts := writeTestFile(t, filepath.Join(t.TempDir(), "core.toml"), "[fleet]\nenabled = true\n")
		sock, pipe := testEPArgs(none)
		var errb bytes.Buffer
		rep, err := runDoctorFleet(ts, policy, sock, pipe, &errb)
		if err != nil || rep == nil || len(rep.Findings) == 0 || !strings.Contains(errb.String(), "tailnet policy:") {
			t.Fatalf("report %+v, err %v, stderr %q", rep, err, errb.String())
		}
	})
}

func TestNodeListTailscaleGuard(t *testing.T) {
	prev := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = prev })

	dir := t.TempDir()
	fleetLedger(t, dir)
	cfg := writeTestFile(t, filepath.Join(dir, "core.toml"), "[fleet]\nenabled = true\n")
	_, none := testCtlEndpoint(t)
	common := append([]string{"--state-dir", dir, "--core-config", cfg}, testAdminArgs(none)...)

	code, pub, e := runCmd(t, append([]string{"node", "pubkey"}, common...)...)
	if code != 0 {
		t.Fatalf("node pubkey: code=%d stderr=%q", code, e)
	}
	if code, _, e := runCmd(t, append([]string{"node", "add", "nodekey:m1", strings.TrimSpace(pub), "--host", "m1", "--os", "linux"}, common...)...); code != 0 {
		t.Fatalf("node add: code=%d stderr=%q", code, e)
	}
	code, out, e := runCmd(t, append([]string{"node", "list"}, common...)...)
	if code != 0 || e != "" {
		t.Fatalf("node list: code=%d stdout=%q stderr=%q", code, out, e)
	}
	lines := strings.Split(strings.TrimSuffix(out, "\n"), "\n")
	if len(lines) != 2 {
		t.Fatalf("node list lines = %d, stdout=%q", len(lines), out)
	}
	cols := regexp.MustCompile("  +").Split(strings.TrimSpace(lines[0]), -1)
	wantCols := []string{"NODE", "STATE", "SCOPES", "DUPLICATE_OF", "HOST", "OS", "TAILNET KEY"}
	if !strings.Contains(lines[0], "TAILNET KEY") || !slices.Equal(cols, wantCols) {
		t.Fatalf("header = %q (cols=%q), want %q", lines[0], cols, wantCols)
	}
}

func TestNodeListAndExportPinLocalGroup(t *testing.T) {
	prev := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = prev })

	t.Run("node list", func(t *testing.T) {
		dir := t.TempDir()
		fleetLedger(t, dir)
		cfg := writeTestFile(t, filepath.Join(dir, "core.toml"), localCoreTOML)
		_, none := testCtlEndpoint(t)
		common := append([]string{"--state-dir", dir, "--core-config", cfg}, testAdminArgs(none)...)

		code, pub, e := runCmd(t, append([]string{"node", "pubkey"}, common...)...)
		if code != 0 {
			t.Fatalf("node pubkey: code=%d stderr=%q", code, e)
		}
		if code, _, e := runCmd(t, append([]string{"node", "add", "lan:m1", strings.TrimSpace(pub), "--host", "m1", "--os", "windows"}, common...)...); code != 0 {
			t.Fatalf("node add: code=%d stderr=%q", code, e)
		}
		code, out, e := runCmd(t, append([]string{"node", "list"}, common...)...)
		if code != 0 || e != "" {
			t.Fatalf("node list: code=%d stdout=%q stderr=%q", code, out, e)
		}
		lines := strings.Split(strings.TrimSuffix(out, "\n"), "\n")
		if len(lines) != 2 {
			t.Fatalf("node list lines = %d, stdout=%q", len(lines), out)
		}
		if !strings.Contains(lines[0], "MACHINE KEY") || strings.Contains(lines[0], "TAILNET KEY") {
			t.Fatalf("header = %q, want MACHINE KEY and not TAILNET KEY", lines[0])
		}
		if !strings.Contains(lines[1], "lan:m1") {
			t.Fatalf("row = %q, want lan:m1", lines[1])
		}
	})

	t.Run("export-pin stopped local", func(t *testing.T) {
		odir := t.TempDir()
		if _, err := realm.CreateOnce(t.Context(), odir, "n-o", fleetLedger(t, odir)); err != nil {
			t.Fatal(err)
		}
		cfg := writeTestFile(t, filepath.Join(odir, "core.toml"), localCoreTOML)
		_, none := testCtlEndpoint(t)
		pin := filepath.Join(t.TempDir(), "pin.json")
		code, _, e := runCmd(t, append([]string{"realm", "export-pin", pin, "--state-dir", odir, "--core-config", cfg}, testAdminArgs(none)...)...)
		want := "the main machine's Kheira must be running (its key goes into the pin)"
		if code != 1 || !strings.Contains(e, want) {
			t.Fatalf("code=%d stderr=%q, want code=1 containing %q", code, e, want)
		}
	})

	t.Run("export-pin stopped tailscale guard", func(t *testing.T) {
		odir := t.TempDir()
		if _, err := realm.CreateOnce(t.Context(), odir, "n-o", fleetLedger(t, odir)); err != nil {
			t.Fatal(err)
		}
		cfg := writeTestFile(t, filepath.Join(odir, "core.toml"), "[fleet]\nenabled = true\n")
		_, none := testCtlEndpoint(t)
		pin := filepath.Join(t.TempDir(), "pin.json")
		code, _, e := runCmd(t, append([]string{"realm", "export-pin", pin, "--state-dir", odir, "--core-config", cfg}, testAdminArgs(none)...)...)
		want := "the overlord core must be running (its tailnet node key goes into the pin)"
		if code != 1 || !strings.Contains(e, want) {
			t.Fatalf("code=%d stderr=%q, want code=1 containing %q", code, e, want)
		}
	})
}

func TestRealmSetAddress(t *testing.T) {
	prev := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = prev })

	odir := t.TempDir()
	id, err := realm.CreateOnce(t.Context(), odir, "n-o", fleetLedger(t, odir))
	if err != nil {
		t.Fatal(err)
	}
	pinFile := filepath.Join(t.TempDir(), "pin.json")
	if err := realm.Export(pinFile, id, "lan:ov1", "192.168.1.20", "main-pc"); err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	fleetLedger(t, dir)
	psBefore, err := realm.Install(dir, pinFile, false)
	if err != nil {
		t.Fatal(err)
	}
	origPin := psBefore.Pin()
	localCfg := writeTestFile(t, filepath.Join(dir, "core.toml"), localCoreTOML)
	tsCfg := writeTestFile(t, filepath.Join(dir, "ts.toml"), "[fleet]\nenabled = true\n")
	_, none := testCtlEndpoint(t)

	code, out, e := runCmd(t, append([]string{"realm", "set-address", "192.168.1.37", "--state-dir", dir, "--core-config", localCfg}, testAdminArgs(none)...)...)
	if code != 0 || e != "" || !strings.Contains(out, "no restart is needed") || !strings.Contains(out, "within a minute") {
		t.Fatalf("set-address valid: code=%d stdout=%q stderr=%q", code, out, e)
	}
	psAfter, err := realm.OpenPinStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	gotPin := psAfter.Pin()
	if gotPin.OverlordAddr != "192.168.1.37" || gotPin.OverlordNodeKey != "lan:ov1" || gotPin.OverlordHost != "main-pc" ||
		gotPin.RealmID != origPin.RealmID || gotPin.RealmPub != origPin.RealmPub || gotPin.Epoch != origPin.Epoch {
		t.Fatalf("pin after set-address = %+v, orig = %+v", gotPin, origPin)
	}

	for _, bad := range []string{"8.8.8.8", "127.0.0.1", "localhost", "192.168.1.37:4443", "bad"} {
		code, _, e := runCmd(t, append([]string{"realm", "set-address", bad, "--state-dir", dir, "--core-config", localCfg}, testAdminArgs(none)...)...)
		if code != 1 {
			t.Fatalf("set-address(%q): code=%d stderr=%q, want 1", bad, code, e)
		}
		ps, err := realm.OpenPinStore(dir)
		if err != nil {
			t.Fatal(err)
		}
		if ps.Pin().OverlordAddr != "192.168.1.37" {
			t.Fatalf("set-address(%q) mutated OverlordAddr to %q", bad, ps.Pin().OverlordAddr)
		}
	}

	code, out, e = runCmd(t, append([]string{"realm", "set-address", "192.168.1.40", "--state-dir", dir, "--core-config", tsCfg}, testAdminArgs(none)...)...)
	if code != 2 || out != "" || strings.Count(e, "\n") != 1 || strings.TrimSpace(e) == "" {
		t.Fatalf("set-address tailscale: code=%d stdout=%q stderr=%q, want code=2 stdout=\"\" and one plain line on stderr", code, out, e)
	}
	if ps, err := realm.OpenPinStore(dir); err != nil || ps.Pin().OverlordAddr != "192.168.1.37" {
		t.Fatalf("tailscale set-address changed OverlordAddr: %+v %v", ps, err)
	}

	currentIsAdmin = func() bool { return false }
	if code, _, _ := runCmd(t, append([]string{"realm", "set-address", "192.168.1.40", "--state-dir", dir, "--core-config", localCfg}, testAdminArgs(none)...)...); code != 1 {
		t.Fatalf("non-admin set-address: code=%d, want 1", code)
	}
}
