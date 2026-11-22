//go:build e2e && privileged

// Scenarios 6 to 11 of specs/006-m2-the-fleet/spec.md ("Scenarios"):
//   - TestS06_SecondOverlord: standby/refused/--force-realm/promote-demote + two-signers read-only
//   - TestS07_NoLostCommand: 100 commands survive overlord SIGKILL (and LXD lxc stop --force), request-reply + broadcast
//   - TestS08_MinionNeverListens: parallel TCP port scan 1..65535 of minion tailnet IP from overlord side finds 0 open
//   - TestS09_OfflineOutbox: 50 messages queued while overlord down survive minion restart and drain in order
//   - TestS10_Heartbeat: core-only 15s (configured) heartbeat while aux stopped, 3 missed -> unhealthy, return -> healthy
//   - TestS11_PolicyCheck: trellisd doctor on minion matching + netpolicy.Check on wrong policy exact fix
package e2e006_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/netpolicy"
	"trellis.dev/core/internal/realm"
)

func TestS06_SecondOverlord(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)
	if env.overlordKeyFile == "" {
		t.Skip("Scenario 6 requires TRELLIS_E2E_OVERLORD_AUTHKEY_FILE (multiple overlord-tagged nodes)")
	}

	// 1. First overlord A starts active on realm R1 epoch 1, with a minion attached.
	ovA := newFleetNode(t, env, nodeSpec{
		name:        "s06a",
		role:        "overlord",
		hostname:    testHostname("s06a"),
		authKeyFile: env.overlordKeyFile,
	})
	ovA.start(t)
	waitUntil(t, 30*time.Second, "overlord A active", func() bool {
		return ovA.realmStatus(t).State == string(realm.StateActive)
	})
	pin1Path := filepath.Join(ovA.root, "pin.json")
	ovA.exportPin(t, pin1Path)
	mn1 := newFleetNode(t, env, nodeSpec{
		name: "s06mn1", role: "minion", hostname: testHostname("s06mn1"), authKeyFile: env.minionAuthFile,
	})
	mn1.pinRealm(t, pin1Path, false)
	mn1.start(t)
	nk1, pub1 := waitMinionNodeKey(t, mn1, 60*time.Second)
	mn1IDA := ovA.nodeAdd(t, nk1, pub1, mn1.spec.hostname, runtime.GOOS)
	waitMinionLinkUpWithOverlord(t, mn1, ovA, 45*time.Second)
	ch1, cancel1 := mn1.subscribe(t, "node.ping")
	defer cancel1()
	ovA.send(t, "node.ping", mn1IDA, map[string]string{"nonce": "before-standby"})
	select {
	case <-ch1:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for node.ping before standby")
	}

	// 2. Clone realm R1 identity to second overlord B -> starts as standby and refuses commands; minion keeps working.
	ovB := newFleetNode(t, env, nodeSpec{
		name:        "s06b",
		role:        "overlord",
		hostname:    testHostname("s06b"),
		authKeyFile: env.overlordKeyFile,
	})
	if err := os.MkdirAll(filepath.Join(ovB.stateDir, realm.Dir), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{realm.RealmIDFile, realm.RealmKeyFile, realm.EpochFile} {
		b, err := os.ReadFile(filepath.Join(ovA.stateDir, realm.Dir, f))
		if err != nil {
			t.Fatal(err)
		}
		mustWriteFile(t, filepath.Join(ovB.stateDir, realm.Dir, f), b)
	}
	ovB.start(t)
	waitUntil(t, 45*time.Second, "overlord B standby", func() bool {
		return ovB.realmStatus(t).State == string(realm.StateStandby)
	})
	if _, err := ovB.adminCall("fleet.send", map[string]any{
		"kind": "node.ping", "to": "n_x", "payload": map[string]string{"nonce": "x"},
	}); err == nil {
		t.Fatal("standby overlord B allowed fleet.send")
	}
	mn1IDB := ovB.nodeAdd(t, nk1, pub1, mn1.spec.hostname, runtime.GOOS)
	ovA.send(t, "node.ping", mn1IDA, map[string]string{"nonce": "with-standby"})
	select {
	case <-ch1:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for node.ping while standby overlord B is up")
	}

	// 3. Foreign-realm overlord C refuses to start without --force-realm, succeeds with --force-realm.
	ovC := newFleetNode(t, env, nodeSpec{
		name:        "s06c",
		role:        "overlord",
		hostname:    testHostname("s06c"),
		authKeyFile: env.overlordKeyFile,
	})
	if err := ovC.startErr(t); err == nil {
		ovC.stop()
		t.Fatal("foreign-realm overlord C started without --force-realm")
	}
	ovC.spec.forceRealm = true
	ovC.start(t)
	if got := len(ofKind(ovC.ledgerAll(t), events.KindRealmConflict)); got == 0 {
		t.Fatal("expected realm_conflict {forced} on overlord C")
	}
	ovC.stopAndLogout(t)

	// 4. Promote standby B -> A demotes within 60 s (probe every 30 s) and minion moves to active B.
	promoted := ovB.promote(t)
	if promoted.Epoch != 2 || promoted.State != string(realm.StateActive) {
		t.Fatalf("unexpected promote result: %+v", promoted)
	}
	waitUntil(t, 60*time.Second, "overlord A demoted after B promote", func() bool {
		st := ovA.realmStatus(t)
		return st.State == string(realm.StateDemoted) || st.State == string(realm.StateStandby)
	})
	deadline := time.Now().Add(45 * time.Second)
	for {
		st := mn1.fleetStatus(t)
		if st.Link == "up" && st.Overlord == promoted.NodeKey {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for s06mn1 to switch to promoted overlord B (%s)\n%s",
				promoted.NodeKey, formatLinkUpDiagnostics(mn1, ovB, ovA))
		}
		time.Sleep(250 * time.Millisecond)
	}
	ovB.send(t, "node.ping", mn1IDB, map[string]string{"nonce": "after-promote"})
	select {
	case <-ch1:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for node.ping from promoted overlord B")
	}
	for _, ev := range ofKind(mn1.ledgerAll(t), events.KindPeerRejected) {
		if payloadOf(ev)["reason"] == "impostor" {
			t.Fatalf("unexpected peer_rejected {impostor} on s06mn1: %s", string(ev.Payload))
		}
	}

	// 5. Two signers at the same epoch on a minion -> minion goes read-only + realm_conflict{two_signers}.
	mn1.stopAndLogout(t)
	ovB.stopAndLogout(t)
	ovA.stopAndLogout(t)
	twoSignerA := newFleetNode(t, env, nodeSpec{
		name: "s06tsa", role: "overlord", hostname: testHostname("s06tsa"), authKeyFile: env.overlordKeyFile,
	})
	twoSignerA.start(t)
	waitUntil(t, 30*time.Second, "twoSignerA active", func() bool {
		return twoSignerA.realmStatus(t).State == string(realm.StateActive)
	})
	tsAStatus := twoSignerA.realmStatus(t)
	pinPath := filepath.Join(twoSignerA.root, "pin.json")
	twoSignerA.exportPin(t, pinPath)

	mn := newFleetNode(t, env, nodeSpec{
		name: "s06mn", role: "minion", hostname: testHostname("s06mn"), authKeyFile: env.minionAuthFile,
	})
	mn.pinRealm(t, pinPath, false)
	mn.start(t)
	nk, pub := waitMinionNodeKey(t, mn, 60*time.Second)
	mnID := twoSignerA.nodeAdd(t, nk, pub, mn.spec.hostname, runtime.GOOS)
	waitMinionLinkUpWithOverlord(t, mn, twoSignerA, 45*time.Second)

	ch, cancel := mn.subscribe(t, "node.ping")
	defer cancel()
	twoSignerA.send(t, "node.ping", mnID, map[string]string{"nonce": "signer1"})
	select {
	case <-ch:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for signer1 node.ping")
	}

	// Stop A, start cloned B with same realm key + epoch 1 + registered minion, send node.ping at epoch 1.
	twoSignerB := newFleetNode(t, env, nodeSpec{
		name: "s06tsb", role: "overlord", hostname: testHostname("s06tsb"), authKeyFile: env.overlordKeyFile,
	})
	if err := os.MkdirAll(filepath.Join(twoSignerB.stateDir, realm.Dir), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{realm.RealmIDFile, realm.RealmKeyFile, realm.EpochFile} {
		b, err := os.ReadFile(filepath.Join(twoSignerA.stateDir, realm.Dir, f))
		if err != nil {
			t.Fatal(err)
		}
		mustWriteFile(t, filepath.Join(twoSignerB.stateDir, realm.Dir, f), b)
	}
	twoSignerA.stop()
	twoSignerB.start(t)
	tsBStatus := twoSignerB.realmStatus(t)
	mnIDB := twoSignerB.nodeAdd(t, nk, pub, mn.spec.hostname, runtime.GOOS)
	waitMinionLinkUpWithOverlord(t, mn, twoSignerB, 60*time.Second)
	twoSignerB.send(t, "node.ping", mnIDB, map[string]string{"nonce": "signer2"})

	waitUntil(t, 20*time.Second, "minion read-only on two_signers", func() bool {
		st := mn.fleetStatus(t)
		return st.State == fleetd.StateReadOnly && st.ReadOnly > 0
	})
	var foundTwoSigners bool
	for _, ev := range ofKind(mn.ledgerAll(t), events.KindRealmConflict) {
		p := payloadOf(ev)
		if p["what"] == "two_signers" && p["realm_id"] == tsAStatus.RealmID {
			detail, _ := p["detail"].(string)
			if strings.Contains(detail, tsAStatus.NodeKey) && strings.Contains(detail, tsBStatus.NodeKey) {
				foundTwoSigners = true
			}
		}
	}
	if !foundTwoSigners {
		t.Fatalf("missing realm_conflict {two_signers} naming both %s and %s", tsAStatus.NodeKey, tsBStatus.NodeKey)
	}
}

