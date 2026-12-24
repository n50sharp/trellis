//go:build !windows

// v1.5.0 ax2: Kheira's own copy of Claude Code. The fake claude is testdata/fake-claude.sh with a last line that names
// its version and signer, so both travel with a copy; reading them stands in for the Windows calls of own_windows.go.
package claudebridge

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

const oneTurn = `{"model":"m","messages":[{"role":"user","content":"hi"}]}`

// install writes a claude of version v signed by signer ("" = not signed) that answers one request.
func install(t *testing.T, file, v, signer string) {
	t.Helper()
	text := read(t, "testdata/fake-claude.sh") + "\n# claude|" + v + "|" + signer + "\n"
	if err := errors.Join(os.MkdirAll(filepath.Dir(file), 0o755), os.WriteFile(file, []byte(text), 0o755)); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(filepath.Dir(file), "answer"), okResult+"\n")
}

func label(file string) (v, signer string, err error) {
	b, err := os.ReadFile(file)
	if err != nil {
		return "", "", err
	}
	_, last, ok := strings.Cut(string(b), "\n# claude|")
	if !ok {
		return "", "", errors.New("no label")
	}
	v, signer, _ = strings.Cut(strings.TrimSpace(last), "|")
	return v, signer, nil
}

// machine is a bridge with an own folder, and a claude on PATH in a folder of the user.
type machine struct {
	b         *Bridge
	user      string // the user's folder, first on PATH
	installed string // the claude there
	checked   []string
	logged    []string
	finds     int
}

func newMachine(t *testing.T) *machine {
	t.Helper()
	m := &machine{user: t.TempDir()}
	m.installed = filepath.Join(m.user, "claude")
	t.Setenv("PATH", m.user+":"+os.Getenv("PATH"))
	m.b = New("claude", t.TempDir())
	m.b.own = &own{
		dir:  filepath.Join(t.TempDir(), "Trellis", "claude"),
		path: "/usr/bin:/bin",
		find: func() (string, error) {
			m.finds++
			return exec.LookPath("claude")
		},
		version: func(file string) (version, error) {
			s, _, err := label(file)
			if err != nil {
				return version{}, err
			}
			var v version
			_, err = fmt.Sscanf(s, "%d.%d.%d", &v[0], &v[1], &v[2])
			return v, err
		},
		signedBy: func(file string) (string, error) {
			m.checked = append(m.checked, file)
			_, signer, err := label(file)
			if err == nil && signer == "" {
				err = errors.New("no signature was present")
			}
			return signer, err
		},
		closeDir: func(dir string) error { return os.MkdirAll(dir, 0o700) },
		log:      func(line string) { m.logged = append(m.logged, line) },
	}
	return m
}

func (m *machine) owned(v string) string { return filepath.Join(m.b.own.dir, "claude-"+v+".exe") }

// programs lists what is in the own folder, without the records of the fake claude.
func (m *machine) programs(t *testing.T) []string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(m.b.own.dir, "*.exe"))
	if err != nil {
		t.Fatal(err)
	}
	for i := range files {
		files[i] = filepath.Base(files[i])
	}
	return files
}

func (m *machine) wantPrograms(t *testing.T, want ...string) {
	t.Helper()
	if got := m.programs(t); !slices.Equal(got, want) {
		t.Errorf("own folder holds %v, want %v", got, want)
	}
}

func ran(dir string) bool {
	_, err := os.Stat(filepath.Join(dir, "spawns"))
	return err == nil
}

// wantOwnRan fails unless one request was answered by the own copy of version v and the user's claude never started.
func (m *machine) wantOwnRan(t *testing.T, v string) {
	t.Helper()
	if _, _, err := runAll(t, m.b, oneTurn); err != nil {
		t.Errorf("request: %v", err)
	}
	if ran(m.user) {
		t.Error("the claude in the user's folder ran")
	}
	if !ran(m.b.own.dir) {
		t.Error("Kheira's own copy did not run")
	}
	if got, err := m.b.find(); err != nil || got != m.owned(v) {
		t.Errorf("claude is %q (%v), want %q", got, err, m.owned(v))
	}
}

