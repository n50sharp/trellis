package release

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/testkit"
)

type fakeClock struct {
	now time.Time
}

func (c *fakeClock) Now() time.Time { return c.now }

func (c *fakeClock) Advance(d time.Duration) { c.now = c.now.Add(d) }

func mustKeyPair(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	return pub, priv
}

func openTestLedger(t *testing.T, dir string) *ledger.Writer {
	t.Helper()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test-node")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return w
}

func buildSignedBundle(t *testing.T, dir, version string, files map[string]string, keyID string, priv ed25519.PrivateKey, now time.Time) (string, []byte) {
	t.Helper()
	bundleDir := filepath.Join(dir, "bundle-"+version)
	if err := os.MkdirAll(bundleDir, 0o755); err != nil {
		t.Fatalf("MkdirAll bundleDir: %v", err)
	}

	paths := make([]string, 0, len(files))
	for p := range files {
		paths = append(paths, p)
	}
	sort.Strings(paths)

	var manifestFiles []ManifestFile
	for _, rel := range paths {
		content := []byte(files[rel])
		dst := filepath.Join(bundleDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			t.Fatalf("MkdirAll %s: %v", dst, err)
		}
		if err := os.WriteFile(dst, content, 0o644); err != nil {
			t.Fatalf("WriteFile %s: %v", dst, err)
		}
		sum := sha256.Sum256(content)
		manifestFiles = append(manifestFiles, ManifestFile{
			Path:   rel,
			SHA256: "sha256:" + hex.EncodeToString(sum[:]),
			Size:   int64(len(content)),
		})
	}

	manifest := Manifest{
		V:       1,
		Kind:    "aux",
		Version: version,
		Files:   manifestFiles,
	}
	manifestBytes, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		t.Fatalf("Marshal manifest: %v", err)
	}
	if err := os.WriteFile(filepath.Join(bundleDir, ManifestFileName), manifestBytes, 0o644); err != nil {
		t.Fatalf("WriteFile manifest: %v", err)
	}

	sigMeta, err := envelope.SignArtifact(envelope.ArtifactSig{
		V:       1,
		Kind:    "aux",
		Name:    "trellis-aux",
		Version: version,
		Expires: now.Add(24 * time.Hour).UTC().Format(time.RFC3339),
	}, manifestBytes, keyID, priv)
	if err != nil {
		t.Fatalf("SignArtifact: %v", err)
	}
	sigBytes, err := json.Marshal(sigMeta)
	if err != nil {
		t.Fatalf("Marshal sig: %v", err)
	}
	return bundleDir, sigBytes
}

func readLedgerEvents(t *testing.T, w *ledger.Writer) []ledger.Event {
	t.Helper()
	return testkit.ReadLedgerEvents(t, w)
}