func TestS07_NoLostCommand(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	var (
		ov *fleetNode
		mn *fleetNode
	)
	if env.role == "minion" {
		if env.coord == nil {
			t.Skip("Scenario 7 requires overlord control (TRELLIS_E2E_COORD_URL or TRELLIS_E2E_ROLE=overlord)")
		}
		mn, _, _ = pairMinionWithExternalOverlord(t, env, 15)
	} else {
		ov, mn = pairFleet(t, env, 15)
	}
	mnID := mn.fleetStatus(t).NodeID

	// 1. Broadcast works.
	bch, bcancel := mn.subscribe(t, "node.ping")
	if ov != nil {
		ov.send(t, "node.ping", "", map[string]string{"nonce": "s07-bcast"})
	} else {
		env.coord.sendPing(t, "", "s07-bcast")
	}
	select {
	case d := <-bch:
		var p struct {
			Nonce string `json:"nonce"`
		}
		_ = json.Unmarshal(d.Envelope.Payload, &p)
		if p.Nonce != "s07-bcast" {
			t.Fatalf("unexpected broadcast payload %s", string(d.Envelope.Payload))
		}
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for broadcast node.ping")
	}
	bcancel()

	// 2. Request-reply works over real tsnet + natsx (when both keys available) or fleet.request.
	if ov != nil {
		verifyRequestReplyOnTailnet(t, env)
	}

	// 3. Stop minion, send 100 commands, SIGKILL overlord, start minion + subscribe, restart overlord.
	mn.stop()
	var sentIDs []string
	if ov != nil {
		for i := 0; i < 100; i++ {
			res := ov.send(t, "node.ping", mnID, map[string]string{"nonce": fmt.Sprintf("s07-%03d", i)})
			sentIDs = append(sentIDs, res.MsgID)
		}
		ov.kill9()
	} else {
		sentIDs = env.coord.sendManyPings(t, mnID, 100)
		env.coord.kill9Overlord(t)
	}
	if len(sentIDs) != 100 {
		t.Fatalf("sent %d commands, want 100", len(sentIDs))
	}

	// Start minion while overlord is down so fleet.subscribe is attached before NATS pull starts.
	mn.start(t)
	ch, cancel := mn.subscribe(t, "node.ping")
	defer cancel()

	if ov != nil {
		ov.start(t)
	} else {
		env.coord.startOverlord(t)
	}

	got := map[string]int{}
	deadline := time.After(60 * time.Second)
	for len(got) < 100 {
		select {
		case d, ok := <-ch:
			if !ok {
				t.Fatalf("subscribe closed after %d/100 messages", len(got))
			}
			got[d.Envelope.MsgID]++
		case <-deadline:
			t.Fatalf("timed out waiting for 100 commands after overlord SIGKILL (got %d/100)", len(got))
		}
	}
	// Drain briefly to detect any duplicate deliveries.
	quiet := time.After(600 * time.Millisecond)
drainLoop:
	for {
		select {
		case d := <-ch:
			got[d.Envelope.MsgID]++
		case <-quiet:
			break drainLoop
		}
	}
	for _, id := range sentIDs {
		if got[id] != 1 {
			t.Fatalf("msg_id %s delivered %d times, want exactly 1", id, got[id])
		}
	}

	// 4. LXD power-cut variant (guarded by TRELLIS_E2E_LXD=1 on Linux).
	if lxdEnabled() && ov != nil {
		runS07LXDPowerCut(t, env)
	}
}

