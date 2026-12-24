//go:build e2e && privileged

// LXD topology rig for e2e009 (specs/009-missions/spec.md "Environment"): one overlord container, two Linux minion
// containers joined with the install line, the host's tailnet identity as the owner on :4443, a scripted
// fake model upstream on the LXD bridge for the overlord planner and both minion agents, and the test app reached at
// TRELLIS_E2E_APP_ORIGIN through each minion's pane tunnel. Nothing here names an app.
package e2e009_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
)

type e9Minion struct {
	box    *lxdBox
	host   string
	nodeID string
}

type e9Rig struct {
	t           *testing.T
	env         e9Env
	root        string
	ov          *lxdBox
	mns         []*e9Minion
	ovNodeID    string
	ovAddr      string
	ovHost      string
	bridgeIP    string
	upstream    *fakeUpstream
	ownerClient *http.Client
	mission     missionSpec
	// auxPriv is the rig's release key (the aux slot pins its public half); the fleet tail signs its second bundle with it.
	auxPriv ed25519.PrivateKey
	// coexist is testdata/coexist.json: the neighbour service started on the overlord container before the install.
	coexist coexistSpec
	// ui records what the team showed for each minion while it joined with a labelled front-door line (ui_flow_test.go).
	ui uiJoinLog
}

func setupE9Rig(t *testing.T) *e9Rig {
	t.Helper()
	requirePrivileged(t)
	if !lxdEnabled() {
		t.Skip("e2e009 requires LXD (lxc)")
	}
	env := resolveE9Env(t)
	if len(env.images) == 0 {
		t.Fatal("no LXD images configured in TRELLIS_E2E_IMAGES")
	}
	spec, err := loadMissionSpec(env.missionFile)
	if err != nil {
		t.Fatalf("mission testdata %s: %v", env.missionFile, err)
	}
	root := makeTempRoot(t, "trellis-test-e9-")
	bridgeIP := lxdBridgeIPv4(t)
	upstream := startFakeUpstream(t, bridgeIP, func(_ *upstreamRequest, _ int) upstreamReply {
		return upstreamReply{Text: []string{"ok"}}
	})

	// Stage the aux bundle once on the host (release manager writes stage/activate to a host ledger, as e2e008).
	auxStage := filepath.Join(root, "aux-stage")
	priv := mustGenKey(t)
	pub := priv.Public().(ed25519.PublicKey)
	bundleDir, sig := stageAuxBundle009(t, env.auxDir, auxStage, "9.0.0", priv, env.nodeExe)
	relRoot := filepath.Join(root, "rel-stage")
	if err := os.MkdirAll(filepath.Join(relRoot, "core"), 0o755); err != nil {
		t.Fatal(err)
	}
	hostLedger, err := ledger.Open(filepath.Join(root, "host-ledger.db"), "host-e9")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	t.Cleanup(func() { _ = hostLedger.Close() })
	rmgr, err := release.NewManager(release.Config{
		Root: relRoot, Ledger: hostLedger, Principal: "admin",
		PinnedKey: pub, PinnedKeyID: "k1", ProbationDuration: time.Millisecond,
	})
	if err != nil {
		t.Fatalf("release.NewManager: %v", err)
	}
	if err := rmgr.Stage(bundleDir, sig); err != nil {
		t.Fatalf("release.Stage: %v", err)
	}
	if err := rmgr.Activate(); err != nil {
		t.Fatalf("release.Activate: %v", err)
	}
	time.Sleep(5 * time.Millisecond)
	_ = rmgr.Healthy()
	auxSlotLocal, err := rmgr.SlotDir(release.SlotA)
	if err != nil {
		t.Fatal(err)
	}
	auxStateJSON, err := os.ReadFile(filepath.Join(release.SlotsDir(relRoot), "state.json"))
	if err != nil {
		t.Fatal(err)
	}

	ovName := testHostname("e9-ov")
	mnNames := []string{testHostname("e9-mn1"), testHostname("e9-mn2")}

	rig := &e9Rig{
		t: t, env: env, root: root, ovHost: ovName, bridgeIP: bridgeIP, upstream: upstream,
		ownerClient: &http.Client{Timeout: 30 * time.Second}, mission: spec, auxPriv: priv, coexist: loadCoexist(t),
		mns: []*e9Minion{{host: mnNames[0]}, {host: mnNames[1]}},
	}

	// Launch the three containers concurrently.
	var wg sync.WaitGroup
	wg.Add(3)
	go func() { defer wg.Done(); rig.ov = launchLXDBox(t, env.images[0], ovName, false) }()
	for _, m := range rig.mns {
		go func(m *e9Minion) { defer wg.Done(); m.box = launchLXDBox(t, env.images[0], m.host, true) }(m)
	}
	wg.Wait()

	var prep sync.WaitGroup
	prep.Add(1 + len(rig.mns))
	go func() { defer prep.Done(); rig.setupOverlord(t, auxSlotLocal, auxStateJSON) }()
	for _, m := range rig.mns {
		go func(m *e9Minion) { defer prep.Done(); rig.prepareMinionBase(t, m, auxSlotLocal, auxStateJSON) }(m)
	}
	prep.Wait()

	// Join one minion at a time: the install line borrows a proxy device and /etc/hosts entry per minion.
	for _, m := range rig.mns {
		rig.joinAndStartMinion(t, m)
	}

	t.Cleanup(func() {
		for _, m := range rig.mns {
			logoutContainerTSNet(t, m.box, root, e9StateDir, m.host)
		}
		logoutContainerTSNet(t, rig.ov, root, e9StateDir, ovName)
	})

	// The test app must answer from every minion (through the host's LXD routing); a dead app is a setup failure.
	for _, m := range rig.mns {
		waitUntil(t, 30*time.Second, m.host+" reaches the test app", func() bool {
			_, err := m.box.Exec("curl", "-fsS", "-o", "/dev/null", "--max-time", "5", env.appOrigin+"/")
			return err == nil
		})
	}
	return rig
}

