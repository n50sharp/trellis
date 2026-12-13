package realm

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/vault"
)

func TestCreateOnceTenRestartsSameIdentity(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	l := testLedger(t)

	first, err := CreateOnce(ctx, dir, "n_overlord", l)
	if err != nil {
		t.Fatalf("CreateOnce: %v", err)
	}
	if !strings.HasPrefix(first.RealmID(), "r_") || len(first.RealmID()) != 28 || !envelope.IsValidULID(first.RealmID()[2:]) {
		t.Fatalf("realm id %q is not r_ + ULID", first.RealmID())
	}
	if first.Epoch() != 1 {
		t.Fatalf("first epoch = %d, want 1", first.Epoch())
	}
	for i := 0; i < 10; i++ {
		id, err := CreateOnce(ctx, dir, "n_overlord", l)
		if err != nil {
			t.Fatalf("restart %d: %v", i, err)
		}
		if id.RealmID() != first.RealmID() || !id.PublicKey().Equal(first.PublicKey()) || id.Epoch() != 1 {
			t.Fatalf("restart %d changed identity: %s %x %d", i, id.RealmID(), id.PublicKey(), id.Epoch())
		}
	}
	evs := eventsOf(t, l, "realm_created")
	if len(evs) != 1 {
		t.Fatalf("realm_created events = %d, want 1", len(evs))
	}
	if evs[0]["realm_id"] != first.RealmID() || evs[0]["epoch"].(float64) != 1 || evs[0]["pubkey_fp"] != first.Fingerprint() || evs[0]["node_id"] != "n_overlord" {
		t.Fatalf("realm_created payload = %v", evs[0])
	}

	keyPath := filepath.Join(dir, Dir, RealmKeyFile)
	raw, err := os.ReadFile(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(strings.TrimSpace(string(raw))) != 2*ed25519.SeedSize {
		t.Fatalf("key file is not a hex seed: %d bytes", len(raw))
	}
	if runtime.GOOS != "windows" {
		st, _ := os.Stat(keyPath)
		if st.Mode().Perm() != 0o600 {
			t.Fatalf("key file mode = %v, want 0600", st.Mode().Perm())
		}
	}
}

func TestCreateOnceConcurrent(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	l := testLedger(t)
	// vault.Open serializes on its lock; create the vault first so the goroutines race only on realm files.
	if _, err := vault.Open(dir); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	ids := make([]string, 8)
	errsOut := make([]error, 8)
	for i := range ids {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			id, err := CreateOnce(ctx, dir, "n_overlord", l)
			errsOut[i] = err
			if err == nil {
				ids[i] = id.RealmID() + "/" + id.Fingerprint()
			}
		}(i)
	}
	wg.Wait()
	for i := range ids {
		if errsOut[i] != nil {
			t.Fatalf("goroutine %d: %v", i, errsOut[i])
		}
		if ids[i] != ids[0] {
			t.Fatalf("goroutine %d got %s, want %s", i, ids[i], ids[0])
		}
	}
}

func TestLoadIdentityMissing(t *testing.T) {
	if _, err := LoadIdentity(t.TempDir()); errCode(err) != errs.E_NOT_FOUND {
		t.Fatalf("LoadIdentity on empty state: %v", err)
	}
}

func TestBumpPersistsAtomically(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	id, err := CreateOnce(ctx, dir, "n_overlord", testLedger(t))
	if err != nil {
		t.Fatal(err)
	}
	for want := int64(2); want <= 4; want++ {
		got, err := id.Bump()
		if err != nil || got != want {
			t.Fatalf("Bump = %d, %v; want %d", got, err, want)
		}
	}
	again, err := LoadIdentity(dir)
	if err != nil {
		t.Fatal(err)
	}
	if again.Epoch() != 4 || again.RealmID() != id.RealmID() {
		t.Fatalf("reloaded epoch = %d, want 4", again.Epoch())
	}
	entries, _ := os.ReadDir(filepath.Join(dir, Dir))
	for _, e := range entries {
		if strings.Contains(e.Name(), ".tmp-") {
			t.Fatalf("temp file left behind: %s", e.Name())
		}
	}
}

func TestSealerSignsWithRealmAndEpoch(t *testing.T) {
	ctx := context.Background()
	id, err := CreateOnce(ctx, t.TempDir(), "n_overlord", testLedger(t))
	if err != nil {
		t.Fatal(err)
	}
	seal := id.Sealer()
	env, err := seal(envelope.Envelope{Kind: "realm.announce", Payload: json.RawMessage(`{"epoch":1}`)})
	if err != nil {
		t.Fatalf("seal: %v", err)
	}
	if env.Realm != id.RealmID() || env.Epoch != 1 || env.Sender != id.SenderID() || env.Origin != envelope.OriginCore || env.V != 1 || env.MsgID == "" || env.TS == "" {
		t.Fatalf("sealed envelope fields: %+v", env)
	}
	raw, _ := json.Marshal(env)
	pins := envelope.Pins{
		Realm: id.RealmID(), MinEpoch: 1,
		Senders:    map[string]ed25519.PublicKey{id.SenderID(): id.PublicKey()},
		KnownKinds: envelope.DefaultKnownKinds(), PrivilegedKinds: envelope.DefaultPrivilegedKinds(),
	}
	if _, err := envelope.Open(raw, pins, time.Now()); err != nil {
		t.Fatalf("Open sealed envelope: %v", err)
	}

	// After a bump the sealer uses the new epoch.
	if _, err := id.Bump(); err != nil {
		t.Fatal(err)
	}
	env2, err := seal(envelope.Envelope{Kind: "realm.announce"})
	if err != nil || env2.Epoch != 2 {
		t.Fatalf("sealer after bump: epoch %d, %v", env2.Epoch, err)
	}
}