func TestOwnCopyRunsNotTheOneOnPATH(t *testing.T) {
	m := newMachine(t)
	install(t, m.installed, "2.1.351", ownSigner)
	install(t, m.owned("2.1.351"), "2.1.351", ownSigner)
	m.wantOwnRan(t, "2.1.351")
}

func TestModelListComesFromTheOwnCopy(t *testing.T) {
	m := newMachine(t)
	install(t, m.installed, "2.1.351", ownSigner)
	install(t, m.owned("2.1.351"), "2.1.351", ownSigner)
	if err := os.WriteFile(m.owned("2.1.351"), []byte(read(t, "testdata/fake-claude-models.sh")), 0o755); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(m.b.own.dir, "initialize-models.jsonl"), read(t, "testdata/initialize-models.jsonl"))
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := m.b.Models(ctx)
	if err != nil {
		t.Errorf("no model list: %v", err)
	}
	if ran(m.user) {
		t.Error("the claude in the user's folder ran")
	}
}

func TestOwnCopyIsMadeWhenThereIsNone(t *testing.T) {
	m := newMachine(t)
	install(t, m.installed, "2.1.351", ownSigner)
	if err := os.MkdirAll(m.b.own.dir, 0o700); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(m.b.own.dir, "new-1.exe"), "a copy that was cut off")
	write(t, filepath.Join(m.b.own.dir, "answer"), okResult+"\n")
	m.wantOwnRan(t, "2.1.351")
	m.wantPrograms(t, "claude-2.1.351.exe")
	if len(m.checked) != 1 || filepath.Dir(m.checked[0]) != m.b.own.dir {
		t.Errorf("signature checked on %v, want on the copy, once", m.checked)
	}
	if want := []string{"Kheira now runs its own copy of Claude Code 2.1.351"}; !slices.Equal(m.logged, want) {
		t.Errorf("log %q, want %q", m.logged, want)
	}
}

func TestOwnCopyWrongSignerIsRefused(t *testing.T) {
	for name, c := range map[string]struct{ signer, why string }{
		"other signer": {"Somebody Else Ltd", `it is signed by "Somebody Else Ltd", not by Anthropic, PBC`},
		"longer name":  {ownSigner + " Fan Club", `it is signed by "Anthropic, PBC Fan Club", not by Anthropic, PBC`},
		"no signature": {"", "it has no valid signature by Anthropic, PBC (no signature was present)"},
	} {
		t.Run(name, func(t *testing.T) {
			m := newMachine(t)
			install(t, m.installed, "2.1.352", c.signer)
			for range 3 {
				_, _, err := runAll(t, m.b, oneTurn)
				if !errors.Is(err, ErrNotUsable) || !strings.Contains(fmt.Sprint(err), c.why) {
					t.Errorf("no copy yet: err %v, want ErrNotUsable: %s", err, c.why)
				}
			}
			if len(m.checked) != 1 {
				t.Errorf("the same file was copied and checked %d times in a row, want once", len(m.checked))
			}
			m.wantPrograms(t)

			// a copy that is in use stays in use
			install(t, m.owned("2.1.351"), "2.1.351", ownSigner)
			_ = m.b.own.refresh(time.Now().Add(ownCheckEvery))
			m.wantOwnRan(t, "2.1.351")
			m.wantPrograms(t, "claude-2.1.351.exe")
			want := "Claude Code at " + m.installed + " was not taken over: " + c.why + ". Kheira keeps using its copy of version 2.1.351."
			if len(m.logged) != 2 || m.logged[1] != want {
				t.Errorf("log %q, want last %q", m.logged, want)
			}
		})
	}
}