// stageAuxBundle009 stages the aux workspace (incl. @trellis/mission static assets) as a signed bundle.
func stageAuxBundle009(t *testing.T, auxDir, dst, version string, priv ed25519.PrivateKey, nodeExe string) (string, []byte) {
	t.Helper()
	dir, sig := stageAuxBundle009Base(t, auxDir, dst, version, priv, nodeExe)
	for _, rel := range []string{"packages/mission/static/operate.html", "packages/canvas/static/index.html"} {
		requireNonEmptyFile(t, "aux bundle "+rel, filepath.Join(dir, rel))
	}
	return dir, sig
}

func modelEgressConfig(bridgeIP string, port int, agent string) (cedar, egress, models string) {
	cedar = fmt.Sprintf(`
@id("e2e009-permit-model-upstream-%[1]s")
permit (
	principal == Agent::"%[1]s",
	action == Action::"net.request",
	resource is Resource
)
when {
	!(resource has scheme && resource.scheme == "tunnel") &&
	resource.host == "%[2]s" &&
	context.risk >= 1 &&
	context.risk <= 3
};
`, agent, bridgeIP)
	egress = fmt.Sprintf(`[profile.anthropic]
base_url = "http://%s:%d"
secret = "anthropic"
header = "x-api-key"
model = true
provider = "anthropic"
timeout_s = 60
agents = [%q]
`, bridgeIP, port, agent)
	models = fmt.Sprintf(`[model.%q]
provider = "anthropic"
api = "anthropic-messages"
egress_profile = "anthropic"
context_window = 200000
max_output = 4096
cost_input = 3.0
cost_output = 15.0
capabilities = ["text", "tools"]
`, e9ModelPrimary)
	return cedar, egress, models
}

func agentConfig(persona string, toolsets []string) string {
	q := make([]string, len(toolsets))
	for i, s := range toolsets {
		q[i] = fmt.Sprintf("%q", s)
	}
	return fmt.Sprintf(`persona = %q
role = "tester"
model = %q
toolsets = [%s]

[caps]
turns = 16
tool_calls = 40
input_tokens = 5000000
wall_s = 240
`, persona, e9ModelPrimary, strings.Join(q, ", "))
}

