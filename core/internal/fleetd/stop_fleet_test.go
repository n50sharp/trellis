package fleetd

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/supervisor"
)

type failPubTransport struct {
	fleet.Transport
	failSubstr string
	err        error
}

func (f *failPubTransport) Publish(subject string, data []byte, msgID string) error {
	if strings.Contains(subject, f.failSubstr) {
		return f.err
	}
	return f.Transport.Publish(subject, data, msgID)
}

type memMinion struct {
	id       string
	host     string
	rt       *Runtime
	stop     *stop.Store
	launcher *supervisor.Launcher
}

type memStopRig struct {
	hub     *fleet.MemHub
	reg     *registry.Registry
	ov      *Runtime
	ovStop  *stop.Store
	minions []*memMinion
}

func newMemStopRig(t *testing.T, wrapOv func(fleet.Transport, []*memMinion) fleet.Transport) *memStopRig {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	led, err := ledger.Open(filepath.Join(dir, "ov-ledger.db"), "n-ov")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = led.Close() })
	ovStop, err := stop.NewStore(stop.Config{StateDir: dir, Ledger: led})
	if err != nil {
		t.Fatal(err)
	}
	ident, err := realm.CreateOnce(ctx, dir, "n-ov", led)
	if err != nil {
		t.Fatal(err)
	}
	ovRealm := realm.NewOverlord(ident, led)
	if _, err := ovRealm.Start(ctx, false); err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reg.Close() })

	pinFile := filepath.Join(t.TempDir(), "pin.json")
	if err := realm.Export(pinFile, ident, "nodekey:ov", "100.64.0.1", "trellis-overlord-o"); err != nil {
		t.Fatal(err)
	}

	hub := fleet.NewMemHub()
	pins := func() envelope.Pins {
		return defaultPins(envelope.Pins{
			Realm:   ident.RealmID(),
			Senders: map[string]ed25519.PublicKey{ident.SenderID(): ident.PublicKey()},
		})
	}

	var minions []*memMinion
	for _, host := range []string{"alpha", "beta"} {
		mDir := t.TempDir()
		mLed, err := ledger.Open(filepath.Join(mDir, "ledger.db"), "n-"+host)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = mLed.Close() })
		mStop, err := stop.NewStore(stop.Config{StateDir: mDir, Ledger: mLed})
		if err != nil {
			t.Fatal(err)
		}
		mPub, mPriv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		node, err := reg.Add(ctx, "nodekey:"+host, hex.EncodeToString(mPub), host, "linux")
		if err != nil {
			t.Fatal(err)
		}
		ps, err := realm.Install(mDir, pinFile, false)
		if err != nil {
			t.Fatal(err)
		}
		mLink, err := fleet.NewLink(fleet.Config{
			Transport: hub.Client(node.NodeID), Sealer: fleet.KeySealer(mPriv), NodeID: node.NodeID,
			Realm: ident.RealmID(), Epoch: ident.Epoch, Pins: pins,
		})
		if err != nil {
			t.Fatal(err)
		}
		mRT := &Runtime{
			cfg:      Config{Role: realm.RoleMinion, StateDir: mDir, Ledger: mLed, Stop: mStop, Logf: t.Logf},
			handlers: map[string]fleet.KindHandler{},
			subs:     map[int]chan Delivery{},
		}
		mRT.linkp.Store(mLink)
		mRT.pins.Store(ps)
		mRT.selfID.Store(node.NodeID)
		sc := append([]string(nil), DefaultScopes...)
		mRT.mnx.scopes.Store(&sc)
		mRT.minionHandlers()
		if err := mRT.attach(mLink, mRT.minionGate); err != nil {
			t.Fatal(err)
		}
		sub, err := mLink.Listen("trellis.v1.m." + node.NodeID + ".cmd.>")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = sub.Unsubscribe() })

		l := supervisor.NewLauncher()
		l.Gate = mStop.Guard
		minions = append(minions, &memMinion{id: node.NodeID, host: host, rt: mRT, stop: mStop, launcher: l})
	}

	ovTr := hub.Client(ident.SenderID())
	if wrapOv != nil {
		ovTr = wrapOv(ovTr, minions)
	}
	ovLink, err := fleet.NewLink(fleet.Config{
		Transport: ovTr, Sealer: sealFunc(ident.Sealer()), NodeID: ident.SenderID(),
		Realm: ident.RealmID(), Epoch: ident.Epoch, Pins: pins,
	})
	if err != nil {
		t.Fatal(err)
	}
	ov := &Runtime{
		cfg:   Config{Role: realm.RoleOverlord, StateDir: dir, Ledger: led, Stop: ovStop, Logf: t.Logf},
		ident: ident,
		ov:    ovRealm,
		reg:   reg,
		subs:  map[int]chan Delivery{},
	}
	ov.linkp.Store(ovLink)
	t.Cleanup(func() { fleetStops.Delete(ov) })

	return &memStopRig{hub: hub, reg: reg, ov: ov, ovStop: ovStop, minions: minions}
}

