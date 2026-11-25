package main

import (
	"archive/tar"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/release"
)

// T178: `trellisd ctl stage <tar> <sig> --activate` through run() on a temp release root with a test key.
func TestCtlStageStagesAndActivates(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	tmp := t.TempDir()
	stateDir := filepath.Join(tmp, "core")
	releaseRoot := filepath.Join(tmp, "releases")
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	bDir, sig := buildTestAuxBundle(t, tmp, "1.0.0", priv)
	tarPath := filepath.Join(tmp, "aux.tar")
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, n := range []string{"aux.js", release.ManifestFileName} {
		b, err := os.ReadFile(filepath.Join(bDir, n))
		if err != nil {
			t.Fatal(err)
		}
		if err := tw.WriteHeader(&tar.Header{Name: n, Mode: 0o644, Size: int64(len(b)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(b); err != nil {
			t.Fatal(err)
		}
	}
	_ = tw.Close()
	sigPath := filepath.Join(tmp, "aux.sig.json")
	for p, b := range map[string][]byte{tarPath: buf.Bytes(), sigPath: sig} {
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	keys, _ := json.Marshal(map[string]ed25519.PublicKey{"k1": pub})
	keyFile := filepath.Join(tmp, "owner-keys.json")
	if err := os.WriteFile(keyFile, keys, 0o644); err != nil {
		t.Fatal(err)
	}

	// While a `trellisd serve` holds the ledger, ctl stage must refuse (a second writer would reuse serve's next seq
	// and break every later serve append); the install lines stage before the core starts.
	held, err := acquireLedgerLock(filepath.Join(stateDir, "ledger.db"))
	if err != nil {
		t.Fatal(err)
	}
	var refused bytes.Buffer
	if code := run([]string{"ctl", "stage", tarPath, sigPath, "--activate", "--owner-keys", keyFile,
		"--release-root", releaseRoot, "--state-dir", stateDir}, &bytes.Buffer{}, &refused); code == 0 ||
		!strings.Contains(refused.String(), "held by a running trellisd serve") {
		t.Fatalf("ctl stage beside a running serve: code=%d stderr=%q, want a refusal", code, refused.String())
	}
	_ = held.Close()

	var out, errBuf bytes.Buffer
	code := run([]string{"ctl", "stage", tarPath, sigPath, "--activate", "--owner-keys", keyFile,
		"--release-root", releaseRoot, "--state-dir", stateDir}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("ctl stage code=%d stderr=%q", code, errBuf.String())
	}
	st, err := release.ReadStatus(releaseRoot)
	if err != nil {
		t.Fatal(err)
	}
	if st.Current == "" || st.Slots.A.Version != "1.0.0" {
		t.Fatalf("status after stage+activate = %+v", st)
	}
}
