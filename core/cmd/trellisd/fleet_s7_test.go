package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
)

func testAdminArgs(ep string) []string {
	if runtime.GOOS == "windows" {
		return []string{"--admin-pipe", ep}
	}
	return []string{"--admin-socket", ep}
}

func testEPArgs(ep string) (sock, pipe string) {
	if runtime.GOOS == "windows" {
		return "", ep
	}
	return ep, ""
}

func startTestServeNode(t *testing.T, args []string) (cancel context.CancelFunc, done <-chan struct{}, exitCode func() int, stderr *bytes.Buffer) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	var outBuf, errBuf bytes.Buffer
	doneCh := make(chan struct{})
	var codeMu sync.Mutex
	code := -1
	pr, pw := io.Pipe()
	go func() {
		defer close(doneCh)
		defer pw.Close()
		c := runContext(ctx, args, pw, &errBuf)
		codeMu.Lock()
		code = c
		codeMu.Unlock()
	}()
	getCode := func() int {
		codeMu.Lock()
		defer codeMu.Unlock()
		return code
	}
	ready := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(pr)
		for sc.Scan() {
			line := sc.Text()
			if line == "READY" {
				ready <- line
			}
			outBuf.WriteString(line + "\n")
		}
	}()
	select {
	case <-ready:
	case <-doneCh:
		cancel()
		t.Fatalf("serve %v exited early (%d): stderr=%s", args, getCode(), errBuf.String())
	case <-time.After(5 * time.Second):
		cancel()
		t.Fatalf("serve %v did not print READY: stderr=%s", args, errBuf.String())
	}
	return cancel, doneCh, getCode, &errBuf
}

func stopTestServe(t *testing.T, cancel context.CancelFunc, done <-chan struct{}, exitCode func() int, stderr *bytes.Buffer) {
	t.Helper()
	cancel()
	select {
	case <-done:
		if code := exitCode(); code != 0 {
			t.Fatalf("serve exited %d: %s", code, stderr.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not exit")
	}
}

func writeTestGetDir(t *testing.T) (dir, shSHA, psSHA, sumsSHA string) {
	t.Helper()
	dir = t.TempDir()
	sh := []byte("#!/bin/sh\necho ok\n")
	ps := []byte("Write-Output ok\n")
	if err := os.WriteFile(filepath.Join(dir, "install.sh"), sh, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "install.ps1"), ps, 0o600); err != nil {
		t.Fatal(err)
	}
	shSum := sha256.Sum256(sh)
	psSum := sha256.Sum256(ps)
	shSHA = hex.EncodeToString(shSum[:])
	psSHA = hex.EncodeToString(psSum[:])
	sums := []byte(fmt.Sprintf("%s  install.sh\n%s  install.ps1\n", shSHA, psSHA))
	if err := os.WriteFile(filepath.Join(dir, "SHA256SUMS"), sums, 0o600); err != nil {
		t.Fatal(err)
	}
	sSum := sha256.Sum256(sums)
	sumsSHA = hex.EncodeToString(sSum[:])
	return dir, shSHA, psSHA, sumsSHA
}

type testJoinArg struct {
	V               int    `json:"v"`
	GetURL          string `json:"get_url"`
	OverlordHost    string `json:"overlord_host"`
	OverlordNodeKey string `json:"overlord_node_key"`
	RealmID         string `json:"realm_id"`
	RealmPub        string `json:"realm_pub"`
	Epoch           int64  `json:"epoch"`
	SumsSHA256      string `json:"sums_sha256"`
	Invite          string `json:"invite"`
	AuthKey         string `json:"authkey"`
	OS              string `json:"os"`
}

func decodeJoinArg(t *testing.T, arg string) testJoinArg {
	t.Helper()
	raw, ok := strings.CutPrefix(arg, "t7.")
	if !ok {
		t.Fatalf("bad join arg %q", arg)
	}
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		t.Fatalf("b64 decode %q: %v", arg, err)
	}
	var j testJoinArg
	if err := json.Unmarshal(b, &j); err != nil {
		t.Fatalf("json %q: %v", string(b), err)
	}
	return j
}

