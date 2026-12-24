package install

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func userLayout(t *testing.T, goos string) Layout {
	t.Helper()
	e := Env{GOOS: goos, Home: "/home/u", XDGRuntimeDir: "/run/user/1000", LocalAppData: `C:\Users\u\AppData\Local`, UserName: `PC\u`}
	l, err := LayoutFor(ModeUser, e)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func TestUserInstallRendersNoHelperFiles(t *testing.T) {
	// A plain user install (no --isolation) has no helper artefact: not in the unit, not in the task, not in the layout paths.
	for _, goos := range []string{"linux", "windows"} {
		l := userLayout(t, goos)
		all := SystemdUnit(l) + WindowsTaskXML(l, `PC\u`) + strings.Join(l.BootArgs(), " ") + strings.Join(l.Paths(), " ")
		if strings.Contains(strings.ToLower(all), "trellis-priv") || strings.Contains(all, "TrellisPriv") {
			t.Fatalf("%s: helper leaked into the plain user install", goos)
		}
	}
}

func TestSpecForNeedsUserLayoutAndSaneOwner(t *testing.T) {
	sys, _ := LayoutFor(ModeSystem, Env{GOOS: "linux"})
	if _, err := SpecFor(sys, 1000, 1000, ""); err == nil {
		t.Fatal("system layout accepted")
	}
	l := userLayout(t, "linux")
	if _, err := SpecFor(l, 0, 0, ""); err == nil {
		t.Fatal("root owner accepted")
	}
	w := userLayout(t, "windows")
	if _, err := SpecFor(w, 0, 0, "not-a-sid"); err == nil {
		t.Fatal("bad SID accepted")
	}
	if _, err := SpecFor(w, 0, 0, "S-1-5-21-1-2-3-1001"); err != nil {
		t.Fatal(err)
	}
}

func TestSystemdIsolationUnits(t *testing.T) {
	l := userLayout(t, "linux")
	s, err := SpecFor(l, 1000, 1000, "")
	if err != nil {
		t.Fatal(err)
	}
	sock := SystemdSocketUnit(s)
	for _, w := range []string{"ListenStream=/run/trellis-priv/1000.sock", "SocketUser=1000", "SocketMode=0600", "Accept=no", "Service=trellis-priv-1000.service"} {
		if !strings.Contains(sock, w) {
			t.Errorf("socket unit lacks %q:\n%s", w, sock)
		}
	}
	svc := SystemdServiceUnit(s)
	for _, w := range []string{"User=root", "ExecStart=" + LinuxPrivExe + " serve --systemd --owner-uid 1000", "--root /home/u/.local/share/trellis", "--homes-dir /home/u/.local/share/trellis/agents", "--aux-root /home/u/.local/share/trellis/auxiliary", "--trellisd /home/u/.local/share/trellis/bin/trellisd"} {
		if !strings.Contains(svc, w) {
			t.Errorf("service unit lacks %q:\n%s", w, svc)
		}
	}
	if strings.Contains(svc, "StandardInput=socket") || strings.Contains(svc, "RuntimeMaxSec") {
		t.Error("the helper must be long-running: its agent children outlive a request")
	}
	if strings.Contains(svc, "ExecStart=/home/u") {
		t.Error("root unit must run the root-owned copy, never a user-writable binary")
	}
}

func TestWindowsIsolationService(t *testing.T) {
	l := userLayout(t, "windows")
	s, err := SpecFor(l, 0, 0, "S-1-5-21-1-2-3-1001")
	if err != nil {
		t.Fatal(err)
	}
	bp := WindowsPrivBinPath(s)
	for _, w := range []string{`"` + WindowsPrivExe + `"`, `"--owner-sid" "S-1-5-21-1-2-3-1001"`, `"--root"`, `"--aux-root" "C:\Users\u\AppData\Local\Trellis\auxiliary"`} {
		if !strings.Contains(bp, w) {
			t.Errorf("binPath lacks %q: %s", w, bp)
		}
	}
	r := &fakeRunner{}
	dir := t.TempDir()
	src := filepath.Join(dir, "src.exe")
	os.WriteFile(src, []byte("x"), 0o755)
	if err := ApplyIsolation(s, src, ApplyOptions{Runner: r, ExeDirOverride: dir + "/exe"}); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(r.calls, "\n")
	if !strings.Contains(joined, "sc.exe create TrellisPriv binPath=") || !strings.Contains(joined, "obj= LocalSystem") || !strings.Contains(joined, "sc.exe start TrellisPriv") {
		t.Fatalf("calls:\n%s", joined)
	}
}

func TestApplyIsolationLinuxWritesUnitsAndRootCopy(t *testing.T) {
	l := userLayout(t, "linux")
	s, _ := SpecFor(l, 1000, 1000, "")
	dir := t.TempDir()
	src := filepath.Join(dir, "trellis-priv")
	os.WriteFile(src, []byte("binary"), 0o700)
	units, exes := filepath.Join(dir, "units"), filepath.Join(dir, "libexec")
	os.MkdirAll(units, 0o755)
	r := &fakeRunner{}
	if err := ApplyIsolation(s, src, ApplyOptions{Runner: r, UnitDirOverride: units, ExeDirOverride: exes}); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{filepath.Join(units, "trellis-priv-1000.socket"), filepath.Join(units, "trellis-priv-1000.service"), filepath.Join(exes, "trellis-priv")} {
		if _, err := os.Stat(f); err != nil {
			t.Errorf("missing %s: %v", f, err)
		}
	}
	if got := strings.Join(r.calls, "|"); got != "systemctl daemon-reload|systemctl enable --now trellis-priv-1000.socket" {
		t.Fatalf("calls = %s", got)
	}
	if err := RemoveIsolation(s, ApplyOptions{Runner: r, UnitDirOverride: units, ExeDirOverride: exes}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(units, "trellis-priv-1000.socket")); !os.IsNotExist(err) {
		t.Fatal("socket unit not removed")
	}
}

func TestApplyIsolationDryRunWritesNothing(t *testing.T) {
	l := userLayout(t, "linux")
	s, _ := SpecFor(l, 1000, 1000, "")
	dir := t.TempDir()
	r := &fakeRunner{}
	if err := ApplyIsolation(s, "/nonexistent", ApplyOptions{Runner: r, DryRun: true, UnitDirOverride: dir, ExeDirOverride: dir}); err != nil {
		t.Fatal(err)
	}
	if ents, _ := os.ReadDir(dir); len(ents) != 0 || len(r.calls) != 0 {
		t.Fatal("dry run wrote or ran something")
	}
	if len(IsolationFiles(s)) != 3 {
		t.Fatal("IsolationFiles")
	}
}

func TestApplyIsolationForCurrentUserInstallsTheHelper(t *testing.T) {
	if os.Getuid() == 0 && os.Getenv("SUDO_UID") == "" {
		t.Skip("needs a normal user")
	}
	l := userLayout(t, "linux")
	dir := t.TempDir()
	l.BinDir = filepath.Join(dir, "bin")
	os.MkdirAll(l.BinDir, 0o755)
	os.WriteFile(filepath.Join(l.BinDir, "trellis-priv"), []byte("binary"), 0o700)
	units, exes := filepath.Join(dir, "units"), filepath.Join(dir, "libexec")
	os.MkdirAll(units, 0o755)
	r := &fakeRunner{}
	if err := ApplyIsolationForCurrentUser(l, ApplyOptions{Runner: r, UnitDirOverride: units, ExeDirOverride: exes}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(exes, "trellis-priv")); err != nil {
		t.Fatalf("root-owned copy missing: %v", err)
	}
	if !strings.Contains(strings.Join(r.calls, "|"), "systemctl enable --now trellis-priv-") {
		t.Fatalf("calls = %v", r.calls)
	}
	// without the helper binary the step fails instead of half-installing
	os.Remove(filepath.Join(l.BinDir, "trellis-priv"))
	if err := ApplyIsolationForCurrentUser(l, ApplyOptions{Runner: r, UnitDirOverride: units, ExeDirOverride: exes}); err == nil {
		t.Fatal("missing trellis-priv accepted")
	}
}

// The helper may start agents only from the slots folder the core uses: the new name, or the old one while it holds the state.
func TestIsolationAuxRootFollowsTheSlotsFolder(t *testing.T) {
	for _, tc := range []struct {
		name   string
		states []string // folders that hold a state.json
		set    string   // AuxRoot given by the caller
		want   string
	}{
		{"empty root", nil, "", "auxiliary"},
		{"old only", []string{"aux"}, "", "aux"},
		{"new only", []string{"auxiliary"}, "", "auxiliary"},
		{"both", []string{"aux", "auxiliary"}, "", "auxiliary"},
		{"set by the caller", []string{"auxiliary"}, "elsewhere", "elsewhere"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			for _, d := range tc.states {
				if err := os.Mkdir(filepath.Join(root, d), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(root, d, "state.json"), []byte(`{"current":"a"}`), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			s := IsolationSpec{GOOS: runtime.GOOS, OwnerUID: 1000, OwnerGID: 1000, OwnerSID: "S-1-5-21-1-2-3-1001", Root: root, HomesDir: filepath.Join(root, "agents")}
			if tc.set != "" {
				s.AuxRoot = filepath.Join(root, tc.set)
			}
			args := s.PrivServeArgs()
			i := slices.Index(args, "--aux-root")
			if want := filepath.Join(root, tc.want); i < 0 || i+1 >= len(args) || args[i+1] != want {
				t.Fatalf("args = %q, want --aux-root %s", args, want)
			}
		})
	}
}