func verifyRequestReplyOnTailnet(t *testing.T, env e6Env) {
	t.Helper()
	ovDir := makeTempRoot(t, "trellis-test-e6-rr-ov-")
	mnDir := makeTempRoot(t, "trellis-test-e6-rr-mn-")
	ovNode := startRawTSNet(t, ovDir, testHostname("rrov"), env.overlordKeyFile)
	mnNode := startRawTSNet(t, mnDir, testHostname("rrmn"), env.minionAuthFile)

	ln, err := ovNode.Listen("tcp", ":"+fleetd.PortNATS)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	nodeID := "n_rr"
	ns, err := natsx.Start(natsx.Config{
		StateDir: ovDir,
		Listener: ln,
		WhoIs: func(addr string) (string, []string, error) {
			p, err := ovNode.WhoIs(context.Background(), addr)
			return p.NodeKey, p.Tags, err
		},
		Lookup: func(key string) (string, bool) {
			return nodeID, key == mnNode.Self().NodeKey
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ns.Shutdown()
	if _, err := ns.EnsureMinionStream(context.Background(), nodeID); err != nil {
		t.Fatal(err)
	}
	// Verify request-reply over real tsnet dialer using natsx inbox permissions.
	ovNC, err := ns.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer ovNC.Close()
	if _, err := ovNC.Subscribe("trellis.v1.m.*.req.>", func(m *nats.Msg) {
		_ = m.Respond([]byte("rr-ok:" + string(m.Data)))
	}); err != nil {
		t.Fatal(err)
	}
	if err := ovNC.Flush(); err != nil {
		t.Fatal(err)
	}

	ovAddr, ok := ovNode.Self().Addr()
	if !ok {
		t.Fatal("test overlord has no tailnet address")
	}
	target := net.JoinHostPort(ovAddr.String(), fleetd.PortNATS)
	mnNC, err := nats.Connect("nats://"+target,
		nats.SetCustomDialer(tsnetDialer(func(ctx context.Context, _, addr string) (net.Conn, error) {
			return mnNode.Dial(ctx, "tcp", addr)
		})),
		nats.CustomInboxPrefix(natsx.InboxPrefix(nodeID)),
		nats.NoReconnect(),
	)
	if err != nil {
		t.Fatalf("minion nats.Connect: %v", err)
	}
	defer mnNC.Close()
	rep, err := mnNC.Request(natsx.ReqSubject(nodeID, "ping"), []byte("hello"), 10*time.Second)
	if err != nil {
		t.Fatalf("minion request-reply: %v", err)
	}
	if string(rep.Data) != "rr-ok:hello" {
		t.Fatalf("unexpected request-reply response %q", string(rep.Data))
	}
}

type tsnetDialer func(context.Context, string, string) (net.Conn, error)

func (d tsnetDialer) Dial(network, address string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return d(ctx, network, address)
}

func runS07LXDPowerCut(t *testing.T, env e6Env) {
	t.Helper()
	ctrName := "trellis-test-e6-ovlxd-" + randHex(3)
	box := launchLXDBox(t, ctrName)
	tmpRoot := makeTempRoot(t, "trellis-test-e6-s07lxd-")

	box.pushFile(t, env.trellisdExe, "/usr/local/bin/trellisd", 0o755)
	box.pushFile(t, filepath.Join(env.policyDir, "schema.cedarschema"), "/etc/trellis-e6/policy/schema.cedarschema", 0o644)
	box.pushFile(t, filepath.Join(env.policyDir, "default.cedar"), "/etc/trellis-e6/policy/default.cedar", 0o644)
	box.pushFile(t, env.overlordKeyFile, "/etc/trellis-e6/authkey", 0o600)

	ovHost := testHostname("lxdov")
	coreToml := filepath.Join(tmpRoot, "core.toml")
	mustWriteFile(t, coreToml, []byte(fmt.Sprintf("[fleet]\nenabled = true\nheartbeat_s = 15\nhostname = %q\nauthkey_file = \"/etc/trellis-e6/authkey\"\n", ovHost)))
	box.pushFile(t, coreToml, "/etc/trellis-e6/core.toml", 0o600)
	box.mustExec(t, "mkdir", "-p", "/var/lib/trellis-e6/state", "/var/lib/trellis-e6/homes", "/var/lib/trellis-e6/ws", "/var/lib/trellis-e6/rel")
	box.mustExec(t, "sh", "-c", "printf 'schema_version = 1\\n\\n[linux]\\nmode = \"auto\"\\n' > /etc/trellis-e6/sandbox.toml")

	startInBox := func() {
		box.startDaemon(t, "/var/lib/trellis-e6/trellisd.log",
			"/usr/local/bin/trellisd", "serve",
			"--ledger", "/var/lib/trellis-e6/state/ledger.db",
			"--socket", "/var/lib/trellis-e6/aux.sock",
			"--admin-socket", "/var/lib/trellis-e6/admin.sock",
			"--policy", "/etc/trellis-e6/policy",
			"--state-dir", "/var/lib/trellis-e6/state",
			"--node-id", "n-"+ovHost,
			"--role", "overlord",
			"--core-config", "/etc/trellis-e6/core.toml",
			"--egress", "/etc/trellis-e6/egress.toml",
			"--sandbox-config", "/etc/trellis-e6/sandbox.toml",
			"--homes-dir", "/var/lib/trellis-e6/homes",
			"--workspaces-dir", "/var/lib/trellis-e6/ws",
			"--release-root", "/var/lib/trellis-e6/rel",
		)
	}
	startInBox()
	waitUntil(t, 60*time.Second, "LXD overlord active", func() bool {
		out, err := box.exec("trellisd", "realm", "status", "--state-dir", "/var/lib/trellis-e6/state", "--admin-socket", "/var/lib/trellis-e6/admin.sock")
		return err == nil && strings.Contains(out, `"active"`)
	})

	box.mustExec(t, "trellisd", "realm", "export-pin", "/tmp/pin.json", "--state-dir", "/var/lib/trellis-e6/state", "--admin-socket", "/var/lib/trellis-e6/admin.sock")
	pinLocal := filepath.Join(tmpRoot, "pin.json")
	box.pullFile(t, "/tmp/pin.json", pinLocal)

	mn := newFleetNode(t, env, nodeSpec{
		name: "s07lxdmn", role: "minion", hostname: testHostname("s07lxdmn"), authKeyFile: env.minionAuthFile,
	})
	mn.pinRealm(t, pinLocal, false)
	mn.start(t)
	nk, pub := waitMinionNodeKey(t, mn, 60*time.Second)
	addOut := box.mustExec(t, "trellisd", "node", "add", nk, pub, "--host", mn.spec.hostname, "--os", "linux", "--state-dir", "/var/lib/trellis-e6/state")
	var rec struct {
		NodeID string `json:"node_id"`
	}
	if err := json.Unmarshal([]byte(addOut), &rec); err != nil || rec.NodeID == "" {
		t.Fatalf("lxd node add decode %q: %v", addOut, err)
	}
	waitMinionLinkUp(t, mn, 45*time.Second)

	mn.stop()
	sentOut := box.mustExec(t, "python3", "-c", fmt.Sprintf(`
import json, socket
ids = []
for i in range(100):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect("/var/lib/trellis-e6/admin.sock")
    req = {"jsonrpc":"2.0","id":1,"method":"fleet.send","params":{"kind":"node.ping","to":%q,"payload":{"nonce":f"lxd-{i:03d}"}}}
    s.sendall((json.dumps(req)+"\n").encode())
    resp = json.loads(s.recv(65536).decode())
    s.close()
    ids.append(resp["result"]["msg_id"])
print(json.dumps(ids))
`, rec.NodeID))
	var sentIDs []string
	if err := json.Unmarshal([]byte(sentOut), &sentIDs); err != nil || len(sentIDs) != 100 {
		t.Fatalf("lxd send 100 decode %q: %v", sentOut, err)
	}

	// Hard VM/container power cut.
	box.stopForce(t)

	// Start minion + subscribe while overlord container is powered off.
	mn.start(t)
	ch, cancel := mn.subscribe(t, "node.ping")
	defer cancel()

	// Power container back on and restart trellisd serve.
	box.start(t)
	startInBox()

	got := map[string]int{}
	deadline := time.After(60 * time.Second)
	for len(got) < 100 {
		select {
		case d, ok := <-ch:
			if !ok {
				t.Fatalf("subscribe closed at %d/100", len(got))
			}
			got[d.Envelope.MsgID]++
		case <-deadline:
			t.Fatalf("timed out waiting for 100 commands after lxc stop --force (got %d/100)", len(got))
		}
	}
	for _, id := range sentIDs {
		if got[id] != 1 {
			t.Fatalf("lxd power-cut msg_id %s delivered %d times", id, got[id])
		}
	}
}

func TestS08_MinionNeverListens(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	if env.role == "minion" {
		if env.coord == nil {
			t.Skip("Scenario 8 scans minion from overlord side (requires TRELLIS_E2E_COORD_URL or TRELLIS_E2E_ROLE=overlord)")
		}
		mn, _, _ := pairMinionWithExternalOverlord(t, env, 15)
		st := mn.fleetStatus(t)
		res := env.coord.scanPorts(t, st.NodeKey)
		assertPortScanNonVacuous(t, st.NodeID, res)
		return
	}

	ov, mn := pairFleet(t, env, 15)
	ovSt := ov.fleetStatus(t)
	mnSt := mn.fleetStatus(t)

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	res, err := scanMinionFromTailnet(ctx, env.memberKeyFile, env.overlordKeyFile, ovSt.NodeKey, mnSt.NodeKey)
	if err != nil {
		t.Fatalf("scan minion %s (%s): %v", mnSt.NodeID, mnSt.NodeKey, err)
	}
	assertPortScanNonVacuous(t, mnSt.NodeID, res)
}

func TestS09_OfflineOutbox(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	var (
		ov *fleetNode
		mn *fleetNode
	)
	if env.role == "minion" {
		if env.coord == nil {
			t.Skip("Scenario 9 requires overlord control (TRELLIS_E2E_COORD_URL or TRELLIS_E2E_ROLE=overlord)")
		}
		mn, _, _ = pairMinionWithExternalOverlord(t, env, 15)
	} else {
		ov, mn = pairFleet(t, env, 15)
	}
	mnID := mn.fleetStatus(t).NodeID

	if ov != nil {
		ov.stop()
	} else {
		env.coord.stopOverlord(t)
	}
	waitUntil(t, 20*time.Second, "minion link down", func() bool {
		return mn.fleetStatus(t).Link == "down"
	})

	prefix := "e2e006-s09-"
	for i := 0; i < 50; i++ {
		mn.send(t, "hello", "", map[string]any{
			"node_id":  mnID,
			"os":       runtime.GOOS,
			"versions": map[string]string{"core": "e2e006", "aux": fmt.Sprintf("%s%03d", prefix, i)},
		})
	}
	if st := mn.fleetStatus(t); st.OutboxDepth < 50 {
		t.Fatalf("outbox depth = %d, want >= 50", st.OutboxDepth)
	}

	// Restart minion while overlord is down; queued messages must persist across restart.
	mn.stop()
	mn.start(t)
	if st := mn.fleetStatus(t); st.OutboxDepth < 50 {
		t.Fatalf("outbox depth after minion restart = %d, want >= 50", st.OutboxDepth)
	}

	// Stop minion briefly so overlord can attach fleet.subscribe before outbox drain begins.
	mn.stop()
	var got []string
	if ov != nil {
		ov.start(t)
		ch, cancel := ov.subscribe(t, "hello")
		defer cancel()
		mn.start(t)
		deadline := time.After(60 * time.Second)
		for len(got) < 50 {
			select {
			case d, ok := <-ch:
				if !ok {
					t.Fatalf("overlord subscribe closed at %d/50", len(got))
				}
				var h struct {
					Versions map[string]string `json:"versions"`
				}
				_ = json.Unmarshal(d.Envelope.Payload, &h)
				if a := h.Versions["aux"]; strings.HasPrefix(a, prefix) {
					got = append(got, a)
				}
			case <-deadline:
				t.Fatalf("timed out waiting for 50 outbox messages (got %d/50)", len(got))
			}
		}
		quiet := time.After(500 * time.Millisecond)
	drainLoop:
		for {
			select {
			case d := <-ch:
				var h struct {
					Versions map[string]string `json:"versions"`
				}
				_ = json.Unmarshal(d.Envelope.Payload, &h)
				if a := h.Versions["aux"]; strings.HasPrefix(a, prefix) {
					got = append(got, a)
				}
			case <-quiet:
				break drainLoop
			}
		}
	} else {
		env.coord.startOverlord(t)
		env.coord.startHelloSubscribe(t)
		mn.start(t)
		got = env.coord.collectHellos(t, prefix, 50, 60*time.Second)
	}

	if len(got) != 50 {
		t.Fatalf("received %d messages, want exactly 50", len(got))
	}
	for i, a := range got {
		want := fmt.Sprintf("%s%03d", prefix, i)
		if a != want {
			t.Fatalf("message %d out of order: got %q, want %q", i, a, want)
		}
	}
	waitUntil(t, 15*time.Second, "outbox drained to 0", func() bool {
		return mn.fleetStatus(t).OutboxDepth == 0
	})
}

func TestS10_Heartbeat(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	// Note: heartbeat wiring into trellisd is in card T069; this test exercises the real
	// contract (core-only 15 s heartbeat while aux is stopped, 3 missed intervals -> node_health
	// unhealthy, return -> node_health healthy) with no stubbing.
	const hbSec = 15
	var (
		ov        *fleetNode
		mn        *fleetNode
		ovRealmID string
	)
	if env.role == "minion" {
		if env.coord == nil {
			t.Skip("Scenario 10 requires overlord control (TRELLIS_E2E_COORD_URL or TRELLIS_E2E_ROLE=overlord)")
		}
		mn, ovRealmID, _ = pairMinionWithExternalOverlord(t, env, hbSec)
	} else {
		ov, mn = pairFleet(t, env, hbSec)
		ovRealmID = ov.realmStatus(t).RealmID
	}
	mnID := mn.fleetStatus(t).NodeID

	var rawHB json.RawMessage
	if ov != nil {
		ch, cancel := ov.subscribe(t, "heartbeat")
		defer cancel()
		select {
		case d := <-ch:
			rawHB = d.Envelope.Payload
		case <-time.After(25 * time.Second):
			t.Fatal("timed out waiting for core heartbeat on overlord")
		}
	} else {
		env.coord.startHeartbeatSubscribe(t)
		rawHB = env.coord.waitHeartbeat(t, mnID, 25*time.Second)
	}

	var hb struct {
		NodeID      string `json:"node_id"`
		CoreVersion string `json:"core_version"`
		AuxVersion  string `json:"aux_version"`
		Restarts    int    `json:"restarts"`
		Probation   bool   `json:"probation"`
	}
	if err := json.Unmarshal(rawHB, &hb); err != nil {
		t.Fatalf("decode heartbeat %q: %v", string(rawHB), err)
	}
	if hb.NodeID != mnID || hb.CoreVersion == "" || hb.AuxVersion != "" {
		t.Fatalf("unexpected heartbeat payload (aux stopped): %+v", hb)
	}

	// Verify heartbeat.reply via fleet.request.
	rep, err := mn.request(t, "heartbeat", "", map[string]any{
		"node_id":      mnID,
		"core_version": hb.CoreVersion,
		"aux_version":  "",
		"restarts":     hb.Restarts,
		"probation":    hb.Probation,
		"uptime_s":     1,
		"ts":           time.Now().UTC().Format(time.RFC3339Nano),
	}, 5000)
	if err != nil {
		t.Fatalf("fleet.request(heartbeat): %v", err)
	}
	if rep.Reply.Kind != "heartbeat.reply" || rep.Reply.Realm != ovRealmID {
		t.Fatalf("unexpected heartbeat.reply: %+v", rep.Reply)
	}

	// Stop minion; after 3 missed intervals (45 s) overlord appends node_health {unhealthy}.
	mn.stop()
	getOverlordLedger := func() []apiEvent {
		if ov != nil {
			return ov.ledgerAll(t)
		}
		return env.coord.overlordLedger(t)
	}
	waitUntil(t, 65*time.Second, "node_health unhealthy", func() bool {
		for _, ev := range ofKind(getOverlordLedger(), events.KindNodeHealth) {
			p := payloadOf(ev)
			if p["node_id"] == mnID && p["state"] == "unhealthy" {
				return true
			}
		}
		return false
	})

	// Restart minion; overlord appends node_health {healthy}.
	mn.start(t)
	waitUntil(t, 25*time.Second, "node_health healthy", func() bool {
		for _, ev := range ofKind(getOverlordLedger(), events.KindNodeHealth) {
			p := payloadOf(ev)
			if p["node_id"] == mnID && p["state"] == "healthy" {
				return true
			}
		}
		return false
	})
}

type apiEvent = api.EventRecord

func TestS11_PolicyCheck(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	var mn *fleetNode
	if env.role == "minion" {
		mn, _, _ = pairMinionWithExternalOverlord(t, env, 15)
	} else {
		_, mn = pairFleet(t, env, 15)
	}

	// 1. Run `trellisd doctor` on the minion and check the matching report.
	out := mn.mustCLI(t,
		"doctor",
		"--core-config", mn.coreConfig,
		adminEndpointFlag(), mn.adminEP,
		"--config", mn.sandboxToml,
		"--homes-dir", mn.homesDir,
		"--workspaces-dir", mn.wsDir,
		"--archive-dir", mn.archiveDir,
	)
	var rep struct {
		Fleet *struct {
			Enabled  bool                `json:"enabled"`
			Probe    string              `json:"probe"`
			Findings []netpolicy.Finding `json:"findings"`
		} `json:"fleet"`
	}
	if err := json.Unmarshal([]byte(out), &rep); err != nil {
		t.Fatalf("decode doctor report %q: %v", out, err)
	}
	if rep.Fleet == nil || !rep.Fleet.Enabled || rep.Fleet.Probe != "ran" {
		t.Fatalf("unexpected doctor fleet report: %+v", rep.Fleet)
	}
	if len(rep.Fleet.Findings) != 0 {
		t.Fatalf("expected matching tailnet policy (0 findings), got: %+v", rep.Fleet.Findings)
	}

	// 2. Verify shipped policy template matches via --tailnet-policy.
	goodPolicy := filepath.Join(mn.root, "good-policy.hujson")
	mustWriteFile(t, goodPolicy, []byte(netpolicy.Template()))
	code, out2, err2 := mn.cli(
		"doctor",
		"--core-config", mn.coreConfig,
		"--tailnet-policy", goodPolicy,
		adminEndpointFlag(), mn.adminEP,
		"--config", mn.sandboxToml,
		"--homes-dir", mn.homesDir,
		"--workspaces-dir", mn.wsDir,
		"--archive-dir", mn.archiveDir,
	)
	if code != 0 {
		t.Fatalf("doctor with template policy exited %d:\nstdout:\n%s\nstderr:\n%s", code, out2, err2)
	}

	// 3. Deliberately wrong policy files: minion-to-minion and non-overlord port.
	badMinionPeer := `{
		"tagOwners": {
			"tag:trellis-overlord": ["autogroup:admin"],
			"tag:trellis-minion": ["autogroup:admin", "tag:trellis-overlord"],
			"tag:trellis-pending": ["autogroup:admin"]
		},
		"grants": [
			{"src": ["tag:trellis-minion"], "dst": ["tag:trellis-minion"], "ip": ["tcp:4222"]}
		]
	}`
	findings, err := netpolicy.Check([]byte(badMinionPeer))
	if err != nil {
		t.Fatal(err)
	}
	if len(findings) != 1 || findings[0].Code != netpolicy.CodeMinionExcessDst ||
		!strings.Contains(findings[0].Fix, `{"src": ["tag:trellis-pending", "tag:trellis-minion"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:443", "tcp:4443", "tcp:4222"]}`) {
		t.Fatalf("unexpected minion-to-minion findings: %+v", findings)
	}

	badPortPolicy := `{
		"tagOwners": {
			"tag:trellis-overlord": ["autogroup:admin"],
			"tag:trellis-minion": ["autogroup:admin", "tag:trellis-overlord"],
			"tag:trellis-pending": ["autogroup:admin"]
		},
		"grants": [
			{"src": ["tag:trellis-minion"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:443", "tcp:22"]}
		]
	}`
	findings, err = netpolicy.Check([]byte(badPortPolicy))
	if err != nil {
		t.Fatal(err)
	}
	if len(findings) != 1 || findings[0].Code != netpolicy.CodeMinionExcessPort ||
		!strings.Contains(findings[0].Fix, "Restrict the minion grant to:") {
		t.Fatalf("unexpected non-overlord port findings: %+v", findings)
	}

	badPolicyFile := filepath.Join(mn.root, "bad-policy.hujson")
	mustWriteFile(t, badPolicyFile, []byte(badMinionPeer))
	code, _, err3 := mn.cli(
		"doctor",
		"--core-config", mn.coreConfig,
		"--tailnet-policy", badPolicyFile,
		adminEndpointFlag(), mn.adminEP,
		"--config", mn.sandboxToml,
		"--homes-dir", mn.homesDir,
		"--workspaces-dir", mn.wsDir,
		"--archive-dir", mn.archiveDir,
	)
	if code == 0 || !strings.Contains(err3, netpolicy.CodeMinionExcessDst) || !strings.Contains(err3, "fix:") {
		t.Fatalf("doctor on wrong policy did not report exact fix (code=%d stderr=%q)", code, err3)
	}
}
