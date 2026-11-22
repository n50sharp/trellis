package realm

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

func overlordIdentity(t *testing.T) *Identity {
	t.Helper()
	id, err := CreateOnce(context.Background(), t.TempDir(), "n_overlord", testLedger(t))
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func exportInstall(t *testing.T, id *Identity) (*PinStore, string) {
	t.Helper()
	file := filepath.Join(t.TempDir(), "pin.json")
	if err := Export(file, id, "nodekey:overlord", "100.64.0.1:4222", "trellis-overlord-box"); err != nil {
		t.Fatalf("Export: %v", err)
	}
	minion := t.TempDir()
	ps, err := Install(minion, file, false)
	if err != nil {
		t.Fatalf("Install: %v", err)
	}
	return ps, minion
}

func TestExportInstallRoundTrip(t *testing.T) {
	id := overlordIdentity(t)
	ps, minion := exportInstall(t, id)
	p := ps.Pin()
	if p.RealmID != id.RealmID() || p.Epoch != 1 || p.OverlordNodeKey != "nodekey:overlord" || p.OverlordAddr != "100.64.0.1:4222" || p.OverlordHost != "trellis-overlord-box" {
		t.Fatalf("installed pin = %+v", p)
	}
	pub, err := p.PublicKey()
	if err != nil || !pub.Equal(id.PublicKey()) {
		t.Fatalf("pin public key mismatch: %v", err)
	}
	again, err := OpenPinStore(minion)
	if err != nil {
		t.Fatalf("OpenPinStore: %v", err)
	}
	if again.Pin() != p || again.Highest() != 1 {
		t.Fatalf("reopened pin = %+v highest %d", again.Pin(), again.Highest())
	}
}

func TestOpenPinStoreMissing(t *testing.T) {
	if _, err := OpenPinStore(t.TempDir()); errCode(err) != errs.ENotFound {
		t.Fatalf("got %v, want E_NOT_FOUND", err)
	}
}

func TestInstallRejectsBadPin(t *testing.T) {
	dir := t.TempDir()
	cases := map[string]string{
		"not json":   `{`,
		"no realm":   `{"realm_pub":"` + string(make([]byte, 0)) + `","epoch":1}`,
		"bad pub":    `{"realm_id":"r_X","realm_pub":"zz","epoch":1,"overlord_node_key":"k"}`,
		"zero epoch": `{"realm_id":"r_X","realm_pub":"` + hex64() + `","epoch":0,"overlord_node_key":"k"}`,
		"no node":    `{"realm_id":"r_X","realm_pub":"` + hex64() + `","epoch":1}`,
		"extra":      `{"realm_id":"r_X","realm_pub":"` + hex64() + `","epoch":1,"overlord_node_key":"k","x":1}`,
	}
	for name, body := range cases {
		f := filepath.Join(dir, "p.json")
		if err := os.WriteFile(f, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := Install(t.TempDir(), f, false); errCode(err) != errs.EBadRequest {
			t.Errorf("%s: got %v, want E_BAD_REQUEST", name, err)
		}
	}
}

func hex64() string {
	b := make([]byte, 64)
	for i := range b {
		b[i] = 'a'
	}
	return string(b)
}

func TestInstallForeignRealmNeedsForce(t *testing.T) {
	ps, minion := exportInstall(t, overlordIdentity(t))
	if _, err := ps.Observe(5); err != nil {
		t.Fatal(err)
	}
	other := overlordIdentity(t)
	f := filepath.Join(t.TempDir(), "other.json")
	if err := Export(f, other, "nodekey:other", "", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(minion, f, false); errCode(err) != errs.EConflict {
		t.Fatalf("foreign realm install without force: %v", err)
	}
	ps2, err := Install(minion, f, true)
	if err != nil {
		t.Fatalf("forced install: %v", err)
	}
	if ps2.Pin().RealmID != other.RealmID() || ps2.Highest() != 1 {
		t.Fatalf("forced install: %+v highest %d", ps2.Pin(), ps2.Highest())
	}
}

func TestReinstallSameRealmKeepsHighest(t *testing.T) {
	id := overlordIdentity(t)
	ps, minion := exportInstall(t, id)
	if _, err := ps.Observe(7); err != nil {
		t.Fatal(err)
	}
	f := filepath.Join(t.TempDir(), "pin.json")
	if err := Export(f, id, "nodekey:overlord2", "100.64.0.9:4222", "h2"); err != nil {
		t.Fatal(err)
	}
	ps2, err := Install(minion, f, false)
	if err != nil {
		t.Fatal(err)
	}
	if ps2.Highest() != 7 || ps2.Pin().OverlordNodeKey != "nodekey:overlord2" {
		t.Fatalf("reinstall: highest %d pin %+v", ps2.Highest(), ps2.Pin())
	}
}

func TestObserveNeverLowersAndPersists(t *testing.T) {
	ps, minion := exportInstall(t, overlordIdentity(t))
	for _, tc := range []struct{ in, want int64 }{{3, 3}, {2, 3}, {3, 3}, {9, 9}, {1, 9}} {
		got, err := ps.Observe(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("Observe(%d) = %d, %v; want %d", tc.in, got, err, tc.want)
		}
	}
	again, err := OpenPinStore(minion)
	if err != nil {
		t.Fatal(err)
	}
	if again.Highest() != 9 {
		t.Fatalf("highest after restart = %d, want 9", again.Highest())
	}
	if again.Pins().MinEpoch != 9 {
		t.Fatalf("Pins().MinEpoch = %d, want 9", again.Pins().MinEpoch)
	}
}

func TestUpdateOverlordCache(t *testing.T) {
	ps, minion := exportInstall(t, overlordIdentity(t))
	if err := ps.UpdateOverlord("nodekey:new", "100.64.0.7:4222", "h7"); err != nil {
		t.Fatal(err)
	}
	again, _ := OpenPinStore(minion)
	p := again.Pin()
	if p.OverlordNodeKey != "nodekey:new" || p.OverlordAddr != "100.64.0.7:4222" || p.OverlordHost != "h7" {
		t.Fatalf("cache not persisted: %+v", p)
	}
}

func TestFenceAndOpen(t *testing.T) {
	id := overlordIdentity(t)
	ps, _ := exportInstall(t, id)
	seal := id.Sealer()

	good, err := seal(envelope.Envelope{Kind: "realm.announce"})
	if err != nil {
		t.Fatal(err)
	}
	if r := ps.Fence(good); r != "" {
		t.Fatalf("Fence(good) = %q", r)
	}
	raw, _ := json.Marshal(good)
	if _, err := envelope.Open(raw, ps.Pins(), time.Now()); err != nil {
		t.Fatalf("Open with Pins(): %v", err)
	}

	// Foreign realm: another overlord's sealer.
	foreign, _ := overlordIdentity(t).Sealer()(envelope.Envelope{Kind: "realm.announce"})
	if r := ps.Fence(foreign); r != ReasonForeignRealm {
		t.Fatalf("Fence(foreign) = %q", r)
	}
	rawF, _ := json.Marshal(foreign)
	_, err = envelope.Open(rawF, ps.Pins(), time.Now())
	if r := ReasonFromOpenErr(err); r != ReasonForeignRealm {
		t.Fatalf("ReasonFromOpenErr(foreign) = %q (%v)", r, err)
	}

	// Stale epoch: the minion has seen epoch 3, an old epoch-1 message is replayed.
	if _, err := ps.Observe(3); err != nil {
		t.Fatal(err)
	}
	if r := ps.Fence(good); r != ReasonStaleEpoch {
		t.Fatalf("Fence(stale) = %q", r)
	}
	_, err = envelope.Open(raw, ps.Pins(), time.Now())
	if r := ReasonFromOpenErr(err); r != ReasonStaleEpoch {
		t.Fatalf("ReasonFromOpenErr(stale) = %q (%v)", r, err)
	}

	// Tampered signature.
	bad := good
	bad.Epoch = 3
	rawB, _ := json.Marshal(bad)
	_, err = envelope.Open(rawB, ps.Pins(), time.Now())
	if r := ReasonFromOpenErr(err); r != ReasonBadSignature {
		t.Fatalf("ReasonFromOpenErr(bad sig) = %q (%v)", r, err)
	}
	if ReasonFromOpenErr(nil) != "" {
		t.Fatal("nil error must map to no reason")
	}
}

func TestPeerRejectedEvent(t *testing.T) {
	ctx := context.Background()
	l := testLedger(t)
	id := overlordIdentity(t)
	env, _ := id.Sealer()(envelope.Envelope{Kind: "realm.announce"})
	ev, err := PeerRejectedEvent(ReasonStaleEpoch, env, "100.64.0.2:4222", "epoch 1 < 3")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := l.Append(ctx, []ledger.Event{ev}); err != nil {
		t.Fatalf("append peer_rejected: %v", err)
	}
	evs := eventsOf(t, l, "peer_rejected")
	if len(evs) != 1 || evs[0]["reason"] != "stale_epoch" || evs[0]["msg_id"] != env.MsgID || evs[0]["realm_id"] != id.RealmID() || evs[0]["peer_addr"] != "100.64.0.2:4222" {
		t.Fatalf("peer_rejected = %v", evs)
	}
}
