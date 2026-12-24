//go:build e2e && privileged

// Card ax17 (v1.5.0): a container laid out as 1.4.7 does it, then the core of this branch starts.
// Design: docs/v1.5.0/ax13-linux-folders.md 5.4 (C1 to C4), 5.5 point 3, 5.8 and 5.9.
//
// It needs LXD and TRELLIS_E2E_RELEASE_DIR (scripts/release.sh output with the .deb and the aux bundle): no tailnet,
// no model, no browser. See docs/e2e009.md.
package e2e009_test

import (
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
)

// The start file and the unit exactly as docs/install/linux-agent-part.sh of v1.4.7 writes them. They are copies on
// purpose: the script changes with 1.5.0, a 1.4.7 machine does not.
const (
	v147Starter = `#!/bin/sh
SLOT=$(sed -n 's/.*"current"[^"]*"\([ab]\)".*/\1/p' /var/lib/trellis/aux/state.json | head -1)
exec /opt/trellis/bin/node "/var/lib/trellis/aux/$SLOT/node_modules/@trellis/aux-node/src/main.js" \
	--socket /run/trellis/core/aux.sock --aux-socket /run/trellis/aux/aux.sock \
	--aux-config /etc/trellis/aux --aux-state /var/lib/trellis/aux/state --interval-ms 1000
`
	v147Unit = `[Unit]
Description=Kheira agent part
After=trellis-boot.service
Requires=trellis-boot.service

[Service]
ExecStart=/usr/local/sbin/trellis-aux-run
StandardOutput=append:/var/log/trellis/aux.log
StandardError=append:/var/log/trellis/aux.log
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
`
	// The agent's settings file as the same script writes it.
	v147Agent = `persona = "You are a Kheira minion agent. You do the owner's missions on this machine."
role = "tester"
model = "deepseek/deepseek-v4-flash-0731"
toolsets = ["files", "web", "memory", "history", "escalation", "pane", "skills"]
# Keep the agent part's profile upgrade (skills_home.ts upgradeOldToolsets) from adding default toolsets on start.
toolsets_locked = true
`
	v147StarterPath = "/usr/local/sbin/trellis-aux-run"
)

// The files whose content must survive, under the old and the new folder names.
var (
	v147Files  = []string{"/var/lib/trellis/aux/state/skills/ax17-skill/SKILL.md", "/etc/trellis/aux/agents/" + e9MinionAgent + ".toml", "/etc/trellis/aux/aux.toml"}
	movedFiles = []string{"/var/lib/trellis/auxiliary/state/skills/ax17-skill/SKILL.md", "/etc/trellis/auxiliary/agents/" + e9MinionAgent + ".toml", "/etc/trellis/auxiliary/auxiliary.toml"}
)