func (r *e9Rig) setupOverlord(t *testing.T, auxSlotLocal string, auxStateJSON []byte) {
	t.Helper()
	r.startNeighbour(t) // the neighbour runs before Trellis is installed
	deb := findLinuxDeb(t, r.env.releaseDir)
	r.ov.PushFile(t, deb, "/tmp/trellis.deb")
	r.ov.MustExec(t, "dpkg", "-i", "/tmp/trellis.deb")
	r.ov.MustExec(t, "rm", "-f", "/tmp/trellis.deb")

	r.ov.InstallNodeLibs(t)
	r.ov.PushFile(t, r.env.nodeExe, "/opt/trellis/bin/node")
	r.ov.MustExec(t, "chmod", "0755", "/opt/trellis/bin/node")
	r.ov.PushDir(t, auxSlotLocal, e9AuxSlotDir)
	r.ov.WriteFile(t, "/var/lib/trellis/aux/state.json", auxStateJSON, 0o644)
	r.ov.WriteFile(t, "/etc/trellis/owner-keys.json", r.ownerKeysJSON(t), 0o644)
	r.ov.MustExec(t, "chmod", "-R", "a+rX", "/var/lib/trellis/aux")

	getStage := filepath.Join(r.root, "ov-get")
	if err := stageGetDir(r.env.releaseDir, r.env.repoRoot, getStage); err != nil {
		t.Fatalf("stageGetDir: %v", err)
	}
	r.ov.PushDir(t, getStage, "/var/lib/trellis/get")

	ovKeyRaw, err := os.ReadFile(r.env.overlordKeyFile)
	if err != nil {
		t.Fatal(err)
	}
	r.ov.WriteFile(t, filepath.Join(e9StateDir, "fleetd", "authkey"), ovKeyRaw, 0o600)
	r.ov.MustExec(t, "mkdir", "-p", "/etc/trellis/aux/agents", "/var/lib/trellis/aux-state", "/var/log/trellis")
	r.ov.WriteFile(t, "/etc/trellis/aux/aux.toml", []byte("schema_version = 1\n[canvas]\nsocket = \""+e9CanvasSock+"\"\n[mission]\nenabled = true\ndefault_mode = \"supervisor\"\ndefault_sops = [\"sop-e2e-all\"]\n[updates]\ndir = \""+e9ReleasesDir+"\"\ndrain_s = 30\n"), 0o644)
	r.ov.MustExec(t, "mkdir", "-p", e9ReleasesDir)
	r.writeCoexist(t)
	r.ov.WriteFile(t, "/etc/trellis/aux/context.toml", []byte("schema_version = 1\n"), 0o644)

	coreToml := fmt.Sprintf(`[fleet]
enabled = true
hostname = %q
authkey_file = "%s/fleetd/authkey"
get_dir = "/var/lib/trellis/get"
owner_login = %q
heartbeat_s = 2
lease_s = 10
cred_ttl_s = 120
require_cred = true
`, r.ovHost, e9StateDir, r.env.ownerLogin)
	r.ov.WriteFile(t, "/etc/trellis/core.toml", []byte(coreToml), 0o600)
	r.ov.MustExec(t, "/opt/trellis/bin/trellisd", "role", "set", "overlord", "--state-dir", e9StateDir, "--ledger", e9StateDir+"/ledger.db")

	// The overlord planner is an ordinary agent turn (design decision 4) on the fake model.
	r.ov.MustExec(t, "/opt/trellis/bin/trellisd", "ctl", "agent", "create", "--state-dir", e9StateDir, "--ledger", e9StateDir+"/ledger.db", e9PlannerAgent)
	// The rig keeps scenarios 1 to 6 as they were by running every mission in supervisor with an allow-all SOP.
	// Seeded only after `ctl agent create`: agent creation owns the agent home and refuses one that already exists.
	sopMD, err := os.ReadFile(filepath.Join("testdata", "sop-e2e-all", "SKILL.md"))
	if err != nil {
		t.Fatal(err)
	}
	plannerHome := "/var/lib/trellis/agents/" + e9PlannerAgent
	r.ov.MustExec(t, "mkdir", "-p", plannerHome+"/skills/sop-e2e-all")
	r.ov.WriteFile(t, plannerHome+"/skills/sop-e2e-all/SKILL.md", sopMD, 0o644)
	r.ov.MustExec(t, "chown", "-R", "--reference="+plannerHome, plannerHome+"/skills")
	r.ov.MustExec(t, "sh", "-c", fmt.Sprintf("printf 'e9-secret-key\\n' | /opt/trellis/bin/trellisd ctl secret put anthropic --scope node --state-dir %s", e9StateDir))
	cedar, egress, models := modelEgressConfig(r.bridgeIP, r.upstream.Port(), e9PlannerAgent)
	basePolicy, err := os.ReadFile(filepath.Join(r.env.policyDir, "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	basePolicy = uiJoinAsksPolicy(basePolicy)
	// The overlord's bundle also carries the minions' permits: a rules publish or rollback replaces a minion's
	// whole bundle with the overlord's, and the minions must keep their model and app access through it.
	minionCedar, _, _ := r.minionPermits()
	r.ov.WriteFile(t, "/etc/trellis/policy/default.cedar", append(append(basePolicy, []byte(cedar)...), []byte(minionCedar)...), 0o644)
	r.ov.WriteFile(t, "/etc/trellis/egress.toml", []byte(egress), 0o644)
	r.ov.WriteFile(t, "/etc/trellis/aux/models.toml", []byte(models), 0o644)
	r.ov.WriteFile(t, "/etc/trellis/aux/agents/"+e9PlannerAgent+".toml",
		[]byte(agentConfig("You are the trellis spec-009 e2e overlord planner.", []string{"memory", "history"})), 0o644)

	writeContainerAuxUnit(t, r.ov) // before the first start: the core moves no folder of a hand-made starter
	r.ov.MustExec(t, "systemctl", "daemon-reload")
	r.ov.MustExec(t, "systemctl", "enable", "--now", "trellis-boot.service")

	waitUntil(t, 45*time.Second, "overlord realm active", func() bool {
		out, err := r.ov.Exec("/opt/trellis/bin/trellisd", "realm", "status", "--state-dir", e9StateDir)
		if err != nil {
			return false
		}
		var st fleetd.RealmStatus
		if json.Unmarshal([]byte(out), &st) != nil {
			return false
		}
		if st.State == "active" && st.Addr != "" {
			r.ovAddr = st.Addr
			return true
		}
		return false
	})
	stOut := r.ovCallAdmin(t, "fleet.status", nil)
	var fst fleetd.Status
	_ = json.Unmarshal(stOut, &fst)
	r.ovNodeID = fst.NodeID

	startContainerAuxService(t, r.ov)
}

func (r *e9Rig) prepareMinionBase(t *testing.T, m *e9Minion, auxSlotLocal string, auxStateJSON []byte) {
	t.Helper()
	m.box.MustExec(t, "sh", "-c",
		"export DEBIAN_FRONTEND=noninteractive && "+
			"apt-get update -qq && "+
			"apt-get install -y -qq curl ca-certificates bubblewrap fonts-dejavu-core iproute2 procps "+
			"libnss3 libnspr4 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 "+
			"libgbm1 libpango-1.0-0 libcairo2 libxshmfence1 libdbus-1-3 libexpat1 libxcb1 libx11-6 libxext6 libglib2.0-0 && "+
			"(apt-get install -y -qq libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libasound2t64 || "+
			"apt-get install -y -qq libatk1.0-0 libatk-bridge2.0-0 libcups2 libasound2)")

	m.box.InstallNodeLibs(t)
	m.box.PushFile(t, r.env.nodeExe, "/opt/trellis/bin/node")
	m.box.MustExec(t, "chmod", "0755", "/opt/trellis/bin/node")
	m.box.PushDir(t, r.env.chromeDir, e9ChromeDir)
	m.box.MustExec(t, "chmod", "-R", "a+rX", e9ChromeDir)
	m.box.MustExec(t, "chmod", "0755", e9ChromeBin)
	m.box.MustExec(t, e9ChromeBin, "--version")

	m.box.PushDir(t, auxSlotLocal, e9AuxSlotDir)
	m.box.WriteFile(t, "/var/lib/trellis/aux/state.json", auxStateJSON, 0o644)
	m.box.WriteFile(t, "/etc/trellis/owner-keys.json", r.ownerKeysJSON(t), 0o644)
	m.box.MustExec(t, "chmod", "-R", "a+rX", "/var/lib/trellis/aux")
	writeContainerAuxUnit(t, m.box) // before the install line first starts the core
}

func (r *e9Rig) joinAndStartMinion(t *testing.T, m *e9Minion) {
	t.Helper()
	keyRaw, err := os.ReadFile(r.env.minionAuthFile)
	if err != nil {
		t.Fatal(err)
	}
	idx := 0
	for i, mm := range r.mns {
		if mm == m {
			idx = i
		}
	}
	// With the UI flow on, the line is minted by the front door with the team member's label.
	line := r.uiInstallLine(t, idx, strings.TrimSpace(string(keyRaw)))
	if line == "" {
		r.ov.WriteFile(t, "/tmp/e9-mn-authkey", keyRaw, 0o600)
		line = strings.TrimSpace(r.ov.MustExec(t, "/opt/trellis/bin/trellisd", "node", "invite", "--os", "linux",
			"--state-dir", e9StateDir, "--ledger", e9StateDir+"/ledger.db", "--admin-socket", e9CoreAdminEP,
			"--authkey-file", "/tmp/e9-mn-authkey"))
		r.ov.MustExec(t, "rm", "-f", "/tmp/e9-mn-authkey")
	}

	_, jarg, err := extractJoinArg(line)
	if err != nil {
		t.Fatalf("parse invite line (%s): %v", redactInstallLine(line), err)
	}
	getHost, getPort, err := parseGetURLHostPort(jarg.GetURL)
	if err != nil {
		t.Fatalf("parse get_url: %v", err)
	}

	paneToml := fmt.Sprintf("[pane]\nenabled = true\nchromium_path = %q\nchromium_sha256 = %q\n", e9ChromeBin, r.env.chromeSHA256)
	m.box.WriteFile(t, "/etc/trellis/core.toml", []byte(paneToml), 0o600)

	proxyDev := "trellis-get"
	m.box.AddProxyDevice(t, proxyDev, "127.0.0.1:"+getPort, net.JoinHostPort(r.ovAddr, getPort))
	shortHost := strings.Split(getHost, ".")[0]
	hostsLine := fmt.Sprintf("127.0.0.1 %s %s # trellis-e9-tmp", getHost, shortHost)
	m.box.MustExec(t, "sh", "-c", fmt.Sprintf("cp /etc/hosts /etc/hosts.e9bak && printf '%%s\\n' %q >> /etc/hosts", hostsLine))
	cleanupProxy := func() {
		_, _ = m.box.Exec("sh", "-c", "if [ -f /etc/hosts.e9bak ]; then mv /etc/hosts.e9bak /etc/hosts; fi")
		m.box.RemoveDevice(proxyDev)
	}
	t.Cleanup(cleanupProxy)

	pasteCmd := strings.ReplaceAll(line, "&& sudo sh ", "&& sh ")
	start := time.Now()
	out, err := m.box.Exec("sh", "-c", pasteCmd)
	// Exit 8 is "installed and running, quarantined until the owner approves" (packaging/get/README.md): with the UI
	// flow on the join waits for the owner's approval from the Team page (uiApprove below), so it is not a failure.
	if err != nil && !(r.uiOn() && strings.Contains(err.Error(), "exit status 8") && strings.Contains(out, "quarantined")) {
		t.Fatalf("%s: pasted Linux install line failed (%v, %s):\n%s", m.host, err, time.Since(start), redactInstallLine(out))
	}
	cleanupProxy()
	m.box.MustExec(t, "sh", "-c", "chmod -R a+rX /opt/trellis 2>/dev/null || true")

	if r.uiOn() && idx <= 1 {
		// A quarantined node has no fleetd/node_id yet; the Team page names it as soon as it knocks.
		waitUntil(t, 60*time.Second, fmt.Sprintf("team member %d knocked with a node id", idx+1), func() bool {
			_, id, _ := r.uiTeamState(t, idx)
			m.nodeID = id
			return id != ""
		})
	} else {
		m.nodeID = strings.TrimSpace(m.box.MustExec(t, "cat", e9StateDir+"/fleetd/node_id"))
	}
	if m.nodeID == "" {
		t.Fatalf("%s missing fleetd/node_id after join", m.host)
	}
	r.uiApprove(t, idx, m.nodeID)
	r.ov.MustExec(t, "/opt/trellis/bin/trellisd", "node", "scope", m.nodeID, "add", "work",
		"--state-dir", e9StateDir, "--ledger", e9StateDir+"/ledger.db", "--admin-socket", e9CoreAdminEP)

	m.box.MustExec(t, "systemctl", "stop", "trellis-boot.service")
	// The LXD base image runs its own sshd on 0.0.0.0:22; scenario 4 checks that the minion (Trellis) opens no
	// inbound port, so the image's sshd is not left listening (lxc exec reaches the container without it).
	m.box.MustExec(t, "sh", "-c", "systemctl disable --now ssh.socket ssh.service 2>/dev/null; systemctl stop ssh 2>/dev/null; true")
	m.box.MustExec(t, "/opt/trellis/bin/trellisd", "ctl", "agent", "create", "--state-dir", e9StateDir, "--ledger", e9StateDir+"/ledger.db", e9MinionAgent)
	m.box.MustExec(t, "sh", "-c", fmt.Sprintf("printf 'e9-secret-key\\n' | /opt/trellis/bin/trellisd ctl secret put anthropic --scope node --state-dir %s", e9StateDir))

	basePolicy, err := os.ReadFile(filepath.Join(r.env.policyDir, "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	cedar, egress, models := r.minionPermits()
	m.box.WriteFile(t, "/etc/trellis/policy/default.cedar", append(basePolicy, []byte(cedar)...), 0o644)
	m.box.WriteFile(t, "/etc/trellis/egress.toml", []byte(egress), 0o644)
	m.box.WriteFile(t, "/etc/trellis/sandbox.toml", []byte("schema_version = 1\n\n[linux]\nmode = \"auto\"\n"), 0o644)
	m.box.MustExec(t, "mkdir", "-p", "/etc/trellis/aux/agents", "/var/lib/trellis/aux-state", "/var/log/trellis")
	m.box.WriteFile(t, "/etc/trellis/aux/models.toml", []byte(models), 0o644)
	m.box.WriteFile(t, "/etc/trellis/aux/agents/"+e9MinionAgent+".toml",
		[]byte(agentConfig("You are the trellis spec-009 e2e minion agent.", []string{"files", "web", "memory", "history", "escalation", "pane", "skills"})), 0o644)
	m.box.WriteFile(t, "/etc/trellis/aux/context.toml", []byte("schema_version = 1\n[handover]\ndaily = \"03:00\"\n"), 0o644)

	m.box.MustExec(t, "systemctl", "start", "trellis-boot.service")
	waitUntil(t, 45*time.Second, m.host+" link up", func() bool {
		raw, err := callBoxRPC(m.box, e9CoreAdminEP, true, "fleet.status", nil)
		if err != nil {
			return false
		}
		var st fleetd.Status
		return json.Unmarshal(raw, &st) == nil && st.Link == "up"
	})
	startContainerAuxService(t, m.box)
}

// writeContainerAuxUnit writes the rig's own unit and start file, neither enabled nor started. The start file is made
// by hand, so the core leaves the old folder names as they are (docs/v1.5.0/ax13-linux-folders.md 5.4, C3).
func writeContainerAuxUnit(t *testing.T, box *lxdBox) {
	t.Helper()
	// The unit starts aux from the slot the core says is current, as trellis-boot does: after a signed rollout flips
	// the pointer, a restart must not bring back the old slot (core refuses agent argv outside the active slot).
	run := fmt.Sprintf(`#!/bin/sh
slot=$(cat %[1]s 2>/dev/null || true)
case "$slot" in a|b) ;; *) slot=a ;; esac
exec /opt/trellis/bin/node %[2]s/$slot/packages/aux-node/src/main.ts --socket %[3]s --aux-socket %[4]s --aux-config /etc/trellis/aux --aux-state /var/lib/trellis/aux-state --interval-ms 1000
`, strings.TrimSuffix(e9AuxSlotDir, "/a")+"/current", strings.TrimSuffix(e9AuxSlotDir, "/a"), e9CoreAuxEP, e9AuxEP)
	box.WriteFile(t, "/opt/trellis/bin/aux-run.sh", []byte(run), 0o755)
	unit := fmt.Sprintf(`[Unit]
Description=Trellis Aux Service
After=trellis-boot.service
Requires=trellis-boot.service

[Service]
Type=simple
ExecStart=/opt/trellis/bin/aux-run.sh
StandardOutput=append:%s
StandardError=append:%s
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
`, e9AuxLog, e9AuxLog)
	box.WriteFile(t, "/etc/systemd/system/trellis-aux.service", []byte(unit), 0o644)
}

func startContainerAuxService(t *testing.T, box *lxdBox) {
	t.Helper()
	box.MustExec(t, "systemctl", "daemon-reload")
	box.MustExec(t, "systemctl", "enable", "--now", "trellis-aux.service")
	waitUntil(t, 30*time.Second, box.Name+" aux.v1 socket ready", func() bool {
		_, err := box.Exec("test", "-S", e9AuxEP)
		return err == nil
	})
}

func (r *e9Rig) ovCallAdmin(t *testing.T, method string, params any) json.RawMessage {
	t.Helper()
	res, err := callBoxRPC(r.ov, e9CoreAdminEP, true, method, params)
	if err != nil {
		t.Fatalf("ov %s: %v", method, err)
	}
	return res
}

// ownerJSON is the owner's browser: the host's own tailnet identity calling the overlord front door on :4443.
func (r *e9Rig) ownerJSON(t *testing.T, method, path string, body any) (int, []byte) {
	t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, r.canvasURL(path), rd)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := r.ownerClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

// ownerOK decodes a 2xx owner response into out (nil to ignore the body).
func (r *e9Rig) ownerOK(t *testing.T, method, path string, body, out any) {
	t.Helper()
	code, b := r.ownerJSON(t, method, path, body)
	if code/100 != 2 {
		t.Fatalf("%s %s: status %d: %s", method, path, code, string(b))
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatalf("%s %s: decode: %v (%s)", method, path, err, string(b))
		}
	}
}

// openCanvasStream opens the canvas stream of a minion's pane through the front door (the owner's view).
func (r *e9Rig) openCanvasStream(t *testing.T, ctx context.Context, nodeID, paneID string) (*http.Response, *canvasStreamReader) {
	t.Helper()
	u := r.canvasURL(fmt.Sprintf("/canvas/%s/%s/stream?profile=full", url.PathEscape(nodeID), url.PathEscape(paneID)))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := (&http.Client{}).Do(req)
	if err != nil {
		t.Fatalf("open stream %s: %v", u, err)
	}
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		t.Fatalf("GET %s status=%d body=%s", u, resp.StatusCode, string(b))
	}
	return resp, newCanvasStreamReader(resp.Body)
}

// --- fleet tail rig parts: the coexistence neighbour and the releases dir -------------------------------------

// e9ReleasesDir is the overlord's [updates] dir: signed releases (scripts/release.sh output dirs) are dropped here.
const e9ReleasesDir = "/var/lib/trellis/releases"

type coexistNeighbour struct {
	Name   string `json:"name"`
	Health string `json:"health_url"`
	Unit   string `json:"unit"`
	Port   int    `json:"port"`
}

// coexistSpec is testdata/coexist.json, the file `trellisd doctor` reads (/etc/trellis/coexist.json). The neighbour is
// data: no card or test names a real service.
type coexistSpec struct {
	Neighbours []coexistNeighbour `json:"neighbours"`
}

func loadCoexist(t *testing.T) coexistSpec {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "coexist.json"))
	if err != nil {
		t.Fatalf("coexist testdata: %v", err)
	}
	var c coexistSpec
	if err := json.Unmarshal(raw, &c); err != nil || len(c.Neighbours) == 0 {
		t.Fatalf("coexist testdata: %v (%d neighbours)", err, len(c.Neighbours))
	}
	return c
}

