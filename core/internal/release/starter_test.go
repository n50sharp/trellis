// The start file of the agent part on Linux. Design: docs/v1.5.0/ax13-linux-folders.md 5.3.
package release

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestStarterTexts(t *testing.T) {
	lines := strings.Split(LinuxStarter, "\n")
	if lines[0] != "#!/bin/sh" || !slices.Contains(lines, "# kheira-starter 2") {
		t.Errorf("the starter begins with %q", lines[:2])
	}
	for _, want := range []string{
		`"$B/trellisd" ctl slot-dir --sh`,
		"export TRELLIS_PANE_SOCKET TRELLIS_CANVAS_SOCKET\n",
		`export TRELLIS_AUX_STATE="$AGENT_STATE" TRELLIS_AUX_CONFIG="$AGENT_CONF"`,
		"/var/lib/trellis/aux/", "/etc/trellis/aux", "/run/trellis/aux", // the places of a 1.4.7 core
	} {
		if !strings.Contains(LinuxStarter, want) {
			t.Errorf("the starter lacks %q", want)
		}
	}
	// Lines 66-70 of docs/install/linux-agent-part.sh as shipped in 1.4.7.
	const shipped = "d1b7468bea929dcb44136bd9fb8ab25c07b0f20a8833145d089ccb4bcc231d11"
	if sum := sha256.Sum256([]byte(linuxStarter14)); hex.EncodeToString(sum[:]) != shipped {
		t.Errorf("linuxStarter14 has sha256 %x, not the shipped text", sum)
	}
}

func TestAsksTheCore(t *testing.T) {
	for _, tc := range []struct {
		name, text string
		want       bool
	}{
		{"starter 2", LinuxStarter, true},
		{"the mark ends the file", "#!/bin/sh\n# kheira-starter 2", true},
		{"starter 1.4.x", linuxStarter14, false},
		{"the mark in a longer line", "#!/bin/sh\n# kheira-starter 20\necho '# kheira-starter 2'\n", false},
		{"nothing", "", false},
	} {
		if got := asksTheCore(tc.text); got != tc.want {
			t.Errorf("%s: asksTheCore = %v, want %v", tc.name, got, tc.want)
		}
	}
}

// The starter really runs here, with its fixed folders replaced by temp ones and scripts for trellisd and node.
func TestStarterRuns(t *testing.T) {
	sh, err := exec.LookPath("sh")
	if err != nil || runtime.GOOS == "windows" {
		t.Skip("the starter is for Linux")
	}
	const node = "#!/bin/sh\nprintf '%s\\n' \"$@\"\n" +
		`echo "${TRELLIS_PANE_SOCKET-unset} ${TRELLIS_CANVAS_SOCKET-unset} $TRELLIS_AUX_STATE $TRELLIS_AUX_CONFIG"` + "\n"
	for _, tc := range []struct{ name, trellisd, want string }{
		{"the core answers", `#!/bin/sh
[ "$*" = "ctl slot-dir --sh" ] || exit 9
cat <<'END'
SLOTDIR='T/lib/auxiliary/a'
AGENT_STATE='T/lib/auxiliary/state'
AGENT_CONF='T/etc/auxiliary'
AGENT_RUN='T/run/auxiliary'
TRELLIS_PANE_SOCKET='T/run/auxiliary/pane.sock'
TRELLIS_CANVAS_SOCKET='T/run/auxiliary/canvas.sock'
END
`, `T/lib/auxiliary/a/node_modules/@trellis/aux-node/src/main.js
--socket
T/run/core/aux.sock
--aux-socket
T/run/auxiliary/aux.sock
--aux-config
T/etc/auxiliary
--aux-state
T/lib/auxiliary/state
--interval-ms
1000
T/run/auxiliary/pane.sock T/run/auxiliary/canvas.sock T/lib/auxiliary/state T/etc/auxiliary
`},
		{"a 1.4.7 core does not know the question", "#!/bin/sh\necho usage >&2\nexit 2\n", `T/lib/aux/b/node_modules/@trellis/aux-node/src/main.js
--socket
T/run/core/aux.sock
--aux-socket
T/run/aux/aux.sock
--aux-config
T/etc/aux
--aux-state
T/lib/aux/state
--interval-ms
1000
unset unset T/lib/aux/state T/etc/aux
`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tmp := t.TempDir()
			inTmp := func(text string) string { return strings.ReplaceAll(text, "T/", tmp+"/") }
			writeSlots(t, filepath.Join(tmp, "lib", "aux"), "1.4.7") // slot b is current
			starter := strings.NewReplacer("/opt/trellis/bin", tmp+"/bin", "/var/lib/trellis", tmp+"/lib",
				"/etc/trellis", tmp+"/etc", "/run/trellis", tmp+"/run").Replace(LinuxStarter)
			if err := os.Mkdir(filepath.Join(tmp, "bin"), 0o755); err != nil {
				t.Fatal(err)
			}
			for name, text := range map[string]string{"trellisd": inTmp(tc.trellisd), "node": node, "run": starter} {
				if err := os.WriteFile(filepath.Join(tmp, "bin", name), []byte(text), 0o755); err != nil {
					t.Fatal(err)
				}
			}
			cmd := exec.Command(sh, filepath.Join(tmp, "bin", "run"))
			cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
			if got, err := cmd.CombinedOutput(); err != nil || string(got) != inTmp(tc.want) {
				t.Fatalf("err=%v, got:\n%s\nwant:\n%s", err, got, inTmp(tc.want))
			}
		})
	}
}
