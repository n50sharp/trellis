// Unprivileged unit tests for package accounts (docs/spec/01-prd.md E05-S01, E05-S02;
// docs/spec/03-architecture.md section 3.3).
package accounts

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

func TestValidateName(t *testing.T) {
	valid := []string{
		"a",
		"coder",
		"researcher-1",
		"trellis-test-a1",
		"a12345678901234567890123", // 24 chars
		"z-0-9",
	}
	for _, name := range valid {
		if err := ValidateName(name); err != nil {
			t.Errorf("ValidateName(%q) unexpected error: %v", name, err)
		}
	}

	invalid := []string{
		"",
		"Coder",
		"1coder",
		"-coder",
		"a_b",
		"a.b",
		"a/b",
		"a b",
		"../etc",
		"a123456789012345678901234", // 25 chars
	}
	for _, name := range invalid {
		err := ValidateName(name)
		if err == nil {
			t.Errorf("ValidateName(%q) = nil, want error", name)
			continue
		}
		if !strings.Contains(err.Error(), errs.E_BAD_REQUEST) {
			t.Errorf("ValidateName(%q) error = %q, want %s", name, err.Error(), errs.E_BAD_REQUEST)
		}
	}
}

func TestPathLayoutAndOSUser(t *testing.T) {
	tmp := t.TempDir()
	mgr, err := NewManager(Config{
		HomesDir:      filepath.Join(tmp, "agents"),
		WorkspacesDir: filepath.Join(tmp, "ws"),
		ArchiveDir:    filepath.Join(tmp, "archive"),
		StateDir:      filepath.Join(tmp, "core"),
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	if got, want := OSUserName("coder"), "trellis-a-coder"; got != want {
		t.Errorf("OSUserName = %q, want %q", got, want)
	}
	if got, want := mgr.HomePath("coder"), filepath.Join(tmp, "agents", "coder"); got != want {
		t.Errorf("HomePath = %q, want %q", got, want)
	}
	if got, want := mgr.WorkspacePath("coder"), filepath.Join(tmp, "ws", "coder"); got != want {
		t.Errorf("WorkspacePath = %q, want %q", got, want)
	}
	if got, want := mgr.CredPath("coder"), filepath.Join(tmp, "core", "agents", "coder.cred"); got != want {
		t.Errorf("CredPath = %q, want %q", got, want)
	}

	ts := time.Date(2026, 11, 20, 10, 15, 30, 0, time.UTC)
	gotArch := mgr.ArchivePath("coder", ts)
	wantArch := filepath.Join(tmp, "archive", "coder-20261120T101530Z.tar.gz")
	if gotArch != wantArch {
		t.Errorf("ArchivePath = %q, want %q", gotArch, wantArch)
	}
}

func TestParseAndCheckForbiddenGroups(t *testing.T) {
	groups := ParseGroups("trellis-a-coder\n")
	if len(groups) != 1 || groups[0] != "trellis-a-coder" {
		t.Fatalf("ParseGroups = %v, want [trellis-a-coder]", groups)
	}
	if err := CheckForbiddenGroups(groups); err != nil {
		t.Errorf("CheckForbiddenGroups(%v) unexpected error: %v", groups, err)
	}

	for _, bad := range []string{"sudo", "adm", "docker", "lxd", "wheel", "admin"} {
		parsed := ParseGroups("trellis-a-coder " + bad + "\n")
		err := CheckForbiddenGroups(parsed)
		if err == nil {
			t.Errorf("CheckForbiddenGroups(%q) = nil, want error", bad)
			continue
		}
		if !strings.Contains(err.Error(), bad) {
			t.Errorf("CheckForbiddenGroups(%q) error = %q, want group name", bad, err.Error())
		}
	}
}

func TestParsePasswdAgents(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("parses Linux /etc/passwd paths")
	}
	passwd := strings.Join([]string{
		"root:x:0:0:root:/root:/bin/bash",
		"trellis-svc:x:998:998::/var/lib/trellis/svc:/usr/sbin/nologin",
		"trellis-a-coder:x:997:997::/var/lib/trellis/agents/coder:/usr/sbin/nologin",
		"trellis-a-writer:x:996:996::/var/lib/trellis/agents/writer:/usr/sbin/nologin",
		"trellis-a-BadName:x:995:995::/var/lib/trellis/agents/BadName:/usr/sbin/nologin",
		"trellis-a-other:x:994:994::/tmp/other/agents/other:/usr/sbin/nologin",
	}, "\n")

	agents, err := parsePasswdAgents(strings.NewReader(passwd), "/var/lib/trellis/agents", "/srv/trellis/ws")
	if err != nil {
		t.Fatalf("parsePasswdAgents: %v", err)
	}
	if len(agents) != 2 {
		t.Fatalf("got %d agents, want 2: %+v", len(agents), agents)
	}
	if agents[0].Name != "coder" || agents[0].OSUser != "trellis-a-coder" || agents[0].UID != 997 || agents[0].GID != 997 ||
		agents[0].Home != "/var/lib/trellis/agents/coder" || agents[0].Workspace != "/srv/trellis/ws/coder" {
		t.Errorf("unexpected agents[0]: %+v", agents[0])
	}
	if agents[1].Name != "writer" {
		t.Errorf("unexpected agents[1]: %+v", agents[1])
	}
}

func TestArchiveHome(t *testing.T) {
	tmp := t.TempDir()
	home := filepath.Join(tmp, "agents", "coder")
	sub := filepath.Join(home, "notes")
	if err := os.MkdirAll(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "profile.txt"), []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sub, "todo.md"), []byte("- test"), 0o600); err != nil {
		t.Fatal(err)
	}

	archiveDir := filepath.Join(tmp, "archive")
	ts := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	archivePath, err := archiveHomeDir(home, archiveDir, "coder", ts)
	if err != nil {
		t.Fatalf("archiveHomeDir: %v", err)
	}
	if !strings.HasSuffix(archivePath, "coder-20261120T120000Z.tar.gz") {
		t.Errorf("archivePath = %q, want suffix coder-20261120T120000Z.tar.gz", archivePath)
	}

	f, err := os.Open(archivePath)
	if err != nil {
		t.Fatalf("open archive: %v", err)
	}
	defer f.Close()

	gz, err := gzip.NewReader(f)
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	gotFiles := map[string]string{}
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("tar.Next: %v", err)
		}
		if hdr.Typeflag == tar.TypeReg {
			b, err := io.ReadAll(tr)
			if err != nil {
				t.Fatalf("read tar entry %s: %v", hdr.Name, err)
			}
			gotFiles[hdr.Name] = string(b)
		}
	}

	if gotFiles["coder/profile.txt"] != "hello" {
		t.Errorf("coder/profile.txt = %q, want hello (entries: %v)", gotFiles["coder/profile.txt"], gotFiles)
	}
	if gotFiles["coder/notes/todo.md"] != "- test" {
		t.Errorf("coder/notes/todo.md = %q, want - test (entries: %v)", gotFiles["coder/notes/todo.md"], gotFiles)
	}
}