// startNeighbour runs each listed neighbour on the overlord container as a loopback HTTP server in a transient unit.
func (r *e9Rig) startNeighbour(t *testing.T) {
	t.Helper()
	for _, n := range r.coexist.Neighbours {
		unit := strings.TrimSuffix(n.Unit, ".service")
		r.ov.MustExec(t, "sh", "-c", fmt.Sprintf(
			"command -v python3 >/dev/null || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3 >/dev/null); "+
				"mkdir -p /srv/%[1]s && systemd-run --quiet --unit %[1]s python3 -m http.server %[2]d --bind 127.0.0.1 --directory /srv/%[1]s", unit, n.Port))
		waitUntil(t, 30*time.Second, "neighbour "+n.Name+" answers", func() bool {
			_, err := r.ov.Exec("curl", "-fsS", "-o", "/dev/null", "--max-time", "3", n.Health)
			return err == nil
		})
	}
}

// writeCoexist puts the neighbour list next to core.toml for `trellisd doctor`.
func (r *e9Rig) writeCoexist(t *testing.T) {
	t.Helper()
	b, _ := json.Marshal(r.coexist)
	r.ov.WriteFile(t, "/etc/trellis/coexist.json", b, 0o644)
}

// minionPermits is what a minion's policy adds on top of the packaged rules (the model upstream and the app tunnel),
// with its egress and models config. A rules publish replaces the minion's whole bundle with the overlord's, so
// the fleet-tail draft is built on the overlord's rules plus this, or the minions could no longer reach the model.
func (r *e9Rig) minionPermits() (cedar, egress, models string) {
	cedar, egress, models = modelEgressConfig(r.bridgeIP, r.upstream.Port(), e9MinionAgent)
	appHost, appPort := originHostPort(r.env.appOrigin)
	cedar += fmt.Sprintf(`
@id("e2e009-permit-app-tunnel")
permit (
	principal == Agent::"%s",
	action == Action::"net.request",
	resource is Resource
)
when {
	resource has scheme &&
	resource.scheme == "tunnel" &&
	resource.host == "%s" &&
	(! (resource has port) || resource.port == "%s") &&
	context.risk >= 1 &&
	context.risk <= 3
};
`, e9MinionAgent, appHost, appPort)

	return cedar, egress, models
}

// uiOn reports whether the UI flow labels and holds joins for approval.
func (r *e9Rig) uiOn() bool {
	r.ui.mu.Lock()
	defer r.ui.mu.Unlock()
	return r.ui.on
}

// ownerKeysJSON is the node's owner-keys.json: the rig's release key under the id its bundles are signed with (k1).
// trellisd serve trusts it for release.apply, as the install line's owner-keys.json does on a real node.
func (r *e9Rig) ownerKeysJSON(t *testing.T) []byte {
	t.Helper()
	b, err := json.Marshal(map[string]any{"keys": map[string]ed25519.PublicKey{"k1": r.auxPriv.Public().(ed25519.PublicKey)}})
	if err != nil {
		t.Fatal(err)
	}
	return b
}
