// T079 (spec 007 design decision 16): envelope.VerifyArtifact accepts the design 7.1 signatures written by
// aux/scripts/sign-artifact.mts (Node, no dependency) and refuses them after one flipped byte.
package envelope

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSignArtifactInterop(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not on PATH: skipping sign-artifact.mts interop test")
	}
	script, err := filepath.Abs(filepath.Join("..", "..", "..", "aux", "scripts", "sign-artifact.mts"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(script); err != nil {
		t.Fatalf("sign-artifact.mts: %v", err)
	}
	dir := t.TempDir()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	pemKey := filepath.Join(dir, "release.pem")
	if err := os.WriteFile(pemKey, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	goKey := filepath.Join(dir, "release.b64")
	if err := os.WriteFile(goKey, []byte(base64.StdEncoding.EncodeToString(priv)), 0o600); err != nil {
		t.Fatal(err)
	}
	trust := ArtifactTrust{
		Keys:           map[string]ed25519.PublicKey{"owner-release-test": pub},
		AllowedSigners: map[string][]string{"core": {"owner-release-test"}, "metadata": {"owner-release-test"}},
	}
	artifact := []byte("trellisd\x00binary\xffbytes é")
	for _, tc := range []struct{ name, kind, keyFile, minCore string }{
		{"pem-core", "core", pemKey, ""},
		{"gokey-metadata-mincore", "metadata", goKey, "0.3.0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			file := filepath.Join(dir, tc.name)
			if err := os.WriteFile(file, artifact, 0o644); err != nil {
				t.Fatal(err)
			}
			args := []string{script, "sign", file, "--kind", tc.kind, "--name", "trellisd-linux-amd64", "--version", "0.3.1",
				"--expires", "2099-02-20T00:00:00Z", "--key-id", "owner-release-test", "--key-file", tc.keyFile}
			if tc.minCore != "" {
				args = append(args, "--min-core", tc.minCore)
			}
			out, err := exec.Command(node, args...).CombinedOutput()
			if err != nil {
				t.Fatalf("node sign: %v\n%s", err, out)
			}
			if strings.Contains(string(out), "PRIVATE KEY") {
				t.Fatalf("sign printed key material: %s", out)
			}
			sigJSON, err := os.ReadFile(file + ".sig.json")
			if err != nil {
				t.Fatal(err)
			}
			meta, err := VerifyArtifact(sigJSON, artifact, trust, time.Now())
			if err != nil {
				t.Fatalf("VerifyArtifact refused node output: %v\n%s", err, sigJSON)
			}
			if meta.Kind != tc.kind || meta.MinCore != tc.minCore || meta.Version != "0.3.1" {
				t.Fatalf("meta = %+v", meta)
			}
			// Go's own SignArtifact over the same metadata yields the identical signature (Ed25519 is deterministic).
			goSig, err := SignArtifact(ArtifactSig{Kind: tc.kind, Name: meta.Name, Version: meta.Version, MinCore: tc.minCore, Expires: meta.Expires}, artifact, "owner-release-test", priv)
			if err != nil {
				t.Fatal(err)
			}
			if goSig.Signers[0].Sig != meta.Signers[0].Sig {
				t.Fatalf("node and Go signatures differ: %s vs %s", meta.Signers[0].Sig, goSig.Signers[0].Sig)
			}

			flipped := append([]byte(nil), artifact...)
			flipped[5] ^= 0x01
			if _, err := VerifyArtifact(sigJSON, flipped, trust, time.Now()); !errors.Is(err, ErrArtifactHashMismatch) {
				t.Fatalf("flipped artifact byte: err = %v, want hash mismatch", err)
			}
			i := strings.Index(string(sigJSON), "trellisd-linux-amd64")
			tampered := append([]byte(nil), sigJSON...)
			tampered[i] ^= 0x01
			if _, err := VerifyArtifact(tampered, artifact, trust, time.Now()); !errors.Is(err, ErrBadSignature) {
				t.Fatalf("flipped signed-metadata byte: err = %v, want bad signature", err)
			}
		})
	}
}