func TestE2E009AgentFoldersMove(t *testing.T) {
	requirePrivileged(t)
	if !lxdEnabled() {
		t.Skip("needs LXD (lxc)")
	}
	releaseDir := strings.TrimSpace(os.Getenv("TRELLIS_E2E_RELEASE_DIR"))
	if releaseDir == "" {
		t.Fatal("TRELLIS_E2E_RELEASE_DIR must be set (output of scripts/release.sh)")
	}

	t.Run("a standard 1.4.7 machine is moved", func(t *testing.T) {
		// The agent part is labelled 1.5.0 and confirmed: only then may aux.toml get its new name too.
		box := v147Machine(t, releaseDir, "1.5.0")
		before := boxHashes(t, box, v147Files)
		startV147Machine(t, box, "/run/trellis/auxiliary/aux.sock")

		for _, gone := range []string{"/var/lib/trellis/aux", "/etc/trellis/aux", "/run/trellis/aux", "/etc/trellis/auxiliary/aux.toml"} {
			if _, err := box.Exec("test", "-e", gone); err == nil {
				t.Errorf("%s is still there", gone)
			}
		}
		if after := boxHashes(t, box, movedFiles); after != before {
			t.Errorf("content changed in the move:\nbefore %s\nafter  %s", before, after)
		}
		box.MustExec(t, "grep", "-qx", "# kheira-starter 2", v147StarterPath)
		moves := folderMoves(t, box)
		if len(moves) != 1 || moves[0] != "[/var/lib/trellis/aux /etc/trellis/aux]" {
			t.Errorf("release.folders_moved events = %q, want one that names both old folders", moves)
		}
		journal := box.MustExec(t, "journalctl", "-u", "trellis-boot.service", "--no-pager", "-o", "cat")
		for _, line := range []string{"agent folders: moved", "settings file: aux.toml is now called auxiliary.toml"} {
			if !strings.Contains(journal, line) {
				t.Errorf("the core's log lacks %q", line)
			}
		}
	})

	t.Run("a kept core 1.4.7: nothing moves", func(t *testing.T) {
		box := v147Machine(t, releaseDir, "1.4.7")
		box.MustExec(t, "cp", "/opt/trellis/bin/trellisd", "/opt/trellis/bin/trellisd.lkg")
		box.WriteFile(t, "/opt/trellis/bin/trellisd.lkg.sig.json", []byte(`{"version":"1.4.7"}`), 0o644)
		watched := append([]string{v147StarterPath}, v147Files...)
		before := boxHashes(t, box, watched)
		startV147Machine(t, box, "/run/trellis/aux/aux.sock")

		if after := boxHashes(t, box, watched); after != before {
			t.Errorf("a file changed:\nbefore %s\nafter  %s", before, after)
		}
		for _, absent := range []string{"/var/lib/trellis/auxiliary", "/etc/trellis/auxiliary", "/run/trellis/auxiliary"} {
			if _, err := box.Exec("test", "-e", absent); err == nil {
				t.Errorf("%s was made", absent)
			}
		}
		if moves := folderMoves(t, box); len(moves) != 0 {
			t.Errorf("release.folders_moved events = %q, want none", moves)
		}
		journal := box.MustExec(t, "journalctl", "-u", "trellis-boot.service", "--no-pager", "-o", "cat")
		if !strings.Contains(journal, "agent folders: not moved: the kept core") {
			t.Error("the core's log does not say why nothing moved")
		}
	})
}

// v147Machine is a container with the old folders, an agent with its settings and a skill, the 1.4.7 start file and
// unit, and an agent bundle of this branch labelled auxVersion in the slots. Nothing runs yet.
func v147Machine(t *testing.T, releaseDir, auxVersion string) *lxdBox {
	t.Helper()
	box := launchLXDBox(t, resolveLXDImages()[0], testHostname("e9-mv"), false)
	t.Cleanup(func() { // runs before the box is deleted
		if t.Failed() {
			out, _ := box.Exec("sh", "-c", "journalctl -u trellis-boot -u trellis-aux --no-pager -n 60; tail -n 40 /var/log/trellis/aux.log")
			t.Log(out)
		}
	})
	box.PushFile(t, findLinuxDeb(t, releaseDir), "/tmp/trellis.deb")
	box.MustExec(t, "dpkg", "-i", "/tmp/trellis.deb") // starts nothing: there is no core.toml yet
	box.InstallNodeLibs(t)

	box.PushDir(t, stageSlots(t, releaseDir, auxVersion), "/var/lib/trellis/aux")
	box.MustExec(t, "sh", "-c", "chown -R root:root /var/lib/trellis/aux && chmod -R a+rX /var/lib/trellis/aux")
	box.MustExec(t, "install", "-m", "0755", "/var/lib/trellis/aux/a/node", "/opt/trellis/bin/node")

	box.MustExec(t, "/opt/trellis/bin/trellisd", "ctl", "agent", "create", "--state-dir", e9StateDir, "--ledger", e9StateDir+"/ledger.db", e9MinionAgent)
	box.MustExec(t, "mkdir", "-p", "/var/log/trellis")
	for i, text := range []string{
		"---\nname: ax17-skill\ndescription: a skill that must survive the move\n---\nKeep me.\n",
		v147Agent,
		"schema_version = 1\n",
	} {
		box.WriteFile(t, v147Files[i], []byte(text), 0o644)
	}
	box.WriteFile(t, "/etc/trellis/core.toml", []byte("# ax17 case: defaults\n"), 0o600)
	box.WriteFile(t, v147StarterPath, []byte(v147Starter), 0o755)
	box.WriteFile(t, "/etc/systemd/system/trellis-aux.service", []byte(v147Unit), 0o644)
	return box
}

