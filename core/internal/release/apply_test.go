package release

import (
	"archive/tar"
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/version"
)

func putBlob(t *testing.T, s *blob.Store, b []byte) string {
	t.Helper()
	h, err := s.Put(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	return h.String()
}

func signCore(t *testing.T, priv ed25519.PrivateKey, name, ver string, art []byte) []byte {
	t.Helper()
	m, err := envelope.SignArtifact(envelope.ArtifactSig{V: 1, Kind: "core", Name: name, Version: ver,
		Expires: time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}, art, "k1", priv)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(m)
	return b
}

func TestApplyCore(t *testing.T) {
	pub, priv := mustKeyPair(t)
	_, other := mustKeyPair(t)
	bin := t.TempDir()
	old := BinDir
	BinDir = func() string { return bin }
	defer func() { BinDir = old }()
	version.Version = "1.0.0"
	blobs, _ := blob.New(t.TempDir())
	art := []byte("new core")
	name := "trellisd-" + runtime.GOOS + "-" + runtime.GOARCH
	try := func(sig []byte) (ApplyResult, error) {
		return Apply(nil, blobs, []ed25519.PublicKey{pub}, []ApplyTarget{{Name: name, Kind: "core", Ref: putBlob(t, blobs, art), SigRef: putBlob(t, blobs, sig)}})
	}
	for _, bad := range [][]byte{
		signCore(t, other, name, "1.1.0", art),              // not the owner
		signCore(t, priv, "trellisd-plan9-x", "1.1.0", art), // other platform
		signCore(t, priv, name, "0.9.0", art),               // older
		[]byte(`{}`),                                        // unsigned
	} {
		if _, err := try(bad); err == nil {
			t.Fatal("want refusal")
		}
		if ents, _ := os.ReadDir(bin); len(ents) != 0 {
			t.Fatalf("refusal wrote %v", ents)
		}
	}
	res, err := try(signCore(t, priv, name, "1.1.0", art))
	if err != nil || !res.Restart || len(res.Staged) != 1 || res.Staged[0].Version != "1.1.0" {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	if b, _ := os.ReadFile(filepath.Join(bin, "trellisd.next")); string(b) != "new core" {
		t.Fatalf("next = %q", b)
	}
	if _, err := os.Stat(filepath.Join(bin, "trellisd.next.sig.json")); err != nil {
		t.Fatal(err)
	}
}

func TestApplyAux(t *testing.T) {
	pub, priv := mustKeyPair(t)
	dir := t.TempDir()
	now := time.Now()
	m, err := NewManager(Config{Root: filepath.Join(dir, "rel"), Ledger: openTestLedger(t, dir), Principal: "aux",
		PinnedKey: pub, PinnedKeyID: "k1", Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	bdir, sig := buildSignedBundle(t, dir, "2.0.0", map[string]string{"a.js": "x", "sub/b.js": "y"}, "k1", priv, now)
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	_ = filepath.Walk(bdir, func(p string, fi os.FileInfo, _ error) error {
		if fi.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(bdir, p)
		b, _ := os.ReadFile(p)
		_ = tw.WriteHeader(&tar.Header{Name: filepath.ToSlash(rel), Mode: 0o644, Size: int64(len(b)), Typeflag: tar.TypeReg})
		_, _ = tw.Write(b)
		return nil
	})
	_ = tw.Close()
	blobs, _ := blob.New(t.TempDir())
	tg := ApplyTarget{Name: "trellis-aux", Kind: "aux", Ref: putBlob(t, blobs, buf.Bytes()), SigRef: putBlob(t, blobs, sig)}
	res, err := Apply(m, blobs, nil, []ApplyTarget{tg})
	if err != nil || res.Restart || res.Staged[0].Version != "2.0.0" {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	if st := m.Status(); st.Current == "" || st.ProbationUntil == nil {
		t.Fatalf("not activated: %+v", st)
	}
	// unsigned: tampered signature is refused
	tg.SigRef = putBlob(t, blobs, []byte(strings.Replace(string(sig), "\"sig\":\"", "\"sig\":\"AAAA", 1)))
	if _, err := Apply(m, blobs, nil, []ApplyTarget{tg}); err == nil {
		t.Fatal("want refusal")
	}
	_ = errs.E_BAD_SIGNATURE
}

// A target larger than fleet.send_object's cap arrives as parts: Ref is the hash of the whole, Parts the delivered
// pieces in order. Apply joins them, checks the whole against Ref, and stages the same as a one-piece target.
func TestApplyCorePartsJoinAndCheck(t *testing.T) {
	pub, priv := mustKeyPair(t)
	bin := t.TempDir()
	old := BinDir
	BinDir = func() string { return bin }
	defer func() { BinDir = old }()
	version.Version = "1.0.0"
	blobs, _ := blob.New(t.TempDir())
	art := []byte("a core binary split in three parts")
	name := "trellisd-" + runtime.GOOS + "-" + runtime.GOARCH
	sigRef := putBlob(t, blobs, signCore(t, priv, name, "1.1.0", art))
	whole := blob.Sum256(art)
	parts := []string{putBlob(t, blobs, art[:10]), putBlob(t, blobs, art[10:20]), putBlob(t, blobs, art[20:])}
	tg := ApplyTarget{Name: name, Kind: "core", Ref: whole.String(), SigRef: sigRef, Parts: []string{parts[1], parts[0], parts[2]}}
	if _, err := Apply(nil, blobs, []ed25519.PublicKey{pub}, []ApplyTarget{tg}); err == nil || !strings.Contains(err.Error(), "parts") {
		t.Fatalf("parts out of order must be refused, got %v", err)
	}
	if ents, _ := os.ReadDir(bin); len(ents) != 0 {
		t.Fatalf("refusal wrote %v", ents)
	}
	tg.Parts = parts
	res, err := Apply(nil, blobs, []ed25519.PublicKey{pub}, []ApplyTarget{tg})
	if err != nil || !res.Restart || len(res.Staged) != 1 {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	if b, _ := os.ReadFile(filepath.Join(bin, "trellisd.next")); !bytes.Equal(b, art) {
		t.Fatalf("next = %q", b)
	}
	tg.Parts = parts[:2]
	if _, err := Apply(nil, blobs, []ed25519.PublicKey{pub}, []ApplyTarget{tg}); err == nil {
		t.Fatal("a missing part must be refused")
	}
}