func TestLedgerEventRecording(t *testing.T) {
	tmp := t.TempDir()
	w, err := ledger.Open(filepath.Join(tmp, "ledger.db"), "n-test")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	defer w.Close()

	mgr, err := NewManager(Config{
		HomesDir:      filepath.Join(tmp, "agents"),
		WorkspacesDir: filepath.Join(tmp, "ws"),
		ArchiveDir:    filepath.Join(tmp, "archive"),
		Ledger:        w,
		Principal:     "admin",
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	ctx := context.Background()
	ag := Agent{
		Name:      "coder",
		OSUser:    "trellis-a-coder",
		UID:       1001,
		GID:       1001,
		Home:      filepath.Join(tmp, "agents", "coder"),
		Workspace: filepath.Join(tmp, "ws", "coder"),
	}
	if err := mgr.recordCreated(ctx, ag); err != nil {
		t.Fatalf("recordCreated: %v", err)
	}
	if err := mgr.recordRemoved(ctx, ag, true, filepath.Join(tmp, "archive", "coder-20261120T120000Z.tar.gz")); err != nil {
		t.Fatalf("recordRemoved: %v", err)
	}

	evs, err := w.Read(1, 10)
	if err != nil {
		t.Fatalf("ledger.Read: %v", err)
	}
	if len(evs) != 2 {
		t.Fatalf("got %d events, want 2", len(evs))
	}
	if evs[0].Kind != KindAgentCreated || evs[0].AgentID != "coder" || evs[0].Principal != "admin" {
		t.Errorf("unexpected created event: %+v", evs[0])
	}
	if evs[1].Kind != KindAgentRemoved || evs[1].AgentID != "coder" || evs[1].Principal != "admin" {
		t.Errorf("unexpected removed event: %+v", evs[1])
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("ledger.Verify: %v", err)
	}
}

func TestOutsidePathsTestdata(t *testing.T) {
	entries, err := LoadOutsidePaths(filepath.Join("testdata", "outside_paths.json"))
	if err != nil {
		t.Fatalf("LoadOutsidePaths: %v", err)
	}
	if len(entries) != 21 {
		t.Fatalf("outside_paths.json has %d entries, want 21", len(entries))
	}
	seenLinux := make(map[string]bool, 21)
	seenWin := make(map[string]bool, 21)
	for i, e := range entries {
		if strings.TrimSpace(e.Linux) == "" {
			t.Errorf("entry[%d] empty linux path", i)
		}
		if strings.TrimSpace(e.Windows) == "" {
			t.Errorf("entry[%d] empty windows path", i)
		}
		if strings.TrimSpace(e.Why) == "" {
			t.Errorf("entry[%d] empty why", i)
		}
		if seenLinux[e.Linux] {
			t.Errorf("duplicate linux path at [%d]: %q", i, e.Linux)
		}
		if seenWin[e.Windows] {
			t.Errorf("duplicate windows path at [%d]: %q", i, e.Windows)
		}
		seenLinux[e.Linux] = true
		seenWin[e.Windows] = true
	}

	// Ensure JSON schema shape matches {linux, windows, why}.
	raw, err := os.ReadFile(filepath.Join("testdata", "outside_paths.json"))
	if err != nil {
		t.Fatal(err)
	}
	var rawEntries []map[string]any
	if err := json.Unmarshal(raw, &rawEntries); err != nil {
		t.Fatal(err)
	}
	for i, obj := range rawEntries {
		if len(obj) != 3 {
			t.Errorf("entry[%d] has %d keys, want 3 (linux, windows, why)", i, len(obj))
		}
	}
}

func TestManagerRejectsInvalidNames(t *testing.T) {
	tmp := t.TempDir()
	mgr, err := NewManager(Config{
		HomesDir:      filepath.Join(tmp, "agents"),
		WorkspacesDir: filepath.Join(tmp, "ws"),
		ArchiveDir:    filepath.Join(tmp, "archive"),
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := mgr.Create(ctx, "Invalid_Name"); err == nil {
		t.Fatal("Create with invalid name succeeded, want error")
	}
	if _, err := mgr.Remove(ctx, "Invalid_Name", false); err == nil {
		t.Fatal("Remove with invalid name succeeded, want error")
	}
	if _, err := mgr.Credential("Invalid_Name"); err == nil {
		t.Fatal("Credential with invalid name succeeded, want error")
	}
}

func TestSDDLBuilders(t *testing.T) {
	const sid = "S-1-5-21-100-200-300-1001"
	if got, want := agentDirSDDL(sid), "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;"+sid+")"; got != want {
		t.Errorf("agentDirSDDL = %q, want %q", got, want)
	}
	if got, want := parentDirSDDL(), "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;;FRFX;;;AU)"; got != want {
		t.Errorf("parentDirSDDL = %q, want %q", got, want)
	}
	if got, want := credDirSDDL(), "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"; got != want {
		t.Errorf("credDirSDDL = %q, want %q", got, want)
	}
	if got, want := credFileSDDL(), "D:P(A;;FA;;;SY)(A;;FA;;;BA)"; got != want {
		t.Errorf("credFileSDDL = %q, want %q", got, want)
	}
}

// The Windows local user name limit is 20; "overlord-assist" (the Agent Chat account) did not fit with the prefix.
func TestWindowsUserNameFitsTheLimit(t *testing.T) {
	for _, name := range []string{"overlord", "missioner", "worker", "overlord-assist", "a-very-long-agent-name-23"} {
		u := windowsUserName(name)
		if len(u) > winUserMax {
			t.Errorf("%s -> %q is %d chars, limit %d", name, u, len(u), winUserMax)
		}
	}
	if got := windowsUserName("missioner"); got != "trellis-a-missioner" {
		t.Errorf("a short name stays as is: %q", got)
	}
	a, b := windowsUserName("overlord-assist"), windowsUserName("overlord-assistant")
	if a == b || windowsUserName("overlord-assist") != a {
		t.Errorf("shortened names must be stable and distinct: %q %q", a, b)
	}
}

func TestCreateRefusesReservedWindowsName(t *testing.T) {
	if err := ValidateName("con"); err != nil {
		t.Fatalf("ValidateName(con) unexpected error: %v", err)
	}

	tmp := t.TempDir()
	mgr, err := NewManager(Config{
		HomesDir:      filepath.Join(tmp, "agents"),
		WorkspacesDir: filepath.Join(tmp, "ws"),
		ArchiveDir:    filepath.Join(tmp, "archive"),
		StateDir:      filepath.Join(tmp, "core"),
		SameUser:      true,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	ctx := context.Background()

	for _, name := range []string{"con", "nul", "prn", "aux", "com1", "lpt9"} {
		_, err := mgr.Create(ctx, name)
		wantMsg := fmt.Sprintf("%q cannot be used as a name: Windows keeps it for itself. Choose another.", name)
		if err == nil {
			t.Errorf("Create(%q) succeeded, want error %q", name, wantMsg)
		} else {
			if !strings.Contains(err.Error(), errs.E_BAD_REQUEST) {
				t.Errorf("Create(%q) error = %q, want code %s", name, err.Error(), errs.E_BAD_REQUEST)
			}
			if !strings.Contains(err.Error(), wantMsg) {
				t.Errorf("Create(%q) error = %q, want substring %q", name, err.Error(), wantMsg)
			}
		}
		if _, statErr := os.Stat(mgr.HomePath(name)); !os.IsNotExist(statErr) {
			t.Errorf("HomePath(%q) exists or unexpected stat error after refused Create: %v", name, statErr)
		}
	}

	for _, name := range []string{"console", "auxiliary", "com10"} {
		if _, err := mgr.Create(ctx, name); err != nil {
			t.Errorf("Create(%q) unexpected error: %v", name, err)
		}
	}
}