func TestOwnCopyFollowsNewerVersionsOnly(t *testing.T) {
	for _, c := range []struct {
		installed, want string
		programs        []string
	}{
		{"2.1.351", "2.1.351", []string{"claude-2.1.351.exe"}},
		{"2.1.99", "2.1.351", []string{"claude-2.1.351.exe"}}, // older, though it sorts later as text
		{"2.1.352", "2.1.352", []string{"claude-2.1.351.exe", "claude-2.1.352.exe"}},
		{"2.1.1000", "2.1.1000", []string{"claude-2.1.1000.exe", "claude-2.1.351.exe"}},
		{"3.0.0", "3.0.0", []string{"claude-2.1.351.exe", "claude-3.0.0.exe"}},
	} {
		t.Run(c.installed, func(t *testing.T) {
			m := newMachine(t)
			install(t, m.owned("2.1.351"), "2.1.351", ownSigner)
			install(t, m.installed, c.installed, ownSigner)
			if err := m.b.own.refresh(time.Now()); err != nil {
				t.Error(err)
			}
			m.wantOwnRan(t, c.want)
			m.wantPrograms(t, c.programs...)
		})
	}
}

// The installed file can change between the first look at its version and the copy: what counts is the copy.
func TestOwnCopyVersionIsReadFromTheCheckedCopy(t *testing.T) {
	m := newMachine(t)
	install(t, m.owned("2.1.351"), "2.1.351", ownSigner)
	install(t, m.installed, "2.1.350", ownSigner)
	readVersion := m.b.own.version
	m.b.own.version = func(file string) (version, error) {
		if file == m.installed {
			return version{9, 9, 9}, nil
		}
		return readVersion(file)
	}
	if err := m.b.own.refresh(time.Now()); err != nil {
		t.Error(err)
	}
	m.wantPrograms(t, "claude-2.1.351.exe")
}

func TestUpdateNeverCutsARunningClaude(t *testing.T) {
	m := newMachine(t)
	install(t, m.installed, "2.1.350", ownSigner)
	if err := m.b.own.refresh(time.Now()); err != nil {
		t.Fatal(err)
	}
	dir := m.b.own.dir
	write(t, filepath.Join(dir, "answer"), okResult+"\n")
	write(t, filepath.Join(dir, "hold"), "")
	s, err := m.b.Run(context.Background(), []byte(oneTurn))
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(m.owned("2.1.350"))
	if err != nil {
		t.Fatal(err)
	}
	install(t, m.installed, "2.1.351", ownSigner)
	if err := m.b.own.refresh(time.Now()); err != nil {
		t.Fatal(err)
	}
	if after, err := os.ReadFile(m.owned("2.1.350")); err != nil || !bytes.Equal(before, after) {
		t.Errorf("the running program was changed (%v)", err)
	}
	if got, err := m.b.find(); err != nil || got != m.owned("2.1.351") {
		t.Errorf("the next request starts %q (%v), want 2.1.351", got, err)
	}
	if err := os.Remove(filepath.Join(dir, "hold")); err != nil {
		t.Fatal(err)
	}
	if _, res, err := drain(s); err != nil || res.Subtype != "success" {
		t.Errorf("the running request ended with %+v, %v", res, err)
	}
	install(t, m.installed, "2.1.352", ownSigner)
	if err := m.b.own.refresh(time.Now()); err != nil {
		t.Fatal(err)
	}
	m.wantPrograms(t, "claude-2.1.351.exe", "claude-2.1.352.exe") // the newest and the one before it
}

func TestOwnCopyChildGetsOnlyTheGivenPATH(t *testing.T) {
	m := newMachine(t)
	install(t, m.owned("2.1.351"), "2.1.351", ownSigner)
	if _, _, err := runAll(t, m.b, oneTurn); err != nil {
		t.Fatal(err)
	}
	env := strings.Split(read(t, filepath.Join(m.b.own.dir, "env")), "\n")
	if !slices.Contains(env, "PATH="+m.b.own.path) {
		t.Errorf("child PATH is not %q: %q", m.b.own.path, env)
	}
}