func TestStageVerifyCopyRehashAndActivateProbationPromoteLKG(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "root")
	pub, priv := mustKeyPair(t)
	clock := &fakeClock{now: time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)}
	w := openTestLedger(t, tmp)

	mgr, err := NewManager(Config{
		Root:        root,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "realm-key-2026",
		Now:         clock.Now,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// Layout check: <root>/auxiliary/{a,b} and state.json exist.
	for _, sub := range []string{filepath.Join("auxiliary", "a"), filepath.Join("auxiliary", "b")} {
		info, err := os.Stat(filepath.Join(root, sub))
		if err != nil || !info.IsDir() {
			t.Fatalf("expected dir %s: err=%v", sub, err)
		}
	}

	// Stage v0.1.0 into slot a.
	b1, sig1 := buildSignedBundle(t, tmp, "0.1.0", map[string]string{
		"dist/index.js": "console.log('aux v0.1.0');\n",
		"package.json":  `{"name":"trellis-aux","version":"0.1.0"}`,
	}, "realm-key-2026", priv, clock.Now())

	if err := mgr.Stage(b1, sig1); err != nil {
		t.Fatalf("Stage v0.1.0: %v", err)
	}

	st := mgr.Status()
	if st.Slots.A.Status != SlotStaged || st.Slots.A.Version != "0.1.0" || st.Slots.A.BundleHash == "" {
		t.Fatalf("unexpected slot A state after Stage: %+v", st.Slots.A)
	}
	if st.Current != "" || st.LKG != "" {
		t.Fatalf("expected empty current/lkg before Activate, got %+v", st)
	}

	// Verify copied files exist in <root>/auxiliary/a/.
	gotJS, err := os.ReadFile(filepath.Join(root, "auxiliary", "a", "dist", "index.js"))
	if err != nil || string(gotJS) != "console.log('aux v0.1.0');\n" {
		t.Fatalf("copied file mismatch: err=%v data=%q", err, gotJS)
	}

	// Activate v0.1.0 -> current='a', probation=10m.
	if err := mgr.Activate(); err != nil {
		t.Fatalf("Activate v0.1.0: %v", err)
	}
	ptr, err := os.ReadFile(filepath.Join(root, "auxiliary", "current"))
	if err != nil || strings.TrimSpace(string(ptr)) != "a" {
		t.Fatalf("current pointer = %q (err=%v), want 'a'", string(ptr), err)
	}
	st = mgr.Status()
	if st.Current != "a" || st.Slots.A.Status != SlotProbation || st.ProbationUntil == nil {
		t.Fatalf("unexpected state after Activate: %+v", st)
	}
	if gotDur := st.ProbationUntil.Sub(clock.Now()); gotDur != DefaultProbationDuration {
		t.Fatalf("probation duration = %v, want %v", gotDur, DefaultProbationDuration)
	}

	// Healthy before probation ends -> still in probation.
	clock.Advance(5 * time.Minute)
	if err := mgr.Healthy(); err != nil {
		t.Fatalf("Healthy mid-probation: %v", err)
	}
	st = mgr.Status()
	if st.LKG != "" || st.Slots.A.Status != SlotProbation {
		t.Fatalf("promoted prematurely at +5m: %+v", st)
	}

	// Healthy after probation ends -> promoted to LKG.
	clock.Advance(5 * time.Minute)
	if err := mgr.Healthy(); err != nil {
		t.Fatalf("Healthy after probation: %v", err)
	}
	st = mgr.Status()
	if st.LKG != "a" || st.Slots.A.Status != SlotActive || st.ProbationUntil != nil {
		t.Fatalf("expected slot a promoted to LKG: %+v", st)
	}

	// Idempotent Healthy() does not emit another event.
	if err := mgr.Healthy(); err != nil {
		t.Fatalf("Healthy idempotent: %v", err)
	}

	// Verify state.json on disk matches Status().
	diskState, err := ReadStatus(root)
	if err != nil {
		t.Fatalf("ReadStatus: %v", err)
	}
	if diskState.Current != "a" || diskState.LKG != "a" || diskState.Slots.A.Version != "0.1.0" {
		t.Fatalf("disk state.json mismatch: %+v", diskState)
	}

	// Verify ledger events: staged, activated, promoted_lkg.
	evs := testkit.ReadLedgerEvents(t, w)
	if len(evs) != 3 {
		t.Fatalf("got %d ledger events, want 3", len(evs))
	}
	wantKinds := []string{EventStaged, EventActivated, EventPromotedLKG}
	for i, wk := range wantKinds {
		if evs[i].Kind != wk {
			t.Fatalf("event[%d].Kind = %q, want %q", i, evs[i].Kind, wk)
		}
	}
}

func TestStageRejectsTamperedUnknownMissingAndDowngrade(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "root")
	pub, priv := mustKeyPair(t)
	_, wrongPriv := mustKeyPair(t)
	clock := &fakeClock{now: time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)}
	w := openTestLedger(t, tmp)

	mgr, err := NewManager(Config{
		Root:        root,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "realm-key-2026",
		Now:         clock.Now,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// 1. Tamper one file => Stage fails.
	bTamper, sigTamper := buildSignedBundle(t, filepath.Join(tmp, "t1"), "0.2.0", map[string]string{
		"dist/index.js": "console.log('clean');\n",
		"extra.txt":     "ok",
	}, "realm-key-2026", priv, clock.Now())
	if err := os.WriteFile(filepath.Join(bTamper, "dist", "index.js"), []byte("console.log('evil!');\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Stage(bTamper, sigTamper); err == nil {
		t.Fatal("expected Stage to fail on tampered file, got nil")
	}

	// 2. Wrong signing key => Stage fails with E_BAD_SIGNATURE.
	bWrongKey, sigWrongKey := buildSignedBundle(t, filepath.Join(tmp, "t2"), "0.2.0", map[string]string{
		"dist/index.js": "console.log('ok');\n",
	}, "realm-key-2026", wrongPriv, clock.Now())
	err = mgr.Stage(bWrongKey, sigWrongKey)
	if err == nil {
		t.Fatal("expected Stage to fail with wrong signing key")
	}
	var eErr *errs.Error
	if !errors.As(err, &eErr) || eErr.Code != errs.E_BAD_SIGNATURE {
		t.Fatalf("expected E_BAD_SIGNATURE, got %v", err)
	}

	// 3. Unknown file in bundleDir => Stage fails.
	bUnknown, sigUnknown := buildSignedBundle(t, filepath.Join(tmp, "t3"), "0.2.0", map[string]string{
		"dist/index.js": "console.log('ok');\n",
	}, "realm-key-2026", priv, clock.Now())
	if err := os.WriteFile(filepath.Join(bUnknown, "sneaky.js"), []byte("hack"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Stage(bUnknown, sigUnknown); err == nil {
		t.Fatal("expected Stage to fail on unknown file in bundleDir")
	}

	// 4. Missing file listed in manifest => Stage fails.
	bMissing, sigMissing := buildSignedBundle(t, filepath.Join(tmp, "t4"), "0.2.0", map[string]string{
		"dist/index.js": "console.log('ok');\n",
		"dist/sub.js":   "console.log('sub');\n",
	}, "realm-key-2026", priv, clock.Now())
	if err := os.Remove(filepath.Join(bMissing, "dist", "sub.js")); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Stage(bMissing, sigMissing); err == nil {
		t.Fatal("expected Stage to fail on missing file")
	}

	// 5. Symlink in bundleDir => Stage fails.
	bSym, sigSym := buildSignedBundle(t, filepath.Join(tmp, "t5"), "0.2.0", map[string]string{
		"dist/index.js": "console.log('ok');\n",
	}, "realm-key-2026", priv, clock.Now())
	if err := os.Symlink("/etc/passwd", filepath.Join(bSym, "link")); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Stage(bSym, sigSym); err == nil {
		t.Fatal("expected Stage to fail on symlink")
	}

	// No events should have been appended yet.
	if evs := testkit.ReadLedgerEvents(t, w); len(evs) != 0 {
		t.Fatalf("expected 0 ledger events after failed Stages, got %d", len(evs))
	}

	// 6. Stage and activate v0.2.0, promote to LKG, then verify only-up rejects <= 0.2.0.
	bGood, sigGood := buildSignedBundle(t, filepath.Join(tmp, "t6"), "0.2.0", map[string]string{
		"dist/index.js": "console.log('v0.2.0');\n",
	}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(bGood, sigGood); err != nil {
		t.Fatalf("Stage 0.2.0: %v", err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatalf("Activate 0.2.0: %v", err)
	}
	clock.Advance(10 * time.Minute)
	if err := mgr.Healthy(); err != nil {
		t.Fatalf("Healthy 0.2.0: %v", err)
	}

	// Equal version rejected.
	bEq, sigEq := buildSignedBundle(t, filepath.Join(tmp, "t7"), "0.2.0", map[string]string{
		"dist/index.js": "console.log('v0.2.0-copy');\n",
	}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(bEq, sigEq); err == nil {
		t.Fatal("expected Stage to reject equal version 0.2.0")
	}

	// Lower version rejected.
	bOld, sigOld := buildSignedBundle(t, filepath.Join(tmp, "t8"), "0.1.9", map[string]string{
		"dist/index.js": "console.log('v0.1.9');\n",
	}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(bOld, sigOld); err == nil {
		t.Fatal("expected Stage to reject lower version 0.1.9")
	}
}

func TestActivateThenFailedRollsBackToLKGInOneCallAndQuarantines(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "root")
	pub, priv := mustKeyPair(t)
	clock := &fakeClock{now: time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)}
	w := openTestLedger(t, tmp)

	mgr, err := NewManager(Config{
		Root:        root,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "realm-key-2026",
		Now:         clock.Now,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// Establish v0.1.0 as LKG in slot a.
	b1, sig1 := buildSignedBundle(t, filepath.Join(tmp, "v1"), "0.1.0", map[string]string{
		"app.js": "v0.1.0",
	}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b1, sig1); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	clock.Advance(10 * time.Minute)
	if err := mgr.Healthy(); err != nil {
		t.Fatal(err)
	}

	// Stage and activate v0.2.0 into slot b.
	b2, sig2 := buildSignedBundle(t, filepath.Join(tmp, "v2"), "0.2.0", map[string]string{
		"app.js": "v0.2.0-buggy",
	}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b2, sig2); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	ptr, err := os.ReadFile(filepath.Join(root, "auxiliary", "current"))
	if err != nil || strings.TrimSpace(string(ptr)) != "b" {
		t.Fatalf("current pointer = %q, want 'b'", string(ptr))
	}

	// Failed() during probation => pointer back to lkg ('a') in ONE call, slot b quarantined.
	start := time.Now()
	if err := mgr.Failed("supervisor crashloop"); err != nil {
		t.Fatalf("Failed: %v", err)
	}
	elapsed := time.Since(start)
	t.Logf("rollback elapsed: %v", elapsed)
	if elapsed >= 60*time.Second {
		t.Fatalf("rollback took %v, want well under 60s", elapsed)
	}
	if elapsed >= 5*time.Second {
		t.Fatalf("rollback took %v, expected < 5s", elapsed)
	}

	ptr, err = os.ReadFile(filepath.Join(root, "auxiliary", "current"))
	if err != nil || strings.TrimSpace(string(ptr)) != "a" {
		t.Fatalf("current pointer after Failed = %q, want 'a'", string(ptr))
	}

	st := mgr.Status()
	if st.Current != "a" || st.LKG != "a" || st.ProbationUntil != nil {
		t.Fatalf("unexpected state after Failed: %+v", st)
	}
	if st.Slots.B.Status != SlotQuarantined {
		t.Fatalf("slot B status = %q, want %q", st.Slots.B.Status, SlotQuarantined)
	}

	// Re-staging the exact quarantined bundle hash must fail.
	if err := mgr.Stage(b2, sig2); err == nil {
		t.Fatal("expected re-staging quarantined bundle to fail")
	}

	// Staging a fixed v0.2.1 into slot b succeeds.
	b3, sig3 := buildSignedBundle(t, filepath.Join(tmp, "v3"), "0.2.1", map[string]string{
		"app.js": "v0.2.1-fixed",
	}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b3, sig3); err != nil {
		t.Fatalf("Stage v0.2.1 after quarantine: %v", err)
	}

	evs := testkit.ReadLedgerEvents(t, w)
	var sawRolledBack, sawQuarantined bool
	for _, ev := range evs {
		if ev.Kind == EventRolledBack {
			sawRolledBack = true
		}
		if ev.Kind == EventQuarantined {
			sawQuarantined = true
		}
	}
	if !sawRolledBack || !sawQuarantined {
		t.Fatalf("missing rollback/quarantine events: rolled_back=%v quarantined=%v", sawRolledBack, sawQuarantined)
	}
}

func TestCrashBetweenWriteAndRenameLeavesValidPointer(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "root")
	pub, priv := mustKeyPair(t)
	clock := &fakeClock{now: time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)}
	w := openTestLedger(t, tmp)

	mgr, err := NewManager(Config{
		Root:        root,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "realm-key-2026",
		Now:         clock.Now,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	b1, sig1 := buildSignedBundle(t, filepath.Join(tmp, "v1"), "0.1.0", map[string]string{
		"app.js": "v0.1.0",
	}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b1, sig1); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	clock.Advance(10 * time.Minute)
	if err := mgr.Healthy(); err != nil {
		t.Fatal(err)
	}

	// Simulate crash between write of temp file and atomic rename:
	// leave stray temp files for both current and state.json with partial/different contents.
	auxDir := filepath.Join(root, "auxiliary")
	if err := os.WriteFile(filepath.Join(auxDir, ".current.tmp-crashed"), []byte("b"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(auxDir, ".state.json.tmp-crashed"), []byte(`{"current":"b",`), 0o644); err != nil {
		t.Fatal(err)
	}

	// Re-open Manager after simulated crash.
	mgr2, err := NewManager(Config{
		Root:        root,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "realm-key-2026",
		Now:         clock.Now,
	})
	if err != nil {
		t.Fatalf("NewManager after simulated crash: %v", err)
	}

	ptr, err := os.ReadFile(filepath.Join(auxDir, "current"))
	if err != nil || strings.TrimSpace(string(ptr)) != "a" {
		t.Fatalf("pointer corrupted after simulated crash: %q (err=%v)", string(ptr), err)
	}
	st := mgr2.Status()
	if st.Current != "a" || st.LKG != "a" {
		t.Fatalf("state corrupted after simulated crash: %+v", st)
	}
}

func TestManualRollbackAndQuarantine(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "root")
	pub, priv := mustKeyPair(t)
	clock := &fakeClock{now: time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)}
	w := openTestLedger(t, tmp)

	mgr, err := NewManager(Config{
		Root:        root,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "realm-key-2026",
		Now:         clock.Now,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// v0.1.0 -> LKG in a.
	b1, sig1 := buildSignedBundle(t, filepath.Join(tmp, "v1"), "0.1.0", map[string]string{"app.js": "1"}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b1, sig1); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	clock.Advance(10 * time.Minute)
	if err := mgr.Healthy(); err != nil {
		t.Fatal(err)
	}

	// Manual Rollback when current == lkg must fail.
	if err := mgr.Rollback(); err == nil {
		t.Fatal("expected Rollback to fail when current == lkg")
	}
	// Quarantining the sole active LKG slot must fail.
	if err := mgr.Quarantine("a"); err == nil {
		t.Fatal("expected Quarantine of sole active LKG slot to fail")
	}

	// Stage v0.2.0 into b, then Quarantine("b") before Activate.
	b2, sig2 := buildSignedBundle(t, filepath.Join(tmp, "v2"), "0.2.0", map[string]string{"app.js": "2"}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b2, sig2); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Quarantine("b"); err != nil {
		t.Fatalf("Quarantine(b): %v", err)
	}
	if mgr.Status().Slots.B.Status != SlotQuarantined {
		t.Fatalf("expected b quarantined, got %+v", mgr.Status().Slots.B)
	}
	if err := mgr.Activate(); err == nil {
		t.Fatal("expected Activate to fail when slot b is quarantined")
	}

	// Stage v0.3.0 into b, Activate, then manual Rollback()!
	b3, sig3 := buildSignedBundle(t, filepath.Join(tmp, "v3"), "0.3.0", map[string]string{"app.js": "3"}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b3, sig3); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Rollback(); err != nil {
		t.Fatalf("manual Rollback: %v", err)
	}
	st := mgr.Status()
	if st.Current != "a" || st.LKG != "a" || st.Slots.B.Status != SlotQuarantined {
		t.Fatalf("unexpected state after manual Rollback: %+v", st)
	}
}

func TestEventsSchemaHasReleaseKinds(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "schema", "v1", "events.json"))
	if err != nil {
		t.Fatalf("read schema/v1/events.json: %v", err)
	}
	var doc struct {
		Enum  []string                   `json:"enum"`
		Kinds map[string]json.RawMessage `json:"kinds"`
		Defs  struct {
			EventKind struct {
				Enum []string `json:"enum"`
			} `json:"EventKind"`
		} `json:"$defs"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("unmarshal events.json: %v", err)
	}
	want := []string{EventStaged, EventActivated, EventRolledBack, EventQuarantined, EventPromotedLKG}
	for _, k := range want {
		if _, ok := doc.Kinds[k]; !ok {
			t.Errorf("schema/v1/events.json kinds missing %q", k)
		}
		foundEnum := false
		for _, e := range doc.Enum {
			if e == k {
				foundEnum = true
				break
			}
		}
		if !foundEnum {
			t.Errorf("schema/v1/events.json enum missing %q", k)
		}
		foundDef := false
		for _, e := range doc.Defs.EventKind.Enum {
			if e == k {
				foundDef = true
				break
			}
		}
		if !foundDef {
			t.Errorf("schema/v1/events.json $defs.EventKind.enum missing %q", k)
		}
	}
}

func TestEdgeCasesProbationLockExpiryAndQuarantineActiveProbation(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "root")
	pub, priv := mustKeyPair(t)
	clock := &fakeClock{now: time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)}
	w := openTestLedger(t, tmp)

	// PinnedKey without explicit PinnedKeyID.
	mgr, err := NewManager(Config{
		Root:      root,
		Ledger:    w,
		PinnedKey: pub,
		Now:       clock.Now,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// Failed when not in probation returns error.
	if err := mgr.Failed("crashloop"); err == nil {
		t.Fatal("expected Failed outside probation to fail")
	}

	// Expired signature rejected.
	bExp, sigExp := buildSignedBundle(t, filepath.Join(tmp, "exp"), "0.1.0", map[string]string{"app.js": "1"}, "realm-key-2026", priv, clock.Now().Add(-48*time.Hour))
	if err := mgr.Stage(bExp, sigExp); err == nil {
		t.Fatal("expected expired signature to be rejected")
	}

	// Establish v0.1.0 as LKG in slot a.
	b1, sig1 := buildSignedBundle(t, filepath.Join(tmp, "v1"), "0.1.0", map[string]string{"app.js": "1"}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b1, sig1); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	clock.Advance(10 * time.Minute)
	if err := mgr.Healthy(); err != nil {
		t.Fatal(err)
	}

	// Stage and activate v0.2.0 into slot b (now in probation).
	b2, sig2 := buildSignedBundle(t, filepath.Join(tmp, "v2"), "0.2.0", map[string]string{"app.js": "2"}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b2, sig2); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}

	// Staging while probation is active must fail so LKG cannot be overwritten.
	b3, sig3 := buildSignedBundle(t, filepath.Join(tmp, "v3"), "0.3.0", map[string]string{"app.js": "3"}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b3, sig3); err == nil {
		t.Fatal("expected Stage during active probation to fail")
	}

	// A bundle signed by a key the realm does not trust is told apart from a busy slot: the signature error wins.
	_, otherPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	b4, sig4 := buildSignedBundle(t, filepath.Join(tmp, "v4"), "0.4.0", map[string]string{"app.js": "4"}, "realm-key-2026", otherPriv, clock.Now())
	err = mgr.Stage(b4, sig4)
	if err == nil || strings.Contains(err.Error(), "probation") {
		t.Fatalf("a foreign-key bundle during probation must fail with the signature error, got %v", err)
	}

	// Quarantine("b") while "b" is in probation rolls back to LKG "a" and quarantines "b".
	if err := mgr.Quarantine("b"); err != nil {
		t.Fatalf("Quarantine(b) during probation: %v", err)
	}
	st := mgr.Status()
	if st.Current != "a" || st.LKG != "a" || st.Slots.B.Status != SlotQuarantined {
		t.Fatalf("unexpected state after Quarantine(b): %+v", st)
	}
	cur, err := mgr.CurrentSlot()
	if err != nil || cur != "a" {
		t.Fatalf("CurrentSlot = %q (err=%v), want 'a'", cur, err)
	}
}

func TestQuarantineLKGDuringProbationAndQuarantinedLKGRollbackRefused(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "root")
	pub, priv := mustKeyPair(t)
	clock := &fakeClock{now: time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)}
	w := openTestLedger(t, tmp)

	mgr, err := NewManager(Config{
		Root:        root,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "realm-key-2026",
		Now:         clock.Now,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// Establish v0.1.0 as LKG in slot a.
	b1, sig1 := buildSignedBundle(t, filepath.Join(tmp, "v1"), "0.1.0", map[string]string{"app.js": "1"}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b1, sig1); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}
	clock.Advance(10 * time.Minute)
	if err := mgr.Healthy(); err != nil {
		t.Fatal(err)
	}

	// Stage and activate v0.2.0 into slot b (current=b in probation, lkg=a).
	b2, sig2 := buildSignedBundle(t, filepath.Join(tmp, "v2"), "0.2.0", map[string]string{"app.js": "2"}, "realm-key-2026", priv, clock.Now())
	if err := mgr.Stage(b2, sig2); err != nil {
		t.Fatal(err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatal(err)
	}

	// Quarantining the LKG slot "a" while "b" is in probation must be rejected.
	err = mgr.Quarantine(SlotA)
	if err == nil {
		t.Fatal("expected Quarantine(a) to fail while a is LKG")
	}
	var eErr *errs.Error
	if !errors.As(err, &eErr) || eErr.Code != errs.E_CONFLICT {
		t.Fatalf("expected EConflict from Quarantine(a), got %v", err)
	}
	st := mgr.Status()
	if st.LKG != SlotA || st.Slots.A.Status != SlotActive || st.Current != SlotB || st.Slots.B.Status != SlotProbation {
		t.Fatalf("state mutated after rejected Quarantine(a): %+v", st)
	}

	// Defense-in-depth: if state.json on disk has a quarantined LKG, Rollback() must refuse it
	// and Failed() must never reactivate the quarantined slot or flip the pointer to it.
	corruptRoot := filepath.Join(tmp, "corrupt-root")
	corruptMgr, err := NewManager(Config{
		Root:        corruptRoot,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "realm-key-2026",
		Now:         clock.Now,
	})
	if err != nil {
		t.Fatalf("NewManager corruptRoot: %v", err)
	}
	if err := corruptMgr.Stage(b1, sig1); err != nil {
		t.Fatal(err)
	}
	if err := corruptMgr.Activate(); err != nil {
		t.Fatal(err)
	}
	clock.Advance(10 * time.Minute)
	if err := corruptMgr.Healthy(); err != nil {
		t.Fatal(err)
	}
	if err := corruptMgr.Stage(b2, sig2); err != nil {
		t.Fatal(err)
	}
	if err := corruptMgr.Activate(); err != nil {
		t.Fatal(err)
	}

	// Simulate an on-disk state where LKG slot "a" is marked quarantined.
	diskSt, err := ReadStatus(corruptRoot)
	if err != nil {
		t.Fatal(err)
	}
	diskSt.Slots.A.Status = SlotQuarantined
	raw, err := json.MarshalIndent(diskSt, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(corruptRoot, "auxiliary", "state.json"), raw, 0o644); err != nil {
		t.Fatal(err)
	}

	reloaded, err := NewManager(Config{
		Root:        corruptRoot,
		Ledger:      w,
		PinnedKey:   pub,
		PinnedKeyID: "realm-key-2026",
		Now:         clock.Now,
	})
	if err != nil {
		t.Fatalf("reload NewManager: %v", err)
	}
	if err := reloaded.Rollback(); err == nil {
		t.Fatal("expected Rollback() to refuse quarantined LKG slot")
	}
	if reloaded.Status().Slots.A.Status != SlotQuarantined {
		t.Fatalf("quarantined LKG slot status changed after refused Rollback: %+v", reloaded.Status())
	}
	if cur, err := reloaded.CurrentSlot(); err != nil || cur != SlotB {
		t.Fatalf("current pointer changed after refused Rollback: cur=%q err=%v", cur, err)
	}

	if err := reloaded.Failed("crashloop"); err != nil {
		t.Fatalf("Failed() with quarantined LKG: %v", err)
	}
	afterFail := reloaded.Status()
	if afterFail.Slots.A.Status != SlotQuarantined || afterFail.Slots.B.Status != SlotQuarantined {
		t.Fatalf("expected both slots quarantined without reactivating a: %+v", afterFail)
	}
	if afterFail.Current != "" || afterFail.LKG != "" {
		t.Fatalf("expected empty Current and LKG after Failed with no valid fallback: %+v", afterFail)
	}
	if _, err := os.Stat(filepath.Join(corruptRoot, "auxiliary", "current")); !os.IsNotExist(err) {
		t.Fatalf("expected current pointer removed when no valid LKG exists, got err=%v", err)
	}
}

// newTrialManager opens a Manager on a fresh root and returns it with a function that signs a one-file bundle.
func newTrialManager(t *testing.T) (*Manager, *fakeClock, func(version string) (string, []byte)) {
	t.Helper()
	tmp := t.TempDir()
	pub, priv := mustKeyPair(t)
	clock := &fakeClock{now: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	mgr, err := NewManager(Config{Root: filepath.Join(tmp, "root"), Ledger: openTestLedger(t, tmp), PinnedKey: pub, PinnedKeyID: "k1", Now: clock.Now})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	return mgr, clock, func(version string) (string, []byte) {
		return buildSignedBundle(t, tmp, version, map[string]string{"app.js": version}, "k1", priv, clock.Now())
	}
}

func mustStageAndActivate(t *testing.T, mgr *Manager, dir string, sig []byte) {
	t.Helper()
	if err := mgr.Stage(dir, sig); err != nil {
		t.Fatalf("Stage: %v", err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatalf("Activate: %v", err)
	}
}

// The first bundle of a node failed its trial (it was only slow to start): with no other slot active, the same bundle
// may be staged again, else the node could never start.
func TestStageAgainAfterFailedFirstTrial(t *testing.T) {
	mgr, clock, bundle := newTrialManager(t)
	dir, sig := bundle("0.1.0")
	mustStageAndActivate(t, mgr, dir, sig)
	if err := mgr.Failed("not ready in time"); err != nil {
		t.Fatalf("Failed: %v", err)
	}
	if st := mgr.Status(); st.Current != "" || st.Slots.A.Status != SlotQuarantined {
		t.Fatalf("after the failed trial: %+v", st)
	}

	mustStageAndActivate(t, mgr, dir, sig)
	st := mgr.Status()
	if st.Current != SlotA || st.Slots.A.Status != SlotProbation || st.ProbationUntil == nil {
		t.Fatalf("after the second start: %+v", st)
	}
	clock.Advance(DefaultProbationDuration)
	if err := mgr.Healthy(); err != nil {
		t.Fatalf("Healthy: %v", err)
	}
	if st := mgr.Status(); st.LKG != SlotA || st.Slots.A.Status != SlotActive || st.ProbationUntil != nil {
		t.Fatalf("after the second trial: %+v", st)
	}
}

func TestBannedBundleRefusedWhileAnotherSlotIsActive(t *testing.T) {
	mgr, clock, bundle := newTrialManager(t)
	dir, sig := bundle("0.1.0")
	mustStageAndActivate(t, mgr, dir, sig)
	clock.Advance(DefaultProbationDuration)
	if err := mgr.Healthy(); err != nil {
		t.Fatalf("Healthy: %v", err)
	}
	dir, sig = bundle("0.2.0")
	mustStageAndActivate(t, mgr, dir, sig)
	if err := mgr.Failed("crashloop"); err != nil {
		t.Fatalf("Failed: %v", err)
	}

	err := mgr.Stage(dir, sig)
	var e *errs.Error
	if !errors.As(err, &e) || e.Code != errs.E_CONFLICT || !strings.Contains(e.Message, "quarantined") {
		t.Fatalf("staging the banned bundle again = %v, want E_CONFLICT quarantined", err)
	}
	if st := mgr.Status(); st.Current != SlotA || st.Slots.A.Version != "0.1.0" || st.Slots.A.Status != SlotActive {
		t.Fatalf("the active slot changed: %+v", st)
	}
}

func TestCompareVersions(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"0.1.0", "0.1.0", 0},
		{"0.2.0", "0.1.9", 1},
		{"v0.2.0", "0.2.0", 0},
		{"1.0.0", "1.0.0-rc.1", 1},
		{"1.0.0-rc.2", "1.0.0-rc.10", -1},
		{"1.0.0-alpha", "1.0.0-beta", -1},
	}
	for _, tc := range cases {
		got, err := CompareVersions(tc.a, tc.b)
		if err != nil {
			t.Fatalf("CompareVersions(%q, %q): %v", tc.a, tc.b, err)
		}
		if got != tc.want {
			t.Errorf("CompareVersions(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}
	for _, bad := range []string{"", "1.2", "01.0.0", "abc", "1.0.0-"} {
		if _, err := CompareVersions(bad, "1.0.0"); err == nil {
			t.Errorf("expected error for invalid version %q", bad)
		}
	}
}