// TestFleetS7Integration exercises the full join-and-trust flow through trellisd serve + CLI on FakeNet:
// invite, /get/, join approve, credential admission on, link up, scope set, rotate-key, revoke,
// disconnected, reinstall with same host giving duplicate_of, orphan keeping an escalation pending,
// and recovery running it.
func TestFleetS7Integration(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })
	origAdminFn := adminPrincipalFn
	adminPrincipalFn = func(api.Peer) (string, error) { return "admin", nil }
	t.Cleanup(func() { adminPrincipalFn = origAdminFn })
	origPrincipalFn := servePrincipalFn
	var curPrincipal atomic.Value
	curPrincipal.Store("aux")
	servePrincipalFn = func(int) func(api.Peer) (string, error) {
		return func(api.Peer) (string, error) { return curPrincipal.Load().(string), nil }
	}
	t.Cleanup(func() { servePrincipalFn = origPrincipalFn })

	fn := tailnet.NewFakeNet()
	var mu sync.Mutex
	nodeByDir := map[string]*tailnet.FakeNode{}
	newFleetNode = func(c tailnet.Config) (tailnet.Node, error) {
		mu.Lock()
		defer mu.Unlock()
		if n := nodeByDir[c.StateDir]; n != nil {
			// If closed (overlord restart), re-register a live FakeNode with the same Peer identity.
			p := n.Self()
			if err := n.Start(context.Background()); err != nil {
				n = fn.AddNode(p)
				nodeByDir[c.StateDir] = n
			}
			return n, nil
		}
		return nil, fmt.Errorf("no fake node for %s", c.StateDir)
	}
	t.Cleanup(func() { newFleetNode = nil })

	getDir, shSHA, psSHA, sumsSHA := writeTestGetDir(t)
	akFile := filepath.Join(t.TempDir(), "pending.authkey")
	if err := os.WriteFile(akFile, []byte("tskey-auth-test-pending\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	ovDir := filepath.Join(t.TempDir(), "ov")
	ovNode := fn.AddNode(tailnet.Peer{Host: "trellis-overlord-o", Tags: []string{tailnet.TagOverlord}, Online: true})
	nodeByDir[ovDir] = ovNode

	ovCfg := filepath.Join(ovDir, "core.toml")
	if err := os.MkdirAll(ovDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ovCfg, []byte(fmt.Sprintf(
		"[fleet]\nenabled = true\nhostname = \"o\"\nheartbeat_s = 1\nlease_s = 1\ncred_ttl_s = 60\nrequire_cred = true\nget_dir = %q\n",
		getDir)), 0o600); err != nil {
		t.Fatal(err)
	}
	_, ovSock := testCtlEndpoint(t)
	_, ovAdmin := testCtlEndpoint(t)
	ovFlag := "--socket"
	if runtime.GOOS == "windows" {
		ovFlag = "--pipe"
	}
	policyDir := filepath.Join("..", "..", "..", "policy")
	ovArgs := append([]string{
		"serve", "--state-dir", ovDir, "--ledger", filepath.Join(ovDir, "ledger.db"),
		"--policy", policyDir, "--core-config", ovCfg, "--role", "overlord", ovFlag, ovSock,
	}, testAdminArgs(ovAdmin)...)
	ovCancel, ovDone, ovCode, ovErr := startTestServeNode(t, ovArgs)
	t.Cleanup(func() { ovCancel(); <-ovDone })

	// Wait for overlord realm active.
	ovASock, ovAPipe := testEPArgs(ovAdmin)
	var rst fleetd.RealmStatus
	deadline := time.Now().Add(5 * time.Second)
	for {
		if callCoreRPC(ovASock, ovAPipe, "realm.status", nil, &rst) == nil && rst.State == string(realm.StateActive) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("overlord realm not active: %+v", rst)
		}
		time.Sleep(20 * time.Millisecond)
	}

	// Refuse group/world-readable authkey on Linux.
	if runtime.GOOS != "windows" {
		badAK := filepath.Join(t.TempDir(), "bad.authkey")
		_ = os.WriteFile(badAK, []byte("tskey-bad\n"), 0o644)
		if code, _, errOut := runCmd(t, append([]string{"node", "invite", "--state-dir", ovDir,
			"--core-config", ovCfg, "--authkey-file", badAK}, testAdminArgs(ovAdmin)...)...); code == 0 || !strings.Contains(errOut, errs.E_FORBIDDEN) {
			t.Fatalf("bad authkey perm code=%d stderr=%q", code, errOut)
		}
	}

	// 1. Invite (Linux and Windows line formats).
	code, linLine, errOut := runCmd(t, append([]string{"node", "invite", "--os", "linux", "--state-dir", ovDir,
		"--core-config", ovCfg, "--authkey-file", akFile}, testAdminArgs(ovAdmin)...)...)
	if code != 0 {
		t.Fatalf("node invite linux failed (%d): %s", code, errOut)
	}
	linLine = strings.TrimSpace(linLine)
	fields := strings.Fields(linLine)
	joinStr := fields[len(fields)-1]
	j := decodeJoinArg(t, joinStr)
	wantPrefix := fmt.Sprintf(`curl -fsSL %s/install.sh -o /tmp/trellis-install.sh && echo "%s  /tmp/trellis-install.sh" | sha256sum -c - && sudo sh /tmp/trellis-install.sh `,
		j.GetURL, shSHA)
	if !strings.HasPrefix(linLine, wantPrefix) || j.V != 1 || j.OS != "linux" || j.SumsSHA256 != sumsSHA || j.Invite == "" || j.AuthKey != "tskey-auth-test-pending" {
		t.Fatalf("linux invite mismatch: line=%q j=%+v", linLine, j)
	}

	code, winLine, errOut := runCmd(t, append([]string{"node", "invite", "--os", "windows", "--state-dir", ovDir,
		"--core-config", ovCfg, "--authkey-file", akFile}, testAdminArgs(ovAdmin)...)...)
	if code != 0 || !strings.Contains(winLine, psSHA) || !strings.Contains(winLine, "Invoke-WebRequest") {
		t.Fatalf("node invite windows failed (%d): out=%q err=%q", code, winLine, errOut)
	}

	// Verify /get/install.sh over FakeNet.
	ovAddr, _ := ovNode.Self().Addr()
	probeNode := fn.AddNode(tailnet.Peer{Host: "trellis-m-probe", Tags: []string{tailnet.TagPending}, Online: true})
	hc := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, a string) (net.Conn, error) {
		return probeNode.Dial(ctx, "tcp", a)
	}}}
	resp, err := hc.Get(fmt.Sprintf("http://%s:%s/get/install.sh", ovAddr.String(), fleetd.PortFrontDoor))
	if err != nil || resp.StatusCode != 200 || resp.Header.Get("ETag") != `"`+shSHA+`"` {
		t.Fatalf("GET /get/install.sh: err=%v resp=%+v", err, resp)
	}
	_ = resp.Body.Close()

	// 2. Minion 1 joins with invite, credential admission on -> active, link up.
	mn1Dir := filepath.Join(t.TempDir(), "mn1")
	if _, err := vault.Open(mn1Dir); err != nil {
		t.Fatal(err)
	}
	mn1Node := fn.AddNode(tailnet.Peer{Host: "box1", Tags: []string{tailnet.TagPending}, Online: true})
	nodeByDir[mn1Dir] = mn1Node
	pinFile := filepath.Join(t.TempDir(), "pin.json")
	if err := os.WriteFile(pinFile, []byte(fmt.Sprintf(
		`{"realm_id":%q,"realm_pub":%q,"epoch":%d,"overlord_node_key":%q,"overlord_addr":%q,"overlord_host":%q}`,
		j.RealmID, j.RealmPub, j.Epoch, j.OverlordNodeKey, ovAddr.String(), j.OverlordHost)), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mn1Dir, pinFile, false); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(mn1Dir, "fleetd"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(mn1Dir, "fleetd", "invite"), []byte(j.Invite), 0o600); err != nil {
		t.Fatal(err)
	}
	mn1AK := filepath.Join(mn1Dir, "fleetd", "authkey")
	if err := os.WriteFile(mn1AK, []byte(j.AuthKey), 0o600); err != nil {
		t.Fatal(err)
	}
	mn1Cfg := filepath.Join(mn1Dir, "core.toml")
	if err := os.WriteFile(mn1Cfg, []byte(fmt.Sprintf(
		"[fleet]\nenabled = true\nhostname = \"box1\"\nheartbeat_s = 1\nlease_s = 1\nrequire_cred = true\nauthkey_file = %q\n", mn1AK)), 0o600); err != nil {
		t.Fatal(err)
	}
	_, mn1Sock := testCtlEndpoint(t)
	_, mn1Admin := testCtlEndpoint(t)
	mn1Cancel, mn1Done, mn1Code, mn1Err := startTestServeNode(t, append([]string{
		"serve", "--state-dir", mn1Dir, "--ledger", filepath.Join(mn1Dir, "ledger.db"),
		"--policy", policyDir, "--core-config", mn1Cfg, "--role", "minion", ovFlag, mn1Sock,
	}, testAdminArgs(mn1Admin)...))
	t.Cleanup(func() { mn1Cancel(); <-mn1Done })

	mn1ASock, mn1APipe := testEPArgs(mn1Admin)
	var m1ID string
	deadline = time.Now().Add(10 * time.Second)
	for {
		var st fleetd.Status
		if callCoreRPC(mn1ASock, mn1APipe, "fleet.status", nil, &st) == nil && st.Link == "up" && st.NodeID != "" {
			m1ID = st.NodeID
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("mn1 did not link up: stderr=%s", mn1Err.String())
		}
		time.Sleep(25 * time.Millisecond)
	}
	if _, err := os.Stat(mn1AK); !os.IsNotExist(err) {
		t.Fatalf("minion authkey was not deleted after login: %v", err)
	}
	if _, err := cred.LoadCred(mn1Dir); err != nil {
		t.Fatalf("cred.json missing after cred admission join: %v", err)
	}

	// node list shows state, scopes, duplicate_of.
	code, listOut, _ := runCmd(t, append([]string{"node", "list", "--state-dir", ovDir}, testAdminArgs(ovAdmin)...)...)
	if code != 0 || !strings.Contains(listOut, m1ID) || !strings.Contains(listOut, "pause_kill,view") && !strings.Contains(listOut, "view,pause_kill") {
		t.Fatalf("node list output=%q", listOut)
	}

	// node scope add/remove work.
	if code, _, e := runCmd(t, append([]string{"node", "scope", m1ID, "add", "work", "--state-dir", ovDir}, testAdminArgs(ovAdmin)...)...); code != 0 {
		t.Fatalf("node scope add: %s", e)
	}
	var nlr api.NodeListResult
	if err := callCoreRPC(ovASock, ovAPipe, "node.list", nil, &nlr); err != nil || len(nlr.Nodes) != 1 || !slices.Contains(nlr.Nodes[0].Scopes, "work") {
		t.Fatalf("node.list after scope add: %+v err=%v", nlr, err)
	}
	if code, _, e := runCmd(t, append([]string{"node", "scope", m1ID, "remove", "work", "--state-dir", ovDir}, testAdminArgs(ovAdmin)...)...); code != 0 {
		t.Fatalf("node scope remove: %s", e)
	}

	// node rotate-key on minion 1.
	if code, _, e := runCmd(t, append([]string{"node", "rotate-key", "--state-dir", mn1Dir}, testAdminArgs(mn1Admin)...)...); code != 0 {
		t.Fatalf("node rotate-key: %s", e)
	}

	// 3. Revoke -> disconnected.
	if code, _, e := runCmd(t, append([]string{"node", "revoke", m1ID, "--reason", "retired", "--state-dir", ovDir}, testAdminArgs(ovAdmin)...)...); code != 0 {
		t.Fatalf("node revoke: %s", e)
	}
	deadline = time.Now().Add(8 * time.Second)
	for {
		var st fleetd.Status
		if callCoreRPC(mn1ASock, mn1APipe, "fleet.status", nil, &st) == nil && st.Link == "down" &&
			(st.State == fleetd.StateRevoked || st.State == fleetd.StateDenied) {
			break
		}
		if time.Now().After(deadline) {
			var st fleetd.Status
			_ = callCoreRPC(mn1ASock, mn1APipe, "fleet.status", nil, &st)
			t.Fatalf("mn1 did not transition to revoked/denied + link down: %+v", st)
		}
		time.Sleep(25 * time.Millisecond)
	}
	stopTestServe(t, mn1Cancel, mn1Done, mn1Code, mn1Err)

	// 4. Reinstall with a new key and the same host ("box1") without invite -> quarantined with duplicate_of == m1ID, then approve.
	mn2Dir := filepath.Join(t.TempDir(), "mn2")
	if _, err := vault.Open(mn2Dir); err != nil {
		t.Fatal(err)
	}
	mn2Node := fn.AddNode(tailnet.Peer{Host: "box1", Tags: []string{tailnet.TagPending}, Online: true})
	nodeByDir[mn2Dir] = mn2Node
	if _, err := realm.Install(mn2Dir, pinFile, false); err != nil {
		t.Fatal(err)
	}
	mn2Policy := filepath.Join(t.TempDir(), "mn2-policy")
	if err := os.MkdirAll(mn2Policy, 0o755); err != nil {
		t.Fatal(err)
	}
	schBytes, err := os.ReadFile(filepath.Join(policyDir, "schema.cedarschema"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(mn2Policy, "schema.cedarschema"), schBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(mn2Policy, "default.cedar"), []byte(`@id("permit-all-agent") permit (principal is Agent, action, resource);`), 0o644); err != nil {
		t.Fatal(err)
	}
	mn2Cfg := filepath.Join(mn2Dir, "core.toml")
	if err := os.WriteFile(mn2Cfg, []byte("[fleet]\nenabled = true\nhostname = \"box1\"\nheartbeat_s = 1\nlease_s = 1\nrequire_cred = true\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, mn2Sock := testCtlEndpoint(t)
	_, mn2Admin := testCtlEndpoint(t)
	mn2Cancel, mn2Done, _, mn2Err := startTestServeNode(t, append([]string{
		"serve", "--state-dir", mn2Dir, "--ledger", filepath.Join(mn2Dir, "ledger.db"),
		"--policy", mn2Policy, "--core-config", mn2Cfg, "--role", "minion", ovFlag, mn2Sock,
	}, testAdminArgs(mn2Admin)...))
	t.Cleanup(func() { mn2Cancel(); <-mn2Done })

	mn2ASock, mn2APipe := testEPArgs(mn2Admin)
	var m2ID string
	deadline = time.Now().Add(5 * time.Second)
	for {
		if callCoreRPC(ovASock, ovAPipe, "node.list", api.NodeListParams{State: registry.StateQuarantined}, &nlr) == nil && len(nlr.Nodes) == 1 {
			m2ID = nlr.Nodes[0].NodeID
			if nlr.Nodes[0].DuplicateOf != m1ID {
				t.Fatalf("duplicate_of = %q, want %q", nlr.Nodes[0].DuplicateOf, m1ID)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("mn2 did not appear as quarantined duplicate")
		}
		time.Sleep(25 * time.Millisecond)
	}

	if code, _, e := runCmd(t, append([]string{"node", "approve", m2ID, "--state-dir", ovDir}, testAdminArgs(ovAdmin)...)...); code != 0 {
		t.Fatalf("node approve: %s", e)
	}
	deadline = time.Now().Add(35 * time.Second)
	for {
		var st fleetd.Status
		if callCoreRPC(mn2ASock, mn2APipe, "fleet.status", nil, &st) == nil && st.Link == "up" && !st.LeaseExpires.IsZero() && !st.Orphan {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("mn2 did not link up with lease after approve: stderr=%s", mn2Err.String())
		}
		time.Sleep(50 * time.Millisecond)
	}

	// 5. Stop overlord -> orphan mode keeps escalation pending; restart overlord -> recovery runs it.
	stopTestServe(t, ovCancel, ovDone, ovCode, ovErr)

	deadline = time.Now().Add(5 * time.Second)
	for {
		var st fleetd.Status
		if callCoreRPC(mn2ASock, mn2APipe, "fleet.status", nil, &st) == nil && st.Orphan {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("mn2 did not enter orphan mode")
		}
		time.Sleep(50 * time.Millisecond)
	}

	// ctl status reports orphan degraded in JSON and banner in --text.
	epFlag := "--socket"
	if runtime.GOOS == "windows" {
		epFlag = "--pipe"
	}
	code, stJSON, _ := runCmd(t, "ctl", "status", "--state-dir", mn2Dir, epFlag, mn2Sock)
	if code != 0 || !strings.Contains(stJSON, `"orphan": true`) {
		t.Fatalf("ctl status json (%d): %s", code, stJSON)
	}
	code, stText, _ := runCmd(t, "ctl", "status", "--text", "--state-dir", mn2Dir, epFlag, mn2Sock)
	if code != 0 || !strings.HasPrefix(stText, "DEGRADED: lease since ") {
		t.Fatalf("ctl status --text (%d): %q", code, stText)
	}

	// Escalation during orphan mode stays pending with reason orphan (even though policy permits it).
	mn2AuxSock, mn2AuxPipe := testEPArgs(mn2Sock)
	curPrincipal.Store("agent:coder")
	target := filepath.Join(t.TempDir(), "esc-out")
	escArgs, _ := json.Marshal(broker.FSWriteArgs{Path: target, Content: "recovered\n"})
	waitZero := 0
	var tk broker.Ticket
	if err := callCoreRPC(mn2AuxSock, mn2AuxPipe, "escalate", broker.EscalateParams{
		Op: broker.OpFSWriteOutside, Args: escArgs, Justification: "write during orphan", SessionID: "s1", WaitMS: &waitZero,
	}, &tk); err != nil {
		t.Fatalf("escalate during orphan: %v", err)
	}
	if tk.State != broker.StatePending || tk.Reason != "orphan" {
		t.Fatalf("orphan escalate = %+v, want state=pending reason=orphan", tk)
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatalf("escalation ran during orphan mode!")
	}
	curPrincipal.Store("aux")

	// Restart overlord and wait for recovery and the pending escalation to run!
	ovCancel, ovDone, ovCode, ovErr = startTestServeNode(t, ovArgs)
	deadline = time.Now().Add(10 * time.Second)
	for {
		var st fleetd.Status
		if callCoreRPC(mn2ASock, mn2APipe, "fleet.status", nil, &st) == nil && !st.Orphan && st.Link == "up" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("mn2 did not recover after overlord restart: stderr=%s", mn2Err.String())
		}
		time.Sleep(50 * time.Millisecond)
	}
	curPrincipal.Store("agent:coder")
	deadline = time.Now().Add(5 * time.Second)
	for {
		var est broker.Ticket
		if err := callCoreRPC(mn2AuxSock, mn2AuxPipe, "escalation.status", api.EscalationStatusParams{EscalationID: tk.RequestID}, &est); err == nil {
			if runtime.GOOS == "windows" && est.State == broker.StateFailed && est.GrantID != "" {
				break
			}
			if runtime.GOOS != "windows" && est.State == broker.StateDone {
				if got, _ := os.ReadFile(target); string(got) != "recovered\n" {
					t.Fatalf("recovered escalation file = %q", got)
				}
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("pending escalation did not run after recovery")
		}
		time.Sleep(50 * time.Millisecond)
	}
	curPrincipal.Store("aux")

	// Check key_rotated and revoke events in overlord ledger.
	var lq api.LedgerQueryResult
	if err := callCoreRPC(ovASock, ovAPipe, "ledger.query", api.LedgerQueryParams{Limit: 100}, &lq); err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, ev := range lq.Events {
		kinds = append(kinds, ev.Kind)
	}
	joined := strings.Join(kinds, ",")
	for _, wantKind := range []string{events.KindJoin, events.KindScopeChange, events.KindKeyRotated, events.KindRevoke} {
		if !strings.Contains(joined, wantKind) {
			t.Fatalf("overlord ledger %s missing %s", joined, wantKind)
		}
	}
}

func TestServeNoBundleModeAndBrokerOrphan(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })
	origAdminFn := adminPrincipalFn
	adminPrincipalFn = func(api.Peer) (string, error) { return "admin", nil }
	t.Cleanup(func() { adminPrincipalFn = origAdminFn })
	origPrincipalFn := servePrincipalFn
	var curPrincipal atomic.Value
	curPrincipal.Store("aux")
	servePrincipalFn = func(int) func(api.Peer) (string, error) {
		return func(api.Peer) (string, error) { return curPrincipal.Load().(string), nil }
	}
	t.Cleanup(func() { servePrincipalFn = origPrincipalFn })

	// 1. Missing --policy and broken --policy both start without exiting.
	for _, tc := range []struct {
		name      string
		extraArgs []string
	}{
		{"no_policy_flag", nil},
		{"broken_policy_dir", []string{"--policy", filepath.Join(t.TempDir(), "missing-policy")}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			egressCfg := filepath.Join(dir, "egress.toml")
			if err := os.WriteFile(egressCfg, []byte("[profile.openai]\nbase_url = \"https://api.openai.com/v1\"\nagents = [\"coder\"]\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			_, ep := testCtlEndpoint(t)
			_, adminEP := testCtlEndpoint(t)
			epFlag := "--socket"
			if runtime.GOOS == "windows" {
				epFlag = "--pipe"
			}
			args := append([]string{
				"serve", "--state-dir", dir, "--ledger", filepath.Join(dir, "ledger.db"),
				"--egress", egressCfg, epFlag, ep,
			}, testAdminArgs(adminEP)...)
			args = append(args, tc.extraArgs...)
			cancel, done, codeFn, errBuf := startTestServeNode(t, args)
			defer stopTestServe(t, cancel, done, codeFn, errBuf)

			sock, pipe := testEPArgs(ep)
			var pst api.PolicyStatusResult
			if err := callCoreRPC(sock, pipe, "policy.status", nil, &pst); err != nil {
				t.Fatalf("policy.status: %v", err)
			}
			if pst.Source != "none" || pst.BundleVersion != "none" {
				t.Fatalf("policy.status = %+v, want source=none bundle_version=none", pst)
			}

			// degraded {what: policy} appended to ledger.
			var lq api.LedgerQueryResult
			if err := callCoreRPC(sock, pipe, "ledger.query", api.LedgerQueryParams{Types: []string{events.KindDegraded}}, &lq); err != nil {
				t.Fatalf("ledger.query: %v", err)
			}
			if len(lq.Events) != 1 || !strings.Contains(string(lq.Events[0].Payload), `"what":"policy"`) {
				t.Fatalf("degraded events = %+v", lq.Events)
			}

			// ctl status --text prints DEGRADED: policy since ...
			code, txt, _ := runCmd(t, "ctl", "status", "--text", "--state-dir", dir, epFlag, ep)
			if code != 0 || !strings.HasPrefix(txt, "DEGRADED: policy since ") {
				t.Fatalf("ctl status --text (%d): %q", code, txt)
			}

			// Workspace write is permitted, net.request and os.escalate are forbidden.
			var dec api.PolicyDecideResult
			if err := callCoreRPC(sock, pipe, "policy.decide", policy.Request{
				Principal: "agent:coder", Action: "fs.write",
				Resource: policy.Resource{Type: "file", Path: "/srv/ws/coder/a.txt"},
				Context:  policy.Context{Risk: 2, WorkspaceRoot: "/srv/ws/coder"},
			}, &dec); err != nil || dec.Decision != policy.Permit {
				t.Fatalf("fs.write decide = %+v err=%v", dec, err)
			}
			if err := callCoreRPC(sock, pipe, "policy.decide", policy.Request{
				Principal: "agent:coder", Action: "net.request",
				Resource: policy.Resource{Type: "host", Host: "api.openai.com"},
				Context:  policy.Context{Risk: 2},
			}, &dec); err != nil || dec.Decision != policy.Forbid {
				t.Fatalf("net.request decide = %+v err=%v", dec, err)
			}
			if err := callCoreRPC(sock, pipe, "policy.decide", policy.Request{
				Principal: "agent:coder", Action: "os.escalate",
				Resource: policy.Resource{Type: "file", Path: "/etc/motd"},
				Context:  policy.Context{Risk: 3},
			}, &dec); err != nil || dec.Decision != policy.Forbid {
				t.Fatalf("os.escalate decide = %+v err=%v", dec, err)
			}

			// Real escalate RPC and HTTP /egress/ request as agent:coder are forbidden with E_POLICY_FORBID.
			curPrincipal.Store("agent:coder")
			escArgs, _ := json.Marshal(broker.FSWriteArgs{Path: filepath.Join(t.TempDir(), "x"), Content: "no"})
			var eErr *errs.Error
			if err := callCoreRPC(sock, pipe, "escalate", broker.EscalateParams{
				Op: broker.OpFSWriteOutside, Args: escArgs, Justification: "test", SessionID: "s1",
			}, nil); !errors.As(err, &eErr) || eErr.Code != errs.E_POLICY_FORBID {
				t.Fatalf("no-bundle escalate = %v, want E_POLICY_FORBID", err)
			}

			// Real HTTP /egress/ request on the core endpoint is forbidden with E_POLICY_FORBID.
			hc := &http.Client{Transport: &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) {
				return dialNetEndpoint(sock, pipe)
			}}}
			resp, err := hc.Post("http://core/egress/openai/v1/chat/completions", "application/json", strings.NewReader("{}"))
			if err != nil {
				t.Fatalf("http egress: %v", err)
			}
			body, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			curPrincipal.Store("aux")
			if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(body), errs.E_POLICY_FORBID) {
				t.Fatalf("egress status=%d body=%s, want 403 E_POLICY_FORBID", resp.StatusCode, string(body))
			}
		})
	}
}