func TestOwnCopyIsCheckedAtStartThenOnceADay(t *testing.T) {
	const minute = time.Minute
	for _, c := range []struct {
		name     string
		ticks    []time.Duration // after the start
		looks    int
		programs []string
	}{
		{"nothing installed: every tick looks", []time.Duration{minute, 2 * minute}, 3, nil},
		{"installed at the third tick", []time.Duration{minute, 2 * minute, 3 * minute}, 4, []string{"claude-2.1.351.exe"}},
		{"then not before a day has passed", []time.Duration{minute, 2 * minute, 3 * minute, 4 * minute, 12 * time.Hour,
			24*time.Hour + 2*minute}, 4, []string{"claude-2.1.351.exe"}},
		{"after a day", []time.Duration{minute, 2 * minute, 3 * minute, 24*time.Hour + 3*minute, 24*time.Hour + 4*minute}, 5,
			[]string{"claude-2.1.351.exe", "claude-2.1.352.exe"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			m := newMachine(t)
			find := m.b.own.find
			m.b.own.find = func() (string, error) {
				if m.finds == 3 { // start and two ticks found nothing
					install(t, m.installed, "2.1.351", ownSigner)
				} else if m.finds == 4 {
					install(t, m.installed, "2.1.352", ownSigner)
				}
				return find()
			}
			start := time.Date(2027, 1, 1, 8, 0, 0, 0, time.UTC)
			ticks := make(chan time.Time, len(c.ticks))
			for _, d := range c.ticks {
				ticks <- start.Add(d)
			}
			close(ticks)
			m.b.own.keep(start, ticks)
			if m.finds != c.looks {
				t.Errorf("looked %d times, want %d", m.finds, c.looks)
			}
			m.wantPrograms(t, c.programs...)
		})
	}
}

func TestNotInstalledSaysTheSameWithAnOwnFolder(t *testing.T) {
	m := newMachine(t)
	t.Setenv("PATH", m.user)
	_, want := New("claude", t.TempDir()).Run(context.Background(), []byte(oneTurn))
	_, err := m.b.Run(context.Background(), []byte(oneTurn))
	if !errors.Is(err, ErrNotInstalled) || fmt.Sprint(err) != fmt.Sprint(want) {
		t.Errorf("err %v, want %v", err, want)
	}
	if len(m.logged) != 0 {
		t.Errorf("log %q, want nothing", m.logged)
	}
}

// Every install that is not a Windows system install starts the claude on PATH, with the PATH it has.
func TestWithoutAnOwnCopyTheClaudeOnPATHRuns(t *testing.T) {
	user := t.TempDir()
	install(t, filepath.Join(user, "claude"), "2.1.351", "")
	t.Setenv("PATH", user+":"+os.Getenv("PATH"))
	b := System(t.TempDir())
	if b.own != nil {
		t.Fatal("this install has an own copy")
	}
	if _, _, err := runAll(t, b, oneTurn); err != nil {
		t.Fatal(err)
	}
	if env := strings.Split(read(t, filepath.Join(user, "env")), "\n"); !slices.Contains(env, "PATH="+os.Getenv("PATH")) {
		t.Errorf("child PATH changed: %q", env)
	}
}

func TestNativeProgram(t *testing.T) {
	dir := t.TempDir()
	shim := filepath.Join(dir, "claude.cmd")
	if got := nativeProgram(shim); got != shim {
		t.Errorf("a .cmd with no package beside it became %q", got)
	}
	exe := filepath.Join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe")
	install(t, exe, "2.1.351", ownSigner)
	if got := nativeProgram(shim); got != exe {
		t.Errorf("npm's claude.cmd became %q, want %q", got, exe)
	}
	if plain := filepath.Join(dir, "claude.exe"); nativeProgram(plain) != plain {
		t.Error("a claude.exe is the program itself")
	}
}

// The Welcome page has the same two values: auxiliary/packages/mission/src/welcome/api.test.ts.
func TestOwnFolderAndPATH(t *testing.T) {
	const wantDir = `C:\Program Files\Trellis\claude`
	const wantPath = `C:\Windows\System32;C:\Windows;C:\Windows\System32\Wbem;C:\Windows\System32\WindowsPowerShell\v1.0;C:\Windows\System32\OpenSSH`
	if ownDir("") != wantDir || ownDir(`C:\Program Files`) != wantDir {
		t.Errorf("own folder %q", ownDir(""))
	}
	if ownPath("") != wantPath || ownPath(`C:\Windows`) != wantPath {
		t.Errorf("own PATH %q", ownPath(""))
	}
}
