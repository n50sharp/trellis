//go:build linux

package accounts

import (
	"archive/tar"
	"compress/gzip"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func TestArchiveHomeDoesNotFollowSymlinks(t *testing.T) {
	tmp := t.TempDir()
	secretOutside := filepath.Join(tmp, "outside-secret.txt")
	if err := os.WriteFile(secretOutside, []byte("TOP_SECRET"), 0o600); err != nil {
		t.Fatal(err)
	}

	home := filepath.Join(tmp, "agents", "coder")
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "ok.txt"), []byte("safe"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secretOutside, filepath.Join(home, "leak-link")); err != nil {
		t.Fatal(err)
	}

	archiveDir := filepath.Join(tmp, "archive")
	ts := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	archivePath, err := archiveHomeDir(home, archiveDir, "coder", ts)
	if err != nil {
		t.Fatalf("archiveHomeDir: %v", err)
	}

	f, err := os.Open(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	var sawSymlink bool
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if hdr.Name == "coder/leak-link" {
			sawSymlink = true
			if hdr.Typeflag != tar.TypeSymlink {
				t.Fatalf("coder/leak-link typeflag = %v, want TypeSymlink", hdr.Typeflag)
			}
			if hdr.Linkname != secretOutside {
				t.Fatalf("coder/leak-link linkname = %q, want %q", hdr.Linkname, secretOutside)
			}
		}
		if hdr.Typeflag == tar.TypeReg {
			b, err := io.ReadAll(tr)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(b), "TOP_SECRET") {
				t.Fatalf("archive copied target of symlink in %s", hdr.Name)
			}
		}
	}
	if !sawSymlink {
		t.Fatal("expected coder/leak-link symlink entry in archive")
	}
}

func TestParseProcStatusHasUID(t *testing.T) {
	status := "Name:\tnode\nState:\tS (sleeping)\nPid:\t1234\nUid:\t997\t997\t997\t997\nGid:\t997\t997\t997\t997\n"
	if !parseProcStatusHasUID(status, 997) {
		t.Fatal("expected uid 997 to match")
	}
	if parseProcStatusHasUID(status, 998) {
		t.Fatal("did not expect uid 998 to match")
	}
	if parseProcStatusHasUID("Name:\tinit\n", 997) {
		t.Fatal("did not expect missing Uid line to match")
	}
}

func TestVerifyAncestorsTraversable(t *testing.T) {
	tmp, err := os.MkdirTemp("/tmp", "trellis-test-anc-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tmp) })
	// Make tmp itself 0755 so it doesn't block, then test blocked vs open child.
	if err := os.Chmod(tmp, 0o755); err != nil {
		t.Fatal(err)
	}
	parent := filepath.Join(tmp, "trellis")
	child := filepath.Join(parent, "agents")
	if err := os.MkdirAll(child, 0o755); err != nil {
		t.Fatal(err)
	}

	if err := os.Chmod(parent, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := verifyAncestorsTraversable(child); err == nil {
		t.Fatal("expected error when parent dir has mode 0700")
	}

	if err := os.Chmod(parent, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := verifyAncestorsTraversable(child); err != nil {
		t.Fatalf("unexpected error with 0755 parent: %v", err)
	}
}

func TestEnsureParentDirRoot0755PreservesExistingDir(t *testing.T) {
	tmp := t.TempDir()
	existing := filepath.Join(tmp, "existing")
	if err := os.Mkdir(existing, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(existing, 0o750); err != nil {
		t.Fatal(err)
	}

	nested := filepath.Join(existing, "sub", "agents")
	if err := ensureParentDirRoot0755(nested); err != nil {
		t.Fatalf("ensureParentDirRoot0755: %v", err)
	}

	exInfo, err := os.Stat(existing)
	if err != nil {
		t.Fatal(err)
	}
	if got := exInfo.Mode().Perm(); got != 0o750 {
		t.Errorf("existing dir mode = %04o, want preserved 0750", got)
	}

	subInfo, err := os.Stat(filepath.Join(existing, "sub"))
	if err != nil {
		t.Fatal(err)
	}
	if got := subInfo.Mode().Perm(); got != 0o755 {
		t.Errorf("newly created sub mode = %04o, want 0755", got)
	}
}

func TestCredentialUnavailableOnLinux(t *testing.T) {
	mgr, err := NewManager(Config{})
	if err != nil {
		t.Fatal(err)
	}
	_, err = mgr.Credential("coder")
	if err == nil || !strings.Contains(err.Error(), errs.E_UNAVAILABLE) {
		t.Fatalf("Credential on Linux = %v, want %s", err, errs.E_UNAVAILABLE)
	}
}