// stageSlots makes a slots folder on the host from the release's aux bundle, confirmed in slot a under auxVersion.
func stageSlots(t *testing.T, releaseDir, auxVersion string) string {
	t.Helper()
	root := makeTempRoot(t, "trellis-test-e9-mv-")
	bundle := filepath.Join(root, "bundle")
	if err := os.MkdirAll(bundle, 0o755); err != nil {
		t.Fatal(err)
	}
	tar := filepath.Join(releaseDir, "aux-linux-"+runtime.GOARCH+".tar")
	if out, err := exec.Command("tar", "-C", bundle, "-xf", tar).CombinedOutput(); err != nil {
		t.Fatalf("unpack %s: %v\n%s", tar, err, out)
	}
	manifestPath := filepath.Join(bundle, release.ManifestFileName)
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	var manifest release.Manifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("%s: %v", manifestPath, err)
	}
	manifest.Version = auxVersion
	if raw, err = json.Marshal(manifest); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manifestPath, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	priv := mustGenKey(t)
	sig, err := envelope.SignArtifact(envelope.ArtifactSig{
		V: envelope.CurrentVersion, Kind: release.BundleKindAux, Name: "trellis-aux",
		Version: auxVersion, Expires: time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339),
	}, raw, "k1", priv)
	if err != nil {
		t.Fatal(err)
	}
	sigRaw, err := json.Marshal(sig)
	if err != nil {
		t.Fatal(err)
	}
	w, err := ledger.Open(filepath.Join(root, "host-ledger.db"), "host-e9-mv")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	relRoot := filepath.Join(root, "rel")
	mgr, err := release.NewManager(release.Config{Root: relRoot, Ledger: w, Principal: "admin",
		PinnedKey: priv.Public().(ed25519.PublicKey), PinnedKeyID: "k1", ProbationDuration: time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.Stage(bundle, sigRaw); err != nil {
		t.Fatalf("release.Stage: %v", err)
	}
	if err := mgr.Activate(); err != nil {
		t.Fatalf("release.Activate: %v", err)
	}
	time.Sleep(5 * time.Millisecond)
	if err := mgr.Healthy(); err != nil {
		t.Fatalf("release.Healthy: %v", err)
	}
	return release.SlotsDir(relRoot)
}

// startV147Machine enables both units and starts the core, as a machine start does, and waits until the core has
// started the agent part and it is connected with its socket at sock.
func startV147Machine(t *testing.T, box *lxdBox, sock string) {
	t.Helper()
	box.MustExec(t, "systemctl", "daemon-reload")
	box.MustExec(t, "systemctl", "enable", "trellis-aux.service") // not started: the core does that
	box.MustExec(t, "systemctl", "enable", "--now", "trellis-boot.service")
	waitUntil(t, 90*time.Second, box.Name+" agent part running with "+sock, func() bool {
		_, err := box.Exec("sh", "-c", fmt.Sprintf(
			"systemctl is-active -q trellis-aux.service && test -S %s && grep -q 'aux-node ready' /var/log/trellis/aux.log", sock))
		return err == nil
	})
}

// boxHashes is the sha256 of each file, in the order of paths and without the paths.
func boxHashes(t *testing.T, box *lxdBox, paths []string) string {
	t.Helper()
	var sums []string
	for _, p := range paths {
		sums = append(sums, strings.Fields(box.MustExec(t, "sha256sum", p))[0])
	}
	return strings.Join(sums, " ")
}

// folderMoves is the "moved" list of every release.folders_moved event on the box.
func folderMoves(t *testing.T, box *lxdBox) []string {
	t.Helper()
	var out []string
	for _, ev := range ofKind((&e9Rig{t: t}).boxLedgerAll(t, box), events.KindReleaseFoldersMoved) {
		out = append(out, fmt.Sprint(payloadOf(ev)["moved"]))
	}
	return out
}
