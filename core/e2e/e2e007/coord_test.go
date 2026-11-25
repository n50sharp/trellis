//go:build e2e && privileged

// Cross-machine overlord coordinator for core/e2e/e2e007 (used when scripts/e2e007-win.sh runs
// the suite as TRELLIS_E2E_ROLE=minion on Windows against a live Linux overlord on the tailnet).
// Never transmits or prints auth keys; authenticated with a per-run random bearer token.
package e2e007_test

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/registry"
)

type coordClient struct {
	baseURL string
	token   string
	hc      *http.Client
}

func newCoordClient(baseURL, token string) *coordClient {
	return &coordClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		token:   token,
		hc:      &http.Client{Timeout: 7 * time.Minute},
	}
}

func (c *coordClient) call(t *testing.T, path string, reqBody, out any) {
	t.Helper()
	var body io.Reader
	if reqBody != nil {
		b, err := json.Marshal(reqBody)
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequest(http.MethodPost, c.baseURL+path, body)
	if err != nil {
		t.Fatal(err)
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.hc.Do(req)
	if err != nil {
		t.Fatalf("coordinator %s: %v", path, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("coordinator %s HTTP %d: %s", path, resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			t.Fatalf("coordinator %s decode %q: %v", path, string(raw), err)
		}
	}
}

func (c *coordClient) callErr(path string, reqBody, out any) error {
	var body io.Reader
	if reqBody != nil {
		b, err := json.Marshal(reqBody)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequest(http.MethodPost, c.baseURL+path, body)
	if err != nil {
		return err
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	if out != nil {
		return json.Unmarshal(raw, out)
	}
	return nil
}

func (c *coordClient) ensureOverlord(t *testing.T, heartbeatS, leaseS, credTTLS int, requireCred bool, overlordHost string) fleetd.RealmStatus {
	t.Helper()
	var st fleetd.RealmStatus
	c.call(t, "/v1/ensure-overlord", map[string]any{
		"heartbeat_s":   heartbeatS,
		"lease_s":       leaseS,
		"cred_ttl_s":    credTTLS,
		"require_cred":  requireCred,
		"overlord_host": overlordHost,
	}, &st)
	return st
}

func (c *coordClient) resetOverlord(t *testing.T) {
	t.Helper()
	c.call(t, "/v1/reset", nil, nil)
}

func (c *coordClient) stopOverlord(t *testing.T) {
	t.Helper()
	c.call(t, "/v1/stop-overlord", nil, nil)
}

func (c *coordClient) kill9Overlord(t *testing.T) {
	t.Helper()
	c.call(t, "/v1/kill9-overlord", nil, nil)
}

func (c *coordClient) startOverlord(t *testing.T) fleetd.RealmStatus {
	t.Helper()
	var st fleetd.RealmStatus
	c.call(t, "/v1/start-overlord", nil, &st)
	return st
}

func (c *coordClient) startOverlordSub(t *testing.T, kinds ...string) fleetd.RealmStatus {
	t.Helper()
	var st fleetd.RealmStatus
	c.call(t, "/v1/start-overlord", map[string]any{"sub_kinds": kinds}, &st)
	return st
}

func (c *coordClient) approvalsList(t *testing.T, state string) []map[string]any {
	t.Helper()
	var out struct {
		Approvals []map[string]any `json:"approvals"`
	}
	c.call(t, "/v1/approvals-list", map[string]string{"state": state}, &out)
	return out.Approvals
}

func (c *coordClient) approvalsDecide(id, decision, reason string) error {
	return c.callErr("/v1/approvals-decide", map[string]string{
		"id": id, "decision": decision, "reason": reason,
	}, nil)
}

func (c *coordClient) nodeInvite(t *testing.T, osName string) string {
	t.Helper()
	var out struct {
		Line string `json:"line"`
	}
	c.call(t, "/v1/node-invite", map[string]string{"os": osName}, &out)
	return out.Line
}

func (c *coordClient) nodeApprove(t *testing.T, nodeID string) {
	t.Helper()
	c.call(t, "/v1/node-approve", map[string]string{"node_id": nodeID}, nil)
}

func (c *coordClient) nodeRevoke(t *testing.T, nodeID string) {
	t.Helper()
	c.call(t, "/v1/node-revoke", map[string]string{"node_id": nodeID}, nil)
}

func (c *coordClient) nodeScopeAdd(t *testing.T, nodeID, scope string) {
	t.Helper()
	c.call(t, "/v1/node-scope", map[string]string{"node_id": nodeID, "scope": scope}, nil)
}

func (c *coordClient) nodeList(t *testing.T) []registry.Node {
	t.Helper()
	var out struct {
		Nodes []registry.Node `json:"nodes"`
	}
	c.call(t, "/v1/node-list", nil, &out)
	return out.Nodes
}

func (c *coordClient) sendKind(to, kind string, payload any) error {
	return c.callErr("/v1/send-kind", map[string]any{"to": to, "kind": kind, "payload": payload}, nil)
}

func (c *coordClient) sendObject(to, ref string) error {
	return c.callErr("/v1/send-object", map[string]string{"to": to, "ref": ref}, nil)
}

func (c *coordClient) putAndSendObject(t *testing.T, to string, sizeBytes int, seed byte) string {
	t.Helper()
	var out struct {
		Ref string `json:"ref"`
	}
	c.call(t, "/v1/put-and-send-object", map[string]any{"to": to, "size": sizeBytes, "seed": int(seed)}, &out)
	return out.Ref
}

// putAndSendObjectErr is putAndSendObject without t.Fatal, for a send the test interrupts on purpose.
func (c *coordClient) putAndSendObjectErr(to string, sizeBytes int, seed byte) (string, error) {
	var out struct {
		Ref string `json:"ref"`
	}
	err := c.callErr("/v1/put-and-send-object", map[string]any{"to": to, "size": sizeBytes, "seed": int(seed)}, &out)
	return out.Ref, err
}

func (c *coordClient) hasBlob(t *testing.T, ref string) bool {
	t.Helper()
	var out struct {
		Has bool `json:"has"`
	}
	c.call(t, "/v1/has-blob", map[string]string{"ref": ref}, &out)
	return out.Has
}

func (c *coordClient) fleetStatus(t *testing.T) fleetd.Status {
	t.Helper()
	var st fleetd.Status
	c.call(t, "/v1/fleet-status", nil, &st)
	return st
}

func (c *coordClient) overlordLedger(t *testing.T) []api.EventRecord {
	t.Helper()
	var out struct {
		Events []api.EventRecord `json:"events"`
	}
	c.call(t, "/v1/ledger", nil, &out)
	return out.Events
}

func (c *coordClient) startSubscribe(t *testing.T, kinds ...string) {
	t.Helper()
	c.call(t, "/v1/sub-start", map[string]any{"kinds": kinds}, nil)
}

func (c *coordClient) waitDelivery(t *testing.T, kind string, timeout time.Duration) fleetd.Delivery {
	t.Helper()
	var out struct {
		Delivery fleetd.Delivery `json:"delivery"`
	}
	c.call(t, "/v1/sub-wait", map[string]any{"kind": kind, "timeout_ms": int(timeout / time.Millisecond)}, &out)
	return out.Delivery
}

func (c *coordClient) collectHellos(t *testing.T, prefix string, want int, timeout time.Duration) []string {
	t.Helper()
	var out struct {
		Seqs []string `json:"seqs"`
	}
	c.call(t, "/v1/sub-hello-collect", map[string]any{
		"prefix": prefix, "want": want, "timeout_ms": int(timeout / time.Millisecond),
	}, &out)
	return out.Seqs
}

// ---------------------------------------------------------------------------------------------------------
// Linux coordinator server (started with TRELLIS_E2E_COORDINATOR=1)

type coordNode struct {
	name        string
	root        string
	stateDir    string
	ledgerPath  string
	coreConfig  string
	egressPath  string
	sandbox     string
	homesDir    string
	wsDir       string
	relDir      string
	getDir      string
	auxEP       string
	adminEP     string
	hostname    string
	keyFile     string
	heartbeatS  int
	leaseS      int
	credTTLS    int
	requireCred bool
	proc        *managedProc
	svc         string // set when attached to an installed overlord service (T188)
}

type coordServer struct {
	mu          sync.Mutex
	trellisdExe string
	policyDir   string
	repoRoot    string
	releaseDir  string
	minionKey   string
	overlordKey string
	token       string
	attach      attachCfg
	ov          *coordNode
	subCancel   func()
	subCh       <-chan fleetd.Delivery
}

func runCoordinatorMain() error {
	listenAddr := strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_LISTEN"))
	if listenAddr == "" {
		listenAddr = "127.0.0.1:0"
	}
	tokenFile := strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_TOKEN_FILE"))
	if tokenFile == "" {
		return errors.New("TRELLIS_E2E_COORD_TOKEN_FILE is required")
	}
	b, err := os.ReadFile(tokenFile)
	if err != nil {
		return err
	}
	token := strings.TrimSpace(string(b))
	if token == "" {
		return errors.New("TRELLIS_E2E_COORD_TOKEN_FILE is empty")
	}
	overlordKey := strings.TrimSpace(os.Getenv("TRELLIS_E2E_OVERLORD_AUTHKEY_FILE"))
	if overlordKey == "" {
		return errors.New("TRELLIS_E2E_OVERLORD_AUTHKEY_FILE is required")
	}
	repoRoot := strings.TrimSpace(os.Getenv("TRELLIS_E2E_REPO_ROOT"))
	if repoRoot == "" {
		wd, _ := os.Getwd()
		repoRoot = filepath.Clean(filepath.Join(wd, ".."))
	}
	trellisdExe := strings.TrimSpace(os.Getenv("TRELLIS_E2E_TRELLISD_BIN"))
	if trellisdExe == "" {
		trellisdExe = strings.TrimSpace(os.Getenv("TRELLIS_E2E_TRELLISD"))
	}
	if trellisdExe == "" {
		arch := "amd64"
		if runtime.GOARCH == "arm64" {
			arch = "arm64"
		}
		trellisdExe = filepath.Join(repoRoot, "bin", runtime.GOOS+"-"+arch, "trellisd"+exeSuffix())
	}
	policyDir := strings.TrimSpace(os.Getenv("TRELLIS_E2E_POLICY_DIR"))
	if policyDir == "" {
		policyDir = filepath.Join(repoRoot, "policy")
	}

	cs := &coordServer{
		trellisdExe: trellisdExe,
		policyDir:   policyDir,
		repoRoot:    repoRoot,
		releaseDir:  strings.TrimSpace(os.Getenv("TRELLIS_E2E_RELEASE_DIR")),
		overlordKey: overlordKey,
		minionKey:   strings.TrimSpace(os.Getenv("TRELLIS_E2E_AUTHKEY_FILE")),
		token:       token,
		attach:      attachFromEnv(),
	}
	defer cs.cleanupAll()

	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		return err
	}
	defer ln.Close()

	hs := &http.Server{Handler: cs.handler(), ReadHeaderTimeout: 5 * time.Second}
	errCh := make(chan error, 1)
	go func() {
		if err := hs.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	fmt.Printf("READY %s\n", ln.Addr().String())
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt)
	select {
	case err := <-errCh:
		return err
	case <-sigCh:
		_ = hs.Shutdown(context.Background())
		return nil
	}
}

func (cs *coordServer) cleanupAll() {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.subCancel != nil {
		cs.subCancel()
		cs.subCancel = nil
	}
	if cs.ov != nil && cs.ov.svc != "" {
		cs.ov = nil // an installed overlord is not the coordinator's to delete
	}
	if cs.ov != nil {
		cs.ov.stop()
		logoutTailnetState(nil, cs.ov.stateDir, cs.ov.hostname)
		if sd := filepath.Dir(cs.ov.auxEP); sd != "" && sd != cs.ov.root {
			_ = os.RemoveAll(sd)
		}
		_ = os.RemoveAll(cs.ov.root)
		cs.ov = nil
	}
}

func (cs *coordServer) handler() http.Handler {
	mux := http.NewServeMux()
	authMethod := func(method string, next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if r.Method != method {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			if cs.token == "" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
			if subtle.ConstantTimeCompare([]byte(got), []byte(cs.token)) != 1 {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			next(w, r)
		}
	}
	auth := func(next http.HandlerFunc) http.HandlerFunc {
		return authMethod(http.MethodPost, next)
	}
	mux.HandleFunc("/healthz", authMethod(http.MethodGet, func(w http.ResponseWriter, _ *http.Request) {
		writeHTTPJSON(w, map[string]bool{"ok": true})
	}))
	cs.registerWinOv(mux, auth)
	mux.HandleFunc("/v1/reset", auth(cs.handleReset))
	mux.HandleFunc("/v1/ensure-overlord", auth(cs.handleEnsureOverlord))
	mux.HandleFunc("/v1/stop-overlord", auth(cs.handleStopOverlord))
	mux.HandleFunc("/v1/kill9-overlord", auth(cs.handleKill9Overlord))
	mux.HandleFunc("/v1/start-overlord", auth(cs.handleStartOverlord))
	mux.HandleFunc("/v1/node-invite", auth(cs.handleNodeInvite))
	mux.HandleFunc("/v1/node-approve", auth(cs.handleNodeApprove))
	mux.HandleFunc("/v1/node-revoke", auth(cs.handleNodeRevoke))
	mux.HandleFunc("/v1/node-scope", auth(cs.handleNodeScope))
	mux.HandleFunc("/v1/node-list", auth(cs.handleNodeList))
	mux.HandleFunc("/v1/send-kind", auth(cs.handleSendKind))
	mux.HandleFunc("/v1/send-object", auth(cs.handleSendObject))
	mux.HandleFunc("/v1/put-and-send-object", auth(cs.handlePutAndSendObject))
	mux.HandleFunc("/v1/has-blob", auth(cs.handleHasBlob))
	mux.HandleFunc("/v1/fleet-status", auth(cs.handleFleetStatus))
	mux.HandleFunc("/v1/ledger", auth(cs.handleLedger))
	mux.HandleFunc("/v1/sub-start", auth(cs.handleSubStart))
	mux.HandleFunc("/v1/sub-wait", auth(cs.handleSubWait))
	mux.HandleFunc("/v1/sub-hello-collect", auth(cs.handleSubHelloCollect))
	mux.HandleFunc("/v1/approvals-list", auth(cs.handleApprovalsList))
	mux.HandleFunc("/v1/approvals-decide", auth(cs.handleApprovalsDecide))
	return mux
}

func (cs *coordServer) newCoordNode(name, hostname string, hbS, leaseS, credTTLS int, requireCred bool) (*coordNode, error) {
	root, err := os.MkdirTemp("", "trellis-test-e7c-"+name+"-")
	if err != nil {
		return nil, err
	}
	sockDir := root
	if runtime.GOOS != "windows" {
		if sd, err := os.MkdirTemp("/tmp", "trellis-e7cep-*"); err == nil {
			sockDir = sd
		}
	}
	if hbS <= 0 {
		hbS = e7DefaultHBS
	}
	if leaseS <= 0 {
		leaseS = e7DefaultLeaseS
	}
	if credTTLS <= 0 {
		credTTLS = e7DefaultCredS
	}
	n := &coordNode{
		name:        name,
		root:        root,
		stateDir:    filepath.Join(root, "state"),
		ledgerPath:  filepath.Join(root, "state", "ledger.db"),
		coreConfig:  filepath.Join(root, "core.toml"),
		egressPath:  filepath.Join(root, "egress.toml"),
		sandbox:     filepath.Join(root, "sandbox.toml"),
		homesDir:    filepath.Join(root, "homes"),
		wsDir:       filepath.Join(root, "ws"),
		relDir:      filepath.Join(root, "rel"),
		getDir:      filepath.Join(root, "get"),
		auxEP:       filepath.Join(sockDir, "aux.sock"),
		adminEP:     filepath.Join(sockDir, "admin.sock"),
		hostname:    hostname,
		keyFile:     cs.overlordKey,
		heartbeatS:  hbS,
		leaseS:      leaseS,
		credTTLS:    credTTLS,
		requireCred: requireCred,
	}
	for _, d := range []string{n.stateDir, n.homesDir, n.wsDir, n.relDir, n.getDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	if err := stageGetDir(cs.releaseDir, cs.repoRoot, n.getDir); err != nil {
		return nil, err
	}
	if err := os.WriteFile(n.sandbox, []byte("schema_version = 1\n\n[linux]\nmode = \"auto\"\n"), 0o600); err != nil {
		return nil, err
	}
	cfg := fmt.Sprintf("[fleet]\nenabled = true\nheartbeat_s = %d\nlease_s = %d\ncred_ttl_s = %d\nrequire_cred = %t\nhostname = %q\nauthkey_file = %q\nget_dir = %q\n",
		hbS, leaseS, credTTLS, requireCred, hostname, cs.overlordKey, n.getDir)
	if err := os.WriteFile(n.coreConfig, []byte(cfg), 0o600); err != nil {
		return nil, err
	}
	return n, nil
}

func (n *coordNode) start(trellisdExe, policyDir string) error {
	if n.svc != "" {
		return n.svcStart()
	}
	if n.proc != nil {
		return nil
	}
	args := []string{
		"serve", "--ledger", n.ledgerPath,
		endpointFlag(), n.auxEP, adminEndpointFlag(), n.adminEP,
		"--policy", policyDir, "--state-dir", n.stateDir,
		"--node-id", "n-" + n.hostname, "--role", "overlord",
		"--core-config", n.coreConfig, "--egress", n.egressPath,
		"--sandbox-config", n.sandbox, "--homes-dir", n.homesDir,
		"--workspaces-dir", n.wsDir, "--release-root", n.relDir,
	}
	p, err := startManagedCommandErr(exec.Command(trellisdExe, args...))
	if err != nil {
		return err
	}
	n.proc = p
	deadline := time.Now().Add(90 * time.Second)
	for {
		if _, err := callJSONRPC(n.adminEP, true, "core.hello", map[string]any{
			"client_version": "0.1.0", "api": []string{"core.v1"},
		}); err == nil && strings.Contains(p.stdoutString(), "READY") {
			return nil
		}
		if err, exited := p.waitExit(0); exited {
			n.proc = nil
			return fmt.Errorf("trellisd exited: %v\n%s", err, p.stderrString())
		}
		if time.Now().After(deadline) {
			p.stop()
			n.proc = nil
			return fmt.Errorf("timeout waiting for READY\nstdout:\n%s\nstderr:\n%s", p.stdoutString(), p.stderrString())
		}
		time.Sleep(150 * time.Millisecond)
	}
}

func (n *coordNode) stop() {
	if n != nil && n.svc != "" {
		_ = n.svcCtl("Stop")
		return
	}
	if n != nil && n.proc != nil {
		n.proc.stop()
		n.proc = nil
	}
}

func (n *coordNode) kill9() {
	if n != nil && n.svc != "" {
		_ = n.svcCtl("Stop")
		return
	}
	if n != nil && n.proc != nil {
		n.proc.kill9()
		n.proc = nil
	}
}

func (n *coordNode) realmStatus() (fleetd.RealmStatus, error) {
	raw, err := callJSONRPC(n.adminEP, true, "realm.status", nil)
	if err != nil {
		return fleetd.RealmStatus{}, err
	}
	var st fleetd.RealmStatus
	return st, json.Unmarshal(raw, &st)
}

func writeHTTPJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func (cs *coordServer) getOverlord() *coordNode {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.ov
}

func (cs *coordServer) handleReset(w http.ResponseWriter, _ *http.Request) {
	cs.cleanupAll()
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleEnsureOverlord(w http.ResponseWriter, r *http.Request) {
	var req struct {
		HeartbeatS   int    `json:"heartbeat_s"`
		LeaseS       int    `json:"lease_s"`
		CredTTLS     int    `json:"cred_ttl_s"`
		RequireCred  bool   `json:"require_cred"`
		OverlordHost string `json:"overlord_host"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	desiredHost := ""
	if h := strings.TrimSpace(req.OverlordHost); h != "" {
		desiredHost = strings.TrimPrefix(strings.ToLower(h), "trellis-overlord-")
		if !strings.HasPrefix(desiredHost, e7HostPrefix) {
			desiredHost = e7HostPrefix + desiredHost
		}
	}
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.ov == nil && cs.attach.admin != "" {
		cs.ov = cs.attach.node()
	}
	if cs.ov != nil && cs.ov.svc == "" && ((req.HeartbeatS > 0 && cs.ov.heartbeatS != req.HeartbeatS) ||
		(req.LeaseS > 0 && cs.ov.leaseS != req.LeaseS) ||
		(req.CredTTLS > 0 && cs.ov.credTTLS != req.CredTTLS) ||
		cs.ov.requireCred != req.RequireCred ||
		(desiredHost != "" && cs.ov.hostname != desiredHost)) {
		cs.ov.stop()
		logoutTailnetState(nil, cs.ov.stateDir, cs.ov.hostname)
		_ = os.RemoveAll(cs.ov.root)
		cs.ov = nil
	}
	if cs.ov == nil {
		host := testHostname("winov")
		if desiredHost != "" {
			host = desiredHost
		}
		n, err := cs.newCoordNode("ov", host, req.HeartbeatS, req.LeaseS, req.CredTTLS, req.RequireCred)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		if err := n.start(cs.trellisdExe, cs.policyDir); err != nil {
			logoutTailnetState(nil, n.stateDir, n.hostname)
			_ = os.RemoveAll(n.root)
			http.Error(w, err.Error(), 500)
			return
		}
		cs.ov = n
	} else if cs.ov.proc == nil {
		if err := cs.ov.start(cs.trellisdExe, cs.policyDir); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
	}
	st, err := cs.ov.realmStatus()
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeHTTPJSON(w, st)
}

func (cs *coordServer) handleStopOverlord(w http.ResponseWriter, _ *http.Request) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	if cs.subCancel != nil {
		cs.subCancel()
		cs.subCancel = nil
	}
	cs.ov.stop()
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleKill9Overlord(w http.ResponseWriter, _ *http.Request) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	cs.ov.kill9()
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleStartOverlord(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SubKinds []string `json:"sub_kinds"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&req)
	}
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	if err := cs.ov.start(cs.trellisdExe, cs.policyDir); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if len(req.SubKinds) > 0 {
		if cs.subCancel != nil {
			cs.subCancel()
			cs.subCancel = nil
		}
		if ch, cancel, err := subscribeStream(cs.ov.adminEP, req.SubKinds); err == nil {
			cs.subCh, cs.subCancel = ch, cancel
		}
	}
	st, err := cs.ov.realmStatus()
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeHTTPJSON(w, st)
}

func (cs *coordServer) handleApprovalsList(w http.ResponseWriter, r *http.Request) {
	var req struct {
		State string `json:"state"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	raw, err := callJSONRPC(ov.adminEP, true, "approvals.list", map[string]any{"state": req.State})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (cs *coordServer) handleApprovalsDecide(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID       string `json:"id"`
		Decision string `json:"decision"`
		Reason   string `json:"reason"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	raw, err := callJSONRPC(ov.adminEP, true, "approvals.decide", map[string]any{
		"id": req.ID, "decision": req.Decision, "reason": req.Reason,
	})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (cs *coordServer) handleNodeInvite(w http.ResponseWriter, r *http.Request) {
	var req struct {
		OS string `json:"os"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	inviteArgs := []string{"node", "invite", "--os", req.OS, "--state-dir", ov.stateDir,
		adminEndpointFlag(), ov.adminEP}
	if ov.relDir != "" {
		inviteArgs = append(inviteArgs, "--release-root", ov.relDir)
	}
	if cs.minionKey != "" {
		inviteArgs = append(inviteArgs, "--authkey-file", cs.minionKey)
	}
	out, err := exec.Command(cs.trellisdExe, inviteArgs...).CombinedOutput()
	if err != nil {
		http.Error(w, fmt.Sprintf("%v: %s", err, out), 500)
		return
	}
	writeHTTPJSON(w, map[string]string{"line": strings.TrimSpace(string(out))})
}

func (cs *coordServer) handleNodeApprove(w http.ResponseWriter, r *http.Request) {
	var req struct {
		NodeID string `json:"node_id"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	out, err := exec.Command(cs.trellisdExe, "node", "approve", req.NodeID,
		"--state-dir", ov.stateDir, adminEndpointFlag(), ov.adminEP).CombinedOutput()
	if err != nil {
		http.Error(w, fmt.Sprintf("%v: %s", err, out), 500)
		return
	}
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleNodeRevoke(w http.ResponseWriter, r *http.Request) {
	var req struct {
		NodeID string `json:"node_id"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	out, err := exec.Command(cs.trellisdExe, "node", "revoke", req.NodeID,
		"--state-dir", ov.stateDir, adminEndpointFlag(), ov.adminEP).CombinedOutput()
	if err != nil {
		http.Error(w, fmt.Sprintf("%v: %s", err, out), 500)
		return
	}
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleNodeScope(w http.ResponseWriter, r *http.Request) {
	var req struct {
		NodeID string `json:"node_id"`
		Scope  string `json:"scope"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	out, err := exec.Command(cs.trellisdExe, "node", "scope", req.NodeID, "add", req.Scope,
		"--state-dir", ov.stateDir, adminEndpointFlag(), ov.adminEP).CombinedOutput()
	if err != nil {
		http.Error(w, fmt.Sprintf("%v: %s", err, out), 500)
		return
	}
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleNodeList(w http.ResponseWriter, _ *http.Request) {
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	raw, err := callJSONRPC(ov.adminEP, true, "node.list", map[string]any{})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (cs *coordServer) handleSendKind(w http.ResponseWriter, r *http.Request) {
	var req struct {
		To      string          `json:"to"`
		Kind    string          `json:"kind"`
		Payload json.RawMessage `json:"payload"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	raw, err := callJSONRPC(ov.adminEP, true, "fleet.send", map[string]any{
		"kind": req.Kind, "to": req.To, "payload": req.Payload,
	})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (cs *coordServer) handleSendObject(w http.ResponseWriter, r *http.Request) {
	var req struct {
		To  string `json:"to"`
		Ref string `json:"ref"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	raw, err := callJSONRPC(ov.adminEP, true, "fleet.send_object", map[string]any{
		"to": req.To, "ref": req.Ref,
	})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (cs *coordServer) handlePutAndSendObject(w http.ResponseWriter, r *http.Request) {
	var req struct {
		To   string `json:"to"`
		Size int    `json:"size"`
		Seed byte   `json:"seed"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	bs, err := blob.New(filepath.Join(ov.stateDir, "blobs"))
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	data := makeDeterministicBytes(req.Size, req.Seed)
	h, err := bs.Put(bytes.NewReader(data))
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if _, err := callJSONRPC(ov.adminEP, true, "fleet.send_object", map[string]any{
		"to": req.To, "ref": string(h),
	}); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeHTTPJSON(w, map[string]string{"ref": string(h)})
}

func (cs *coordServer) handleHasBlob(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Ref string `json:"ref"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	bs, err := blob.New(filepath.Join(ov.stateDir, "blobs"))
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	h, err := blob.ParseHash(req.Ref)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	writeHTTPJSON(w, map[string]bool{"has": bs.Has(h)})
}

func (cs *coordServer) handleFleetStatus(w http.ResponseWriter, _ *http.Request) {
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	raw, err := callJSONRPC(ov.adminEP, true, "fleet.status", nil)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (cs *coordServer) handleLedger(w http.ResponseWriter, _ *http.Request) {
	ov := cs.getOverlord()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	var all []api.EventRecord
	from := int64(1)
	for {
		raw, err := callJSONRPC(ov.adminEP, true, "ledger.read", map[string]any{"from_seq": from, "limit": 500})
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		var res api.LedgerReadResult
		if err := json.Unmarshal(raw, &res); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		all = append(all, res.Events...)
		if len(res.Events) < 500 {
			break
		}
		from = res.Events[len(res.Events)-1].Seq + 1
	}
	writeHTTPJSON(w, map[string]any{"events": all})
}

func (cs *coordServer) handleSubStart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Kinds []string `json:"kinds"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	if cs.subCancel != nil {
		cs.subCancel()
		cs.subCancel = nil
	}
	ch, cancel, err := subscribeStream(cs.ov.adminEP, req.Kinds)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	cs.subCh, cs.subCancel = ch, cancel
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleSubWait(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Kind      string `json:"kind"`
		TimeoutMS int    `json:"timeout_ms"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	cs.mu.Lock()
	ch := cs.subCh
	cs.mu.Unlock()
	if ch == nil {
		http.Error(w, "no subscription", 400)
		return
	}
	timeout := time.Duration(req.TimeoutMS) * time.Millisecond
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	deadline := time.After(timeout)
	for {
		select {
		case d, ok := <-ch:
			if !ok {
				http.Error(w, "subscription closed", 500)
				return
			}
			if req.Kind == "" || d.Envelope.Kind == req.Kind {
				writeHTTPJSON(w, map[string]any{"delivery": d})
				return
			}
		case <-deadline:
			http.Error(w, "timed out waiting for delivery", 504)
			return
		}
	}
}

func (cs *coordServer) handleSubHelloCollect(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Prefix    string `json:"prefix"`
		Want      int    `json:"want"`
		TimeoutMS int    `json:"timeout_ms"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	cs.mu.Lock()
	ch := cs.subCh
	cs.mu.Unlock()
	if ch == nil {
		http.Error(w, "no subscription", 400)
		return
	}
	timeout := time.Duration(req.TimeoutMS) * time.Millisecond
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	deadline := time.After(timeout)
	var got []string
	for len(got) < req.Want {
		select {
		case d, ok := <-ch:
			if !ok {
				http.Error(w, fmt.Sprintf("subscribe closed at %d/%d", len(got), req.Want), 500)
				return
			}
			var h struct {
				Versions map[string]string `json:"versions"`
			}
			_ = json.Unmarshal(d.Envelope.Payload, &h)
			if a := h.Versions["aux"]; strings.HasPrefix(a, req.Prefix) {
				got = append(got, a)
			}
		case <-deadline:
			http.Error(w, fmt.Sprintf("timed out waiting for %d hellos (got %d)", req.Want, len(got)), 504)
			return
		}
	}
	writeHTTPJSON(w, map[string]any{"seqs": got})
}

func makeDeterministicBytes(size int, seed byte) []byte {
	b := make([]byte, size)
	for i := range b {
		b[i] = byte((int(seed) + i*31) & 0xff)
	}
	return b
}

// ---------------------------------------------------------------------------------------------------------
// Attach mode (T188, scripts/e2e-winov.sh): the coordinator runs on a Windows host whose overlord was installed
// with install.ps1 -Overlord (service TrellisBoot). It drives that overlord's admin pipe and never owns its files.

type attachCfg struct {
	admin, state, host, svc string
}

func attachFromEnv() attachCfg {
	a := attachCfg{
		admin: strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_ATTACH_ADMIN")),
		state: strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_ATTACH_STATE")),
		host:  strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_ATTACH_HOST")),
		svc:   strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_ATTACH_SERVICE")),
	}
	if a.svc == "" {
		a.svc = "TrellisBoot"
	}
	if a.state == "" {
		a.state = `C:\ProgramData\Trellis\state`
	}
	return a
}

func (a attachCfg) node() *coordNode {
	return &coordNode{name: "installed", stateDir: a.state, adminEP: a.admin, hostname: a.host, svc: a.svc}
}

func (n *coordNode) svcCtl(verb string) error {
	out, err := exec.Command("powershell", "-NoProfile", "-Command", verb+"-Service -Name "+n.svc).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s-Service %s: %v: %s", verb, n.svc, err, out)
	}
	return nil
}

func (n *coordNode) svcStart() error {
	hello := func() error {
		_, err := callJSONRPC(n.adminEP, true, "core.hello", map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}})
		return err
	}
	if hello() == nil {
		return nil
	}
	if err := n.svcCtl("Start"); err != nil {
		return err
	}
	deadline := time.Now().Add(90 * time.Second)
	for time.Now().Before(deadline) {
		if hello() == nil {
			return nil
		}
		time.Sleep(300 * time.Millisecond)
	}
	return fmt.Errorf("installed overlord %s: admin endpoint %s not ready", n.svc, n.adminEP)
}