func dialNetEndpoint(sock, pipe string) (net.Conn, error) {
	if sock != "" {
		return net.Dial("unix", sock)
	}
	rwc, err := dialCoreEndpoint("", pipe)
	if err != nil {
		return nil, err
	}
	if c, ok := rwc.(net.Conn); ok {
		return c, nil
	}
	return nil, errors.New("not a net.Conn")
}

func TestNodeOfflineAndCtlStatusStop(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	dir := t.TempDir()
	if _, err := vault.Open(dir); err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := fleetd.NodePub(dir)
	if err != nil {
		t.Fatal(err)
	}
	n, err := reg.AddJoined(context.Background(), registry.JoinRow{
		TailnetNodeKey: "nodekey:q1", NodePub: pub, Host: "q1", OS: "linux", State: registry.StateQuarantined,
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = reg.Close()

	none := filepath.Join(dir, "no-admin.sock")
	if code, _, e := runCmd(t, append([]string{"node", "approve", n.NodeID, "--state-dir", dir}, testAdminArgs(none)...)...); code != 0 {
		t.Fatalf("offline approve: %s", e)
	}
	if code, _, e := runCmd(t, append([]string{"node", "revoke", n.NodeID, "--reason", "lost", "--state-dir", dir}, testAdminArgs(none)...)...); code != 0 {
		t.Fatalf("offline revoke: %s", e)
	}
	reg, err = registry.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	got, err := reg.GetByID(context.Background(), n.NodeID)
	_ = reg.Close()
	if err != nil || got.State != registry.StateRevoked || got.StateReason != "lost" {
		t.Fatalf("offline node state = %+v err=%v", got, err)
	}

	// ctl status with stop active shows degraded.stop=true in JSON and banner in --text.
	if code, _, e := runCmd(t, "ctl", "stop", "--state-dir", dir); code != 0 {
		t.Fatalf("ctl stop: %s", e)
	}
	_, noSock := testCtlEndpoint(t)
	epFlag := "--socket"
	if runtime.GOOS == "windows" {
		epFlag = "--pipe"
	}
	if code, out, _ := runCmd(t, "ctl", "status", "--state-dir", dir, epFlag, noSock); code != 0 || !strings.Contains(out, `"stop": true`) {
		t.Fatalf("ctl status stop json (%d): %s", code, out)
	}
	if code, txt, _ := runCmd(t, "ctl", "status", "--text", "--state-dir", dir, epFlag, noSock); code != 0 || !strings.HasPrefix(txt, "DEGRADED: stop since ") {
		t.Fatalf("ctl status stop --text (%d): %q", code, txt)
	}
}
