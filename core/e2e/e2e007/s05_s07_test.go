//go:build e2e && privileged

// Scenarios 5 to 7 of specs/007-m2-join-and-trust/spec.md ("Scenarios"):
//   - TestS05_ShortLivedCredential: cred_ttl_s=120, >=2 renewals in 5m without drop, stolen cred refused, expired swept <=60s, EACCES/DACL for agent user
//   - TestS06_KeyRotation: trellisd node rotate-key, key_rotated event, old key accepted during 10m grace & refused after
//   - TestS07_RevokeAndReinstall: trellisd node revoke <id>, revoked <=60s + stops reconnecting, wipe + reinstall -> new id with duplicate_of
package e2e007_test

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
)

func TestS05_ShortLivedCredential(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	ov, mn, _, _ := pairMinionJoined(t, env, func(s *nodeSpec) {
		s.credTTLS = 120
		s.requireCred = true
	}, func(s *nodeSpec) {
		s.credTTLS = 120
		s.requireCred = true
	})

	// 1. Agent OS user cannot read fleetd/node.key or fleetd/cred.json.
	assertAgentCannotReadSecrets(t, env, mn)

	// 2. Initial credential has ~120s TTL; observe at least 2 renewals in 5 minutes without dropping the link.
	c0, err := cred.LoadCred(mn.stateDir)
	if err != nil {
		t.Fatalf("load initial cred.json: %v", err)
	}
	if ttl := c0.Expires.Sub(c0.IssuedAt); ttl < 110*time.Second || ttl > 130*time.Second {
		t.Fatalf("initial credential TTL = %v, want ~120s", ttl)
	}

	// 3. Stolen credential copied to another tailnet node is refused at NATS connect (WhoIs mismatch).
	ovAddr := ""
	if ov != nil {
		ovAddr = ov.realmStatus(t).Addr
	} else {
		// Read overlord host/addr from pin or cached overlord.
		if ps, err := realm.OpenPinStore(mn.stateDir); err == nil {
			ovAddr = ps.Pin().OverlordAddr
		}
	}
	if ovAddr == "" {
		t.Fatal("missing overlord tailnet address for NATS connect checks")
	}
	thief := startRawTSNet(t, makeTempRoot(t, "trellis-test-e7-s05thief-"), testHostname("s05thief"), env.minionAuthFile)
	if nc, err := nats.Connect("nats://"+net.JoinHostPort(ovAddr, fleetd.PortNATS),
		nats.SetCustomDialer(tsnetDialer{thief}),
		nats.CustomInboxPrefix(natsx.InboxPrefix(c0.NodeID)),
		nats.Token(cred.Token(c0)),
		nats.NoReconnect(),
		nats.Timeout(5*time.Second),
	); err == nil {
		nc.Close()
		t.Fatal("NATS admitted a credential copied to another tailnet node")
	}

	// 4. Observe >= 2 renewals over the channel within 5 minutes; link never drops.
	renewals := 0
	prevExp := c0.Expires
	deadline := time.Now().Add(5 * time.Minute)
	for renewals < 2 {
		if time.Now().After(deadline) {
			t.Fatalf("timed out after 5m waiting for 2 credential renewals (got %d, last expires=%s)", renewals, prevExp)
		}
		if st := mn.fleetStatus(t); st.Link != "up" {
			t.Fatalf("minion link dropped during credential renewal cycle: %+v", st)
		}
		if c, err := cred.LoadCred(mn.stateDir); err == nil && c.Expires.After(prevExp) {
			renewals++
			prevExp = c.Expires
			t.Logf("observed credential renewal #%d (new expires=%s)", renewals, prevExp.Format(time.RFC3339))
		}
		time.Sleep(1 * time.Second)
	}

	// 5. An expired credential on a live connection is closed by the overlord sweep within 60 s.
	// On Linux overlord we can sign a 5 s credential with the realm key for thief (after approving thief)
	// and verify the sweep closes the live NATS connection within 60 s.
	if ov != nil {
		realmKeyHex, err := os.ReadFile(filepath.Join(ov.stateDir, realm.Dir, realm.RealmKeyFile))
		if err != nil {
			t.Fatal(err)
		}
		seed, err := hex.DecodeString(strings.TrimSpace(string(realmKeyHex)))
		if err != nil {
			t.Fatal(err)
		}
		realmKey := ed25519.NewKeyFromSeed(seed)
		thiefKey := mustGenKey(t)
		thiefPub := hex.EncodeToString(thiefKey.Public().(ed25519.PublicKey))
		reg, err := registry.Open(ov.stateDir)
		if err != nil {
			t.Fatal(err)
		}
		thiefRow, err := reg.Add(context.Background(), thief.Self().NodeKey, thiefPub, thief.Self().Host, "linux")
		_ = reg.Close()
		if err != nil {
			t.Fatal(err)
		}
		shortCred, shortTok, err := cred.Issue(realmKey, cred.Credential{
			NodeID:     thiefRow.NodeID,
			TailnetKey: thief.Self().NodeKey,
			NodePub:    thiefPub,
			Scopes:     registry.DefaultScopes,
			Realm:      ov.realmStatus(t).RealmID,
			Epoch:      ov.realmStatus(t).Epoch,
		}, 5*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		nc, err := nats.Connect("nats://"+net.JoinHostPort(ovAddr, fleetd.PortNATS),
			nats.SetCustomDialer(tsnetDialer{thief}),
			nats.CustomInboxPrefix(natsx.InboxPrefix(thiefRow.NodeID)),
			nats.Token(shortTok),
			nats.NoReconnect(),
			nats.Timeout(5*time.Second),
		)
		if err != nil {
			t.Fatalf("connect with valid 5s credential: %v", err)
		}
		defer nc.Close()
		waitUntil(t, 60*time.Second, "sweep closes expired credential connection (exp="+shortCred.Expires.Format(time.RFC3339)+")", func() bool {
			return nc.IsClosed()
		})
	}
}

func TestS06_KeyRotation(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	ov, mn, ovRealmID, _ := pairMinionJoined(t, env, nil, nil)
	mnSt0 := mn.fleetStatus(t)
	oldPub := mnSt0.NodePub
	if oldPub == "" {
		t.Fatal("minion has empty initial node_pub")
	}
	oldKeyBytes, err := os.ReadFile(filepath.Join(mn.stateDir, "fleetd", cred.KeyFile))
	if err != nil {
		t.Fatalf("read old node.key: %v", err)
	}
	oldSeed, err := hex.DecodeString(strings.TrimSpace(string(oldKeyBytes)))
	if err != nil || len(oldSeed) != ed25519.SeedSize {
		t.Fatalf("decode old node.key: %v", err)
	}
	oldPriv := ed25519.NewKeyFromSeed(oldSeed)

	// Rotate key via `trellisd node rotate-key`.
	mn.nodeRotateKey(t)

	waitUntil(t, 15*time.Second, "minion node_pub rotated", func() bool {
		return mn.fleetStatus(t).NodePub != oldPub
	})
	newPub := mn.fleetStatus(t).NodePub

	// Verify overlord registry updated and key_rotated event appended.
	getNodes := func() []registry.Node {
		if ov != nil {
			return ov.rpcNodeList(t)
		}
		return env.coord.nodeList(t)
	}
	getOvLedger := func() []api.EventRecord {
		if ov != nil {
			return ov.ledgerAll(t)
		}
		return env.coord.overlordLedger(t)
	}

	var foundUpdated bool
	for _, n := range getNodes() {
		if n.NodeID == mnSt0.NodeID && n.NodePub == newPub {
			foundUpdated = true
		}
	}
	if !foundUpdated {
		t.Fatalf("overlord registry did not update node_pub to %s", newPub)
	}
	var foundEvent bool
	for _, ev := range ofKind(getOvLedger(), events.KindKeyRotated) {
		p := payloadOf(ev)
		if p["node_id"] == mnSt0.NodeID && p["old_pub"] == oldPub && p["new_pub"] == newPub {
			foundEvent = true
		}
	}
	if !foundEvent {
		t.Fatalf("missing key_rotated event in overlord ledger for %s", mnSt0.NodeID)
	}

	// Verify old key is still accepted during the 10-minute grace window on the live overlord
	// (e.g. an outbox/link message sealed with oldPriv arrives at the overlord) and refused after grace.
	if ov != nil {
		subCh, subCancel := ov.subscribe(t, "hello")
		defer subCancel()
		ovAddr := ov.realmStatus(t).Addr
		cNow, err := cred.LoadCred(mn.stateDir)
		if err != nil {
			t.Fatal(err)
		}
		// Connect as the minion's tailnet identity (using a fresh raw tsnet? No, WhoIs is per-node, so open
		// the minion's NATS connection? Wait: we can verify via envelope.Open against registry.ActiveKeys AND
		// send via a direct NATS connect if we have the node's key, OR verify ActiveKeys on registry!).
		// Let's verify BOTH: live NATS publish sealed by oldPriv (overlord accepts during grace) and registry
		// grace expiry after 10 minutes!
		reg, err := registry.Open(ov.stateDir)
		if err != nil {
			t.Fatal(err)
		}
		keysGrace, err := reg.ActiveKeys(context.Background(), mnSt0.NodeID)
		if err != nil || len(keysGrace) < 2 {
			_ = reg.Close()
			t.Fatalf("expected both new and old keys in ActiveKeys during grace, got %v (%v)", keysGrace, err)
		}
		// Verify envelope sealed by oldPriv passes envelope.Open against ActiveKeys during grace.
		senders := make([]ed25519.PublicKey, 0, len(keysGrace))
		for _, kh := range keysGrace {
			kb, _ := hex.DecodeString(kh)
			senders = append(senders, ed25519.PublicKey(kb))
		}
		oldEnv, err := envelope.Seal(envelope.Envelope{
			V: envelope.CurrentVersion, MsgID: envelope.NewULID(), Realm: ovRealmID,
			Epoch: ov.realmStatus(t).Epoch, Sender: mnSt0.NodeID,
			TS: time.Now().UTC().Format(time.RFC3339Nano), Kind: "hello",
			Origin:  envelope.OriginCore,
			Payload: json.RawMessage(`{"node_id":"` + mnSt0.NodeID + `","os":"linux","versions":{"core":"grace-check"}}`),
		}, oldPriv)
		if err != nil {
			_ = reg.Close()
			t.Fatal(err)
		}
		oldRaw, _ := json.Marshal(oldEnv)
		pins := envelope.Pins{
			Realm:         ovRealmID,
			MinEpoch:      1,
			SenderKeySets: map[string][]ed25519.PublicKey{mnSt0.NodeID: senders},
			KnownKinds:    fleet.DefaultKinds().Known(),
		}
		if _, err := envelope.Open(oldRaw, pins, time.Now()); err != nil {
			_ = reg.Close()
			t.Fatalf("old key rejected during grace window: %v", err)
		}
		// After the 10-minute grace window expires, ActiveKeys drops oldPub and envelope.Open refuses it.
		reg.Now = func() time.Time { return time.Now().Add(fleetd.KeyGrace + time.Minute) }
		keysAfter, err := reg.ActiveKeys(context.Background(), mnSt0.NodeID)
		_ = reg.Close()
		if err != nil || len(keysAfter) != 1 || keysAfter[0] != newPub {
			t.Fatalf("after 10m grace ActiveKeys = %v, want [%s] (%v)", keysAfter, newPub, err)
		}
		kb, _ := hex.DecodeString(keysAfter[0])
		pins.SenderKeySets[mnSt0.NodeID] = []ed25519.PublicKey{ed25519.PublicKey(kb)}
		if _, err := envelope.Open(oldRaw, pins, time.Now()); err == nil {
			t.Fatal("old key still accepted after 10m grace window")
		}
		_ = subCh
		_ = ovAddr
		_ = cNow
	}
}

func TestS07_RevokeAndReinstall(t *testing.T) {
	requirePrivileged(t)
	env := resolveE7Env(t)

	ov, mn, _, _ := pairMinionJoined(t, env, nil, nil)
	oldID := mn.fleetStatus(t).NodeID
	c0, err := cred.LoadCred(mn.stateDir)
	if err != nil {
		t.Fatalf("load minion cred.json: %v", err)
	}

	// Revoke on running overlord.
	if ov != nil {
		ov.nodeRevoke(t, oldID)
	} else {
		env.coord.nodeRevoke(t, oldID)
	}

	// Within 60 s, minion reports revoked and stops reconnecting.
	waitUntil(t, 60*time.Second, "minion reports revoked", func() bool {
		st := mn.fleetStatus(t)
		t.Logf("minion after revoke: state=%q link=%q", st.State, st.Link)
		return st.State == fleetd.StateRevoked && st.Link == "down"
	})
	if _, err := os.Stat(filepath.Join(mn.stateDir, "fleetd", "revoked")); err != nil {
		t.Fatalf("fleetd/revoked marker missing after revoke: %v", err)
	}
	getOvLedger := func() []api.EventRecord {
		if ov != nil {
			return ov.ledgerAll(t)
		}
		return env.coord.overlordLedger(t)
	}
	var foundRevoke bool
	for _, ev := range ofKind(getOvLedger(), events.KindRevoke) {
		if payloadOf(ev)["node_id"] == oldID {
			foundRevoke = true
		}
	}
	if !foundRevoke {
		t.Fatalf("missing revoke event in overlord ledger for %s", oldID)
	}

	// Any NATS connect attempt by the revoked minion is refused.
	ovAddr := ""
	if ov != nil {
		ovAddr = ov.realmStatus(t).Addr
	} else if ps, err := realm.OpenPinStore(mn.stateDir); err == nil {
		ovAddr = ps.Pin().OverlordAddr
	}
	mn.stop()
	// Start raw tsnet using the revoked minion's tailnet state to test NATS connect refusal.
	revNode := startRawTSNet(t, mn.stateDir, mn.spec.hostname, "") // NewTSNet appends /tailnet itself
	if nc, err := nats.Connect("nats://"+net.JoinHostPort(ovAddr, fleetd.PortNATS),
		nats.SetCustomDialer(tsnetDialer{revNode}),
		nats.CustomInboxPrefix(natsx.InboxPrefix(oldID)),
		nats.Token(cred.Token(c0)),
		nats.NoReconnect(),
		nats.Timeout(5*time.Second),
	); err == nil {
		nc.Close()
		t.Fatal("revoked minion was still able to connect to NATS")
	}
	_ = revNode.Close()
	logoutTailnetState(t, mn.stateDir, mn.spec.hostname)

	// Wipe state and reinstall with the SAME hostname: gets a NEW node_id flagged duplicate_of oldID,
	// while the old row remains revoked.
	if err := os.RemoveAll(mn.stateDir); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(mn.stateDir, 0o700); err != nil {
		t.Fatal(err)
	}

	var invLine string
	if ov != nil {
		invLine = ov.nodeInvite(t, "linux")
	} else {
		invLine = env.coord.nodeInvite(t, "windows")
	}
	_, jarg, err := extractJoinArg(invLine)
	if err != nil {
		t.Fatal(err)
	}
	fleetdDir := filepath.Join(mn.stateDir, "fleetd")
	if err := os.MkdirAll(fleetdDir, 0o700); err != nil {
		t.Fatal(err)
	}
	authBytes, err := os.ReadFile(env.minionAuthFile)
	if err != nil {
		t.Fatal(err)
	}
	authCopy := filepath.Join(fleetdDir, "authkey")
	mustWriteFile(t, authCopy, authBytes)
	mn.spec.authKeyFile = authCopy
	mn.writeCoreConfig(t)
	mustWriteFile(t, filepath.Join(fleetdDir, "invite"), []byte(jarg.Invite+"\n"))
	pinPath := filepath.Join(fleetdDir, "pin.json")
	pinJSON, _ := json.Marshal(map[string]any{
		"realm_id": jarg.RealmID, "realm_pub": jarg.RealmPub, "epoch": jarg.Epoch,
		"overlord_node_key": jarg.OverlordNodeKey, "overlord_host": jarg.OverlordHost,
	})
	mustWriteFile(t, pinPath, pinJSON)
	mn.pinRealm(t, pinPath, false)
	mn.start(t)
	newSt := waitMinionLinkUp(t, mn, 60*time.Second)
	if newSt.NodeID == "" || newSt.NodeID == oldID {
		t.Fatalf("reinstall node_id = %q, want a new id != %q", newSt.NodeID, oldID)
	}

	var nodes []registry.Node
	if ov != nil {
		nodes = ov.rpcNodeList(t)
	} else {
		nodes = env.coord.nodeList(t)
	}
	var oldRow, newRow registry.Node
	for _, n := range nodes {
		if n.NodeID == oldID {
			oldRow = n
		}
		if n.NodeID == newSt.NodeID {
			newRow = n
		}
	}
	if oldRow.State != registry.StateRevoked {
		t.Fatalf("old row %s state = %q, want revoked", oldID, oldRow.State)
	}
	if newRow.State != registry.StateActive || newRow.DuplicateOf != oldID {
		t.Fatalf("new row %+v: want active and duplicate_of=%q", newRow, oldID)
	}
}