func assertLaunchGated(t *testing.T, l *supervisor.Launcher, wantStopped bool) {
	t.Helper()
	_, err := l.Launch(context.Background(), supervisor.Spec{
		Principal: "agent:test", Kind: supervisor.KindAgent, OSUser: "nobody", Exe: "/bin/true",
	})
	if wantStopped {
		var e *errs.Error
		if !errors.As(err, &e) || e.Code != errs.E_STOPPED {
			t.Fatalf("Launch = %v, want %s", err, errs.E_STOPPED)
		}
		return
	}
	if l.Gate != nil && l.Gate() != nil {
		t.Fatalf("Gate() = %v, want nil when resumed", l.Gate())
	}
}

func TestStopFleetSetAndClear(t *testing.T) {
	ctx := context.Background()
	rig := newMemStopRig(t, nil)

	// Inactive (revoked) node must not be included in the fan-out.
	rPub, _, _ := ed25519.GenerateKey(rand.Reader)
	rev, err := rig.reg.Add(ctx, "nodekey:gamma", hex.EncodeToString(rPub), "gamma", "linux")
	if err != nil {
		t.Fatal(err)
	}
	if err := rig.reg.SetState(ctx, rev.NodeID, registry.StateRevoked, "test"); err != nil {
		t.Fatal(err)
	}

	// Pause (killInflight=false -> node.pause).
	if err := rig.ov.StopFleet(ctx, "human:cheng@example.com", true, false); err != nil {
		t.Fatalf("StopFleet(pause): %v", err)
	}
	if st, err := rig.ovStop.Status(); err != nil || !st.Local || st.KillInflight || st.By != "human:cheng@example.com" {
		t.Fatalf("overlord stop = %+v, err=%v", st, err)
	}
	for _, m := range rig.minions {
		st, err := m.stop.Status()
		if err != nil || !st.Local || st.KillInflight || st.By != "overlord" {
			t.Fatalf("minion %s pause stop = %+v, err=%v", m.host, st, err)
		}
		assertLaunchGated(t, m.launcher, true)
	}

	// Kill (killInflight=true -> node.kill).
	if err := rig.ov.StopFleet(ctx, "human:cheng@example.com", true, true); err != nil {
		t.Fatalf("StopFleet(kill): %v", err)
	}
	for _, m := range rig.minions {
		st, err := m.stop.Status()
		if err != nil || !st.Local || !st.KillInflight || st.By != "overlord" {
			t.Fatalf("minion %s kill stop = %+v, err=%v", m.host, st, err)
		}
	}
	fs := rig.ov.fleetStopStatus()
	if !fs.Stopped || !fs.KillInflight || !fs.Local || fs.By != "human:cheng@example.com" || fs.At == "" || len(fs.Nodes) != 2 {
		t.Fatalf("fleetStopStatus = %+v", fs)
	}

	// Resume (set=false -> node.resume).
	if err := rig.ov.StopFleet(ctx, "human:cheng@example.com", false, false); err != nil {
		t.Fatalf("StopFleet(resume): %v", err)
	}
	if st, err := rig.ovStop.Status(); err != nil || st.Local {
		t.Fatalf("overlord stop after resume = %+v, err=%v", st, err)
	}
	for _, m := range rig.minions {
		st, err := m.stop.Status()
		if err != nil || st.Local {
			t.Fatalf("minion %s after resume = %+v, err=%v", m.host, st, err)
		}
		assertLaunchGated(t, m.launcher, false)
	}
	fs = rig.ov.fleetStopStatus()
	if fs.Stopped || fs.KillInflight || fs.Local || fs.By != "" || fs.At != "" || len(fs.Nodes) != 2 {
		t.Fatalf("fleetStopStatus after resume = %+v", fs)
	}
}

func TestStopFleetOfflineJoinsErrorsAndDoesNotStopEarly(t *testing.T) {
	ctx := context.Background()
	var offlineID string
	rig := newMemStopRig(t, func(tr fleet.Transport, minions []*memMinion) fleet.Transport {
		offlineID = minions[0].id
		return &failPubTransport{Transport: tr, failSubstr: offlineID, err: errors.New("minion offline")}
	})

	err := rig.ov.StopFleet(ctx, "admin", true, true)
	if err == nil || !strings.Contains(err.Error(), offlineID) || !strings.Contains(err.Error(), "minion offline") {
		t.Fatalf("StopFleet err = %v, want offline error for %s", err, offlineID)
	}
	// Second minion must still receive node.kill even though the first failed.
	if st, _ := rig.minions[0].stop.Status(); st.Local {
		t.Fatalf("offline minion %s unexpectedly stopped: %+v", rig.minions[0].host, st)
	}
	if st, _ := rig.minions[1].stop.Status(); !st.Local || !st.KillInflight {
		t.Fatalf("online minion %s not stopped: %+v", rig.minions[1].host, st)
	}

	// Unconfigured runtime refuses StopFleet cleanly.
	if err := (&Runtime{}).StopFleet(ctx, "admin", true, true); err == nil {
		t.Fatal("expected error on unconfigured Runtime")
	}
}
