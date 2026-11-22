//go:build e2e && privileged

// Scenarios 1 to 5 of specs/006-m2-the-fleet/spec.md ("Scenarios"):
//   - TestS01_FindByTag: find overlord by tag:trellis-overlord, pin verify, connect (Linux, LXD, Windows)
//   - TestS02_Impostor: foreign-realm overlord rejected with peer_rejected{foreign_realm}
//   - TestS03_DiscoveryFailure: reconnect via cached overlord when Peers() is unavailable
//   - TestS04_RealmOnce: realm id/key/epoch=1 created once across 10 restarts; trellisd role set
//   - TestS05_SignedAndFenced: epoch persistence across restarts; stale_epoch/foreign_realm/unknown_kind/unsigned refused
package e2e006_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
)

func TestS01_FindByTag(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	if env.role == "minion" {
		mn, ovRealmID, ovNodeKey := pairMinionWithExternalOverlord(t, env, 15)
		st := mn.fleetStatus(t)
		if st.Link != "up" || st.RealmID != ovRealmID || st.Overlord != ovNodeKey {
			t.Fatalf("unexpected minion status: %+v (want realm=%s overlord=%s)", st, ovRealmID, ovNodeKey)
		}
		if env.coord != nil {
			ch, cancel := mn.subscribe(t, "node.ping")
			defer cancel()
			env.coord.sendPing(t, st.NodeID, "s01-win")
			select {
			case d := <-ch:
				if d.Envelope.Realm != ovRealmID {
					t.Fatalf("unexpected ping realm %q", d.Envelope.Realm)
				}
			case <-time.After(15 * time.Second):
				t.Fatal("timed out waiting for node.ping on Windows minion")
			}
		}
		return
	}

	ov, mn := pairFleet(t, env, 15)
	ovSt := ov.fleetStatus(t)
	mnSt := mn.fleetStatus(t)
	if ovSt.State != "active" || ovSt.RealmID == "" || len(ovSt.Nodes) != 1 {
		t.Fatalf("unexpected overlord status: %+v", ovSt)
	}
	if mnSt.Overlord != ovSt.NodeKey || mnSt.RealmID != ovSt.RealmID || mnSt.NodeID == "" {
		t.Fatalf("unexpected minion status: %+v", mnSt)
	}
	listOut := ov.nodeList(t)
	if !strings.Contains(listOut, mnSt.NodeID) {
		t.Fatalf("node list missing %s:\n%s", mnSt.NodeID, listOut)
	}

	ch, cancel := mn.subscribe(t, "node.ping")
	defer cancel()
	ov.send(t, "node.ping", mnSt.NodeID, map[string]string{"nonce": "s01-linux"})
	select {
	case d := <-ch:
		if d.Envelope.Realm != ovSt.RealmID || d.Envelope.Epoch != 1 {
			t.Fatalf("unexpected node.ping envelope: %+v", d.Envelope)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for node.ping on Linux minion")
	}

	if lxdEnabled() {
		runS01LXDMinion(t, env, ov)
	}
}

func runS01LXDMinion(t *testing.T, env e6Env, ov *fleetNode) {
	t.Helper()
	ctrName := "trellis-test-e6-mn-" + randHex(3)
	box := launchLXDBox(t, ctrName)

	box.pushFile(t, env.trellisdExe, "/usr/local/bin/trellisd", 0o755)
	box.pushFile(t, filepath.Join(env.policyDir, "schema.cedarschema"), "/etc/trellis-e6/policy/schema.cedarschema", 0o644)
	box.pushFile(t, filepath.Join(env.policyDir, "default.cedar"), "/etc/trellis-e6/policy/default.cedar", 0o644)
	box.pushFile(t, env.minionAuthFile, "/etc/trellis-e6/authkey", 0o600)

	pinPath := filepath.Join(ov.root, "lxd-pin.json")
	ov.exportPin(t, pinPath)
	box.pushFile(t, pinPath, "/etc/trellis-e6/pin.json", 0o600)

	lxdHost := testHostname("lxdmn")
	coreToml := filepath.Join(ov.root, "lxd-core.toml")
	mustWriteFile(t, coreToml, []byte(fmt.Sprintf("[fleet]\nenabled = true\nheartbeat_s = 15\nhostname = %q\nauthkey_file = \"/etc/trellis-e6/authkey\"\n", lxdHost)))
	box.pushFile(t, coreToml, "/etc/trellis-e6/core.toml", 0o600)

	box.mustExec(t, "mkdir", "-p", "/var/lib/trellis-e6/state", "/var/lib/trellis-e6/homes", "/var/lib/trellis-e6/ws", "/var/lib/trellis-e6/rel")
	box.mustExec(t, "sh", "-c", "printf 'schema_version = 1\\n\\n[linux]\\nmode = \"auto\"\\n' > /etc/trellis-e6/sandbox.toml")
	box.mustExec(t, "trellisd", "realm", "pin", "/etc/trellis-e6/pin.json", "--state-dir", "/var/lib/trellis-e6/state")

	box.startDaemon(t, "/var/lib/trellis-e6/trellisd.log",
		"/usr/local/bin/trellisd", "serve",
		"--ledger", "/var/lib/trellis-e6/state/ledger.db",
		"--socket", "/var/lib/trellis-e6/aux.sock",
		"--admin-socket", "/var/lib/trellis-e6/admin.sock",
		"--policy", "/etc/trellis-e6/policy",
		"--state-dir", "/var/lib/trellis-e6/state",
		"--node-id", "n-"+lxdHost,
		"--role", "minion",
		"--core-config", "/etc/trellis-e6/core.toml",
		"--egress", "/etc/trellis-e6/egress.toml",
		"--sandbox-config", "/etc/trellis-e6/sandbox.toml",
		"--homes-dir", "/var/lib/trellis-e6/homes",
		"--workspaces-dir", "/var/lib/trellis-e6/ws",
		"--release-root", "/var/lib/trellis-e6/rel",
	)
	t.Cleanup(func() { box.stopDaemon("/var/lib/trellis-e6/trellisd.log") })

	// Wait for LXD minion to report its tailnet node key, then register it on the overlord.
	var lxdNK, lxdPub string
	waitUntil(t, 60*time.Second, "LXD minion tailnet key", func() bool {
		pubOut, err := box.exec("trellisd", "node", "pubkey", "--state-dir", "/var/lib/trellis-e6/state")
		if err != nil {
			return false
		}
		lxdPub = strings.TrimSpace(pubOut)
		// Query fleet.status via python3/node or small inline rpc? Use python3 if available, else node, else tailscaled status?
		// Ubuntu 24.04 has python3 built-in; query /var/lib/trellis-e6/admin.sock directly.
		out, err := box.exec("python3", "-c", `
import json, socket
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect("/var/lib/trellis-e6/admin.sock")
s.sendall(b'{"jsonrpc":"2.0","id":1,"method":"fleet.status"}\n')
print(s.recv(65536).decode())
`)
		if err != nil {
			return false
		}
		var resp struct {
			Result fleetd.Status `json:"result"`
		}
		if json.Unmarshal([]byte(out), &resp) != nil || resp.Result.NodeKey == "" {
			return false
		}
		lxdNK = resp.Result.NodeKey
		return true
	})

	lxdID := ov.nodeAdd(t, lxdNK, lxdPub, lxdHost, "linux")
	waitUntil(t, 45*time.Second, "LXD minion link up", func() bool {
		out, err := box.exec("python3", "-c", `
import json, socket
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect("/var/lib/trellis-e6/admin.sock")
s.sendall(b'{"jsonrpc":"2.0","id":1,"method":"fleet.status"}\n')
print(s.recv(65536).decode())
`)
		if err != nil {
			return false
		}
		var resp struct {
			Result fleetd.Status `json:"result"`
		}
		return json.Unmarshal([]byte(out), &resp) == nil && resp.Result.Link == "up" && resp.Result.NodeID == lxdID
	})

	// Cleanly pull state dir? No, delete container after stopping daemon.
	// Logout tsnet inside the container before container deletion so ephemeral node vanishes immediately.
	box.stopDaemon("/var/lib/trellis-e6/trellisd.log")
	stateTar := filepath.Join(ov.root, "lxd-tailnet.tar")
	if out, err := box.exec("tar", "-C", "/var/lib/trellis-e6/state", "-cf", "/tmp/ts.tar", "tailnet"); err == nil {
		_ = out
		box.pullFile(t, "/tmp/ts.tar", stateTar)
		tmpState := filepath.Join(ov.root, "lxd-ts-logout")
		_ = os.MkdirAll(tmpState, 0o700)
		if err := extractTar(stateTar, tmpState); err == nil {
			logoutTailnetState(t, tmpState, lxdHost)
		}
	}
}

func extractTar(tarPath, dstDir string) error {
	return exec.Command("tar", "-C", dstDir, "-xf", tarPath).Run()
}

func TestS02_Impostor(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	if env.role == "minion" {
		if env.coord == nil {
			t.Skip("Scenario 2 requires overlord control (TRELLIS_E2E_COORD_URL or TRELLIS_E2E_ROLE=overlord)")
		}
		mn, _, ovNodeKey := pairMinionWithExternalOverlord(t, env, 15)
		impSt := env.coord.startImpostor(t)
		defer env.coord.stopImpostor(t)
		if impSt.NodeKey == "" || impSt.NodeKey == ovNodeKey {
			t.Fatalf("unexpected impostor node key %+v", impSt)
		}
		mn.stop()
		mn.start(t)
		waitMinionLinkUp(t, mn, 60*time.Second)
		waitUntil(t, 20*time.Second, "peer_rejected foreign_realm", func() bool {
			for _, ev := range ofKind(mn.ledgerAll(t), events.KindPeerRejected) {
				if payloadOf(ev)["reason"] == fleet.ReasonForeignRealm {
					return true
				}
			}
			return false
		})
		if st := mn.fleetStatus(t); st.Overlord != ovNodeKey {
			t.Fatalf("minion switched to impostor %s (want %s)", st.Overlord, ovNodeKey)
		}
		return
	}

	ov, mn := pairFleet(t, env, 15)
	ovSt := ov.fleetStatus(t)

	imp := newFleetNode(t, env, nodeSpec{
		name:        "impostor",
		role:        "overlord",
		hostname:    testHostname("imp"),
		authKeyFile: env.overlordKeyFile,
		forceRealm:  true,
	})
	imp.start(t)

	// Restart minion so FindOverlord scans peers with both real overlord and impostor online.
	mn.stop()
	mn.start(t)
	waitMinionLinkUp(t, mn, 60*time.Second)

	waitUntil(t, 20*time.Second, "peer_rejected foreign_realm", func() bool {
		for _, ev := range ofKind(mn.ledgerAll(t), events.KindPeerRejected) {
			if payloadOf(ev)["reason"] == fleet.ReasonForeignRealm {
				return true
			}
		}
		return false
	})
	if st := mn.fleetStatus(t); st.Overlord != ovSt.NodeKey || st.Link != "up" {
		t.Fatalf("minion failed to keep link to real overlord %s: %+v", ovSt.NodeKey, st)
	}
}

type peersUnavailableNode struct {
	tailnet.Node
}

func (p peersUnavailableNode) Peers(context.Context) ([]tailnet.Peer, error) {
	return nil, errors.New("peer list unavailable")
}

func TestS03_DiscoveryFailure(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	var (
		mn        *fleetNode
		ovRealmID string
		ovNodeKey string
	)
	if env.role == "minion" {
		mn, ovRealmID, ovNodeKey = pairMinionWithExternalOverlord(t, env, 15)
	} else {
		var ov *fleetNode
		ov, mn = pairFleet(t, env, 15)
		st := ov.fleetStatus(t)
		ovRealmID, ovNodeKey = st.RealmID, st.NodeKey
	}

	cache, err := tailnet.NewOverlordCache(mn.stateDir)
	if err != nil {
		t.Fatal(err)
	}
	cached, ok, err := cache.Load()
	if err != nil || !ok {
		t.Fatalf("overlord cache missing: ok=%v err=%v", ok, err)
	}
	if cached.NodeKey != ovNodeKey || cached.RealmID != ovRealmID || cached.Epoch < 1 || cached.LastAddr == "" {
		t.Fatalf("unexpected cached overlord: %+v", cached)
	}

	// Restart minion trellisd and verify reconnection succeeds.
	mn.stop()
	mn.start(t)
	waitMinionLinkUp(t, mn, 60*time.Second)

	// Prove cached-address reconnect over the real tailnet even when Peers(ctx) fails.
	ps, err := realm.OpenPinStore(mn.stateDir)
	if err != nil {
		t.Fatal(err)
	}
	pin := ps.Pin()
	rawDir := makeTempRoot(t, "trellis-test-e6-s03-")
	rawNode := startRawTSNet(t, rawDir, testHostname("s03"), env.minionAuthFile)
	failing := peersUnavailableNode{Node: rawNode}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	res, err := tailnet.Reconnect(ctx, tailnet.ReconnectRequest{
		Node:  failing,
		Cache: cache,
		Epoch: uint64(ps.Highest()),
		Port:  fleetd.PortNATS,
		Pin: tailnet.OverlordPin{
			RealmID:         pin.RealmID,
			OverlordNodeKey: pin.OverlordNodeKey,
			LastAddr:        pin.OverlordAddr,
			Host:            pin.OverlordHost,
		},
	})
	if err != nil {
		t.Fatalf("tailnet.Reconnect with Peers error failed: %v", err)
	}
	defer res.Conn.Close()
	if res.Source != tailnet.SourceCachedAddr || res.Peer.NodeKey != ovNodeKey {
		t.Fatalf("unexpected reconnect result: source=%s peer=%+v (want %s)", res.Source, res.Peer, ovNodeKey)
	}
}

func TestS04_RealmOnce(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	if env.overlordKeyFile == "" {
		// Minion-only run without overlord auth key: verify role set + role_change locally.
		n := newFleetNode(t, env, nodeSpec{
			name:        "roleset",
			role:        "minion",
			hostname:    testHostname("s04role"),
			authKeyFile: env.minionAuthFile,
		})
		if _, err := vault.Open(n.stateDir); err != nil {
			t.Fatal(err)
		}
		n.roleSet(t, "overlord", "s04 test")
		n.roleSet(t, "minion", "s04 restore")
		w, err := ledger.Open(n.ledgerPath, n.spec.nodeID)
		if err != nil {
			t.Fatal(err)
		}
		evs, err := w.Read(1, 100)
		_ = w.Close()
		if err != nil {
			t.Fatal(err)
		}
		changes := 0
		for _, e := range evs {
			if e.Kind == events.KindRoleChange {
				changes++
			}
		}
		if changes != 2 {
			t.Fatalf("got %d role_change events, want 2", changes)
		}
		return
	}

	ov := newFleetNode(t, env, nodeSpec{
		name:        "s04ov",
		role:        "overlord",
		hostname:    testHostname("s04ov"),
		authKeyFile: env.overlordKeyFile,
	})
	ov.start(t)
	first := ov.realmStatus(t)
	if first.RealmID == "" || first.RealmPub == "" || first.Epoch != 1 {
		t.Fatalf("initial realm status: %+v", first)
	}
	if got := len(ofKind(ov.ledgerAll(t), events.KindRealmCreated)); got != 1 {
		t.Fatalf("realm_created count = %d, want 1", got)
	}
	ov.stop()

	// Ten restarts must preserve realm_id, realm_pub, epoch 1, and single realm_created.
	for i := 1; i <= 10; i++ {
		ov.start(t)
		st := ov.realmStatus(t)
		if st.RealmID != first.RealmID || st.RealmPub != first.RealmPub || st.Epoch != 1 {
			t.Fatalf("restart %d drifted: got %+v, want %+v", i, st, first)
		}
		ov.stop()
	}

	// Passing --role minion without `trellisd role set` must not overwrite persisted role.
	ov.spec.role = "minion"
	ov.start(t)
	if st := ov.realmStatus(t); st.Role != "overlord" {
		t.Fatalf("role silently changed to %q without trellisd role set", st.Role)
	}
	ov.stop()

	// Changing role requires `trellisd role set` and appends role_change.
	ov.roleSet(t, "minion", "e2e006 s04 demote")
	ov.roleSet(t, "overlord", "e2e006 s04 restore")

	ov.spec.role = "overlord"
	ov.start(t)
	roleChanges := ofKind(ov.ledgerAll(t), events.KindRoleChange)
	if len(roleChanges) < 2 {
		t.Fatalf("expected >= 2 role_change events, got %d", len(roleChanges))
	}
	if got := len(ofKind(ov.ledgerAll(t), events.KindRealmCreated)); got != 1 {
		t.Fatalf("realm_created count after 11 starts = %d, want 1", got)
	}
}

func TestS05_SignedAndFenced(t *testing.T) {
	requirePrivileged(t)
	env := resolveE6Env(t)

	var (
		ov        *fleetNode
		mn        *fleetNode
		ovRealmID string
	)
	if env.role == "minion" {
		mn, ovRealmID, _ = pairMinionWithExternalOverlord(t, env, 15)
	} else {
		ov, mn = pairFleet(t, env, 15)
		ovRealmID = ov.realmStatus(t).RealmID
	}

	// 1. Verify epoch 1 command, promote to epoch 2, verify epoch 2 persists across minion restart.
	ch, cancel := mn.subscribe(t, "node.ping")
	defer cancel()
	mnSt := mn.fleetStatus(t)
	if ov != nil {
		ov.send(t, "node.ping", mnSt.NodeID, map[string]string{"nonce": "ep1"})
	} else if env.coord != nil {
		env.coord.sendPing(t, mnSt.NodeID, "ep1")
	} else {
		t.Skip("Scenario 5 requires overlord control (TRELLIS_E2E_COORD_URL or TRELLIS_E2E_ROLE=overlord)")
	}
	var ep1Env envelope.Envelope
	select {
	case d := <-ch:
		if d.Envelope.Epoch != 1 || d.Envelope.Realm != ovRealmID || d.Envelope.Sig == "" {
			t.Fatalf("unexpected epoch-1 ping: %+v", d.Envelope)
		}
		ep1Env = d.Envelope
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for epoch-1 node.ping")
	}

	if ov != nil {
		st := ov.promote(t)
		if st.Epoch != 2 {
			t.Fatalf("promote epoch = %d, want 2", st.Epoch)
		}
		ov.send(t, "node.ping", mnSt.NodeID, map[string]string{"nonce": "ep2"})
	} else {
		st := env.coord.promote(t)
		if st.Epoch != 2 {
			t.Fatalf("promote epoch = %d, want 2", st.Epoch)
		}
		env.coord.sendPing(t, mnSt.NodeID, "ep2")
	}
	waitUntil(t, 15*time.Second, "minion highest epoch 2", func() bool {
		return mn.fleetStatus(t).Epoch >= 2
	})

	// Restart minion and confirm highest epoch >= 2 persisted across restarts.
	mn.stop()
	mn.start(t)
	waitMinionLinkUp(t, mn, 60*time.Second)
	if st := mn.fleetStatus(t); st.Epoch < 2 {
		t.Fatalf("highest epoch lost across restart: %+v", st)
	}
	if rst := mn.cliRealmStatus(t); rst.Epoch < 2 {
		t.Fatalf("CLI realm status lost highest epoch: %+v", rst)
	}

	// 2. Verify minion refuses stale_epoch, foreign_realm, unknown_kind, and unsigned loudly (event + counter).
	verifyMinionRefusesBadFrames(t, env, mn, ep1Env)
}

func verifyMinionRefusesBadFrames(t *testing.T, env e6Env, mn *fleetNode, ep1Env envelope.Envelope) {
	t.Helper()
	ps, err := realm.OpenPinStore(mn.stateDir)
	if err != nil {
		t.Fatal(err)
	}

	// Build an isolated test minion runtime using the real fleet.Link, real natsx.Server, and real SQLite ledger
	// seeded with the minion's PinStore (highest epoch >= 2). When both auth keys are present, run over real
	// tailnet.TSNetNode; otherwise use tailnet.FakeNet.
	var (
		ovNet tailnet.Node
		mnNet tailnet.Node
	)
	if env.overlordKeyFile != "" && env.minionAuthFile != "" {
		ovDir := makeTempRoot(t, "trellis-test-e6-s05ov-")
		mnDir := makeTempRoot(t, "trellis-test-e6-s05mn-")
		ovNet = startRawTSNet(t, ovDir, testHostname("s05ov"), env.overlordKeyFile)
		mnNet = startRawTSNet(t, mnDir, testHostname("s05mn"), env.minionAuthFile)
	} else {
		fn := tailnet.NewFakeNet()
		ovNet = fn.AddNode(tailnet.Peer{Host: testHostname("s05ov"), Tags: []string{tailnet.TagOverlord}, Online: true})
		mnNet = fn.AddNode(tailnet.Peer{Host: testHostname("s05mn"), Tags: []string{tailnet.TagMinion}, Online: true})
	}
	verifyBadFramesViaJetStream(t, ps, ovNet, mnNet, ep1Env)
}

func verifyBadFramesViaJetStream(t *testing.T, ps *realm.PinStore, ovNet, mnNet tailnet.Node, ep1Env envelope.Envelope) {
	t.Helper()
	if ps.Highest() < 2 {
		t.Fatalf("pin highest epoch = %d, want >= 2", ps.Highest())
	}
	if ep1Env.Epoch != 1 || ep1Env.Realm != ps.Pin().RealmID || ep1Env.Sig == "" || ep1Env.MsgID == "" {
		t.Fatalf("invalid replayed epoch-1 envelope: %+v", ep1Env)
	}
	staleRaw, err := json.Marshal(ep1Env)
	if err != nil {
		t.Fatalf("marshal epoch-1 envelope: %v", err)
	}
	// Confirm the replayed epoch-1 frame carries a valid signature from the real overlord key before testing MinEpoch >= 2.
	pinsEp1 := ps.Pins()
	pinsEp1.MinEpoch = 1
	pinsEp1.KnownKinds = fleet.DefaultKinds().Known()
	pinsEp1.PrivilegedKinds = nil
	if _, err := envelope.Open(staleRaw, pinsEp1, time.Now()); err != nil {
		t.Fatalf("replayed epoch-1 frame failed signature verification at MinEpoch=1: %v", err)
	}

	srvDir := makeTempRoot(t, "trellis-test-e6-s05nats-")
	ln, err := ovNet.Listen("tcp", ":"+fleetd.PortNATS)
	if err != nil {
		t.Fatalf("listen nats: %v", err)
	}
	defer ln.Close()

	nodeID := "n_s05test"
	ns, err := natsx.Start(natsx.Config{
		StateDir: srvDir,
		Listener: ln,
		WhoIs: func(addr string) (string, []string, error) {
			p, err := ovNet.WhoIs(context.Background(), addr)
			return p.NodeKey, p.Tags, err
		},
		Lookup: func(key string) (string, bool) {
			if key == mnNet.Self().NodeKey {
				return nodeID, true
			}
			return "", false
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ns.Shutdown()

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	cons, err := ns.EnsureMinionStream(ctx, nodeID)
	if err != nil {
		t.Fatal(err)
	}
	js, err := ns.JetStream()
	if err != nil {
		t.Fatal(err)
	}

	ledDir := makeTempRoot(t, "trellis-test-e6-s05led-")
	w, err := ledger.Open(filepath.Join(ledDir, "ledger.db"), nodeID)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	dedupe, err := fleet.OpenDedupe(ledDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer dedupe.Close()

	// Verify minion -> overlord NATS port reachability over ovNet/mnNet.
	addr, ok := ovNet.Self().Addr()
	if !ok {
		t.Fatal("test overlord has no address")
	}
	mnConn, err := mnNet.Dial(context.Background(), "tcp", net.JoinHostPort(addr.String(), fleetd.PortNATS))
	if err != nil {
		t.Fatalf("dial test nats: %v", err)
	}
	defer mnConn.Close()

	link, err := fleet.NewLink(fleet.Config{
		Transport: fleet.NewMemHub().Client(nodeID),
		Sealer:    fleet.KeySealer(mustGenKey(t)),
		NodeID:    nodeID,
		Realm:     ps.Pin().RealmID,
		Epoch:     func() int64 { return ps.Highest() },
		Pins:      func() envelope.Pins { p := ps.Pins(); p.KnownKinds = fleet.DefaultKinds().Known(); return p },
		Dedupe:    dedupe,
		Rejector: func(rej *fleet.Rejection) {
			canon, _ := envelope.Canonical(rej.Fields())
			_, _ = w.Append(context.Background(), []ledger.Event{{
				Kind:        events.KindPeerRejected,
				Principal:   fleetd.Principal,
				Sensitivity: ledger.SensitivityInternal,
				Payload:     canon,
			}})
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Build the 4 bad frames:
	// (a) replayed epoch-1 frame from the real overlord key (staleRaw above)
	// (b) foreign realm
	foreignKey := mustGenKey(t)
	foreignEnv, err := envelope.Seal(envelope.Envelope{
		V: envelope.CurrentVersion, Realm: "r_foreign_" + envelope.NewULID(), Epoch: 1,
		MsgID: envelope.NewULID(), Sender: "foreign", Seq: 1,
		TS: time.Now().UTC().Format(time.RFC3339Nano), Kind: "node.ping",
		Origin: envelope.OriginCore, Payload: json.RawMessage(`{"nonce":"foreign"}`),
	}, foreignKey)
	if err != nil {
		t.Fatal(err)
	}
	foreignRaw, _ := json.Marshal(foreignEnv)

	// (c) unknown kind
	unknownEnv := envelope.Envelope{
		V: envelope.CurrentVersion, Realm: ps.Pin().RealmID, Epoch: ps.Highest(),
		MsgID: envelope.NewULID(), Sender: ps.SenderID(), Seq: 2,
		TS: time.Now().UTC().Format(time.RFC3339Nano), Kind: "evil.unknown",
		Origin: envelope.OriginCore, Payload: json.RawMessage(`{}`),
	}
	unknownRaw, _ := json.Marshal(unknownEnv)

	// (d) unsigned
	unsignedEnv := envelope.Envelope{
		V: envelope.CurrentVersion, Realm: ps.Pin().RealmID, Epoch: ps.Highest(),
		MsgID: envelope.NewULID(), Sender: ps.SenderID(), Seq: 3,
		TS: time.Now().UTC().Format(time.RFC3339Nano), Kind: "node.ping",
		Origin: envelope.OriginCore, Payload: json.RawMessage(`{"nonce":"nosig"}`),
	}
	unsignedRaw, _ := json.Marshal(unsignedEnv)

	type badFrame struct {
		label string
		kind  string
		msgID string
		raw   []byte
	}
	frames := []badFrame{
		{label: fleet.ReasonStaleEpoch, kind: "node.ping", msgID: ep1Env.MsgID, raw: staleRaw},
		{label: fleet.ReasonForeignRealm, kind: "node.ping", msgID: foreignEnv.MsgID, raw: foreignRaw},
		{label: fleet.ReasonUnknownKind, kind: "evil.unknown", msgID: unknownEnv.MsgID, raw: unknownRaw},
		{label: fleet.ReasonUnsigned, kind: "node.ping", msgID: unsignedEnv.MsgID, raw: unsignedRaw},
	}

	publishedIDs := make([]string, 0, len(frames))
	publishedSet := make(map[string]bool, len(frames))
	for _, f := range frames {
		if _, err := js.Publish(ctx, natsx.CmdSubject(nodeID, f.kind), f.raw, jetstream.WithMsgID(f.msgID)); err != nil {
			t.Fatalf("jetstream publish %s (%s): %v", f.label, f.msgID, err)
		}
		publishedIDs = append(publishedIDs, f.msgID)
		publishedSet[f.msgID] = true
	}
	t.Logf("published bad-frame msg_ids: %v", publishedIDs)
	if len(publishedSet) != len(frames) || !publishedSet[ep1Env.MsgID] {
		t.Fatalf("published msg_ids invalid: ids=%v set=%v stale=%s", publishedIDs, publishedSet, ep1Env.MsgID)
	}

	type receivedMsg struct {
		subject string
		msgID   string
		data    []byte
	}
	var received []receivedMsg
	receivedIDs := make([]string, 0, len(frames))
	receivedSet := make(map[string]bool, len(frames))
	for len(received) < len(frames) {
		batch, err := cons.Fetch(len(frames)-len(received), jetstream.FetchMaxWait(5*time.Second))
		if err != nil {
			t.Fatalf("jetstream fetch: %v (got %v, want %v)", err, receivedIDs, publishedIDs)
		}
		n := 0
		for jm := range batch.Messages() {
			n++
			var hdr struct {
				MsgID string `json:"msg_id"`
			}
			_ = json.Unmarshal(jm.Data(), &hdr)
			natsID := ""
			if h := jm.Headers(); h != nil {
				natsID = h.Get("Nats-Msg-Id")
			}
			if natsID != "" && hdr.MsgID != "" && natsID != hdr.MsgID {
				t.Fatalf("jetstream Nats-Msg-Id %q != envelope msg_id %q", natsID, hdr.MsgID)
			}
			mid := natsID
			if mid == "" {
				mid = hdr.MsgID
			}
			if err := jm.DoubleAck(ctx); err != nil {
				t.Fatalf("jetstream ack %s: %v", mid, err)
			}
			received = append(received, receivedMsg{subject: jm.Subject(), msgID: mid, data: jm.Data()})
			receivedIDs = append(receivedIDs, mid)
			receivedSet[mid] = true
		}
		if err := batch.Error(); err != nil {
			t.Fatalf("jetstream batch error: %v", err)
		}
		if n == 0 {
			break
		}
	}
	t.Logf("received bad-frame msg_ids: %v", receivedIDs)
	if len(received) != len(frames) || len(receivedSet) != len(publishedSet) {
		t.Fatalf("received %d messages (%v), want %d (%v)", len(received), receivedIDs, len(frames), publishedIDs)
	}
	for id := range publishedSet {
		if !receivedSet[id] {
			t.Fatalf("missing published msg_id %s from JetStream (published=%v received=%v)", id, publishedIDs, receivedIDs)
		}
	}

	for _, r := range received {
		if err := link.Deliver(fleet.Msg{Subject: r.subject, Data: r.data, MsgID: r.msgID}); err != nil {
			t.Fatalf("link.Deliver(%s): %v", r.msgID, err)
		}
	}

	if got := link.Unhandled(); got != 0 {
		t.Fatalf("link.Unhandled = %d, want 0 (bad frames must all be refused)", got)
	}

	counters := link.Checker().Counters()
	wantReasons := []string{fleet.ReasonStaleEpoch, fleet.ReasonForeignRealm, fleet.ReasonUnknownKind, fleet.ReasonUnsigned}
	for _, r := range wantReasons {
		if counters[r] != 1 {
			t.Fatalf("checker counter for %q = %d, want 1 (counters=%+v)", r, counters[r], counters)
		}
	}

	evs, err := w.Read(1, 100)
	if err != nil {
		t.Fatal(err)
	}
	seenReasons := map[string]bool{}
	for _, ev := range evs {
		if ev.Kind == events.KindPeerRejected {
			var p map[string]any
			_ = json.Unmarshal(ev.Payload, &p)
			if r, _ := p["reason"].(string); r != "" {
				seenReasons[r] = true
			}
		}
	}
	for _, r := range wantReasons {
		if !seenReasons[r] {
			t.Fatalf("missing peer_rejected event for %q (seen=%v)", r, seenReasons)
		}
	}
}

func mustGenKey(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return priv
}
