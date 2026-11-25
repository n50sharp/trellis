//go:build e2e && privileged

// Cross-machine overlord coordinator for core/e2e/e2e006 (used when scripts/e2e006-win.sh runs
// the suite as TRELLIS_E2E_ROLE=minion on Windows against a live Linux overlord on the tailnet).
// Never transmits or prints auth keys; authenticated with a per-run random bearer token.
package e2e006_test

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
	"trellis.dev/core/internal/fleetd"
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

func (c *coordClient) ensureOverlord(t *testing.T, heartbeatS int, overlordHost string) fleetd.RealmStatus {
	t.Helper()
	var st fleetd.RealmStatus
	c.call(t, "/v1/ensure-overlord", map[string]any{
		"heartbeat_s":   heartbeatS,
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

func (c *coordClient) exportPin(t *testing.T) []byte {
	t.Helper()
	var out struct {
		Pin json.RawMessage `json:"pin"`
	}
	c.call(t, "/v1/export-pin", nil, &out)
	return out.Pin
}

func (c *coordClient) registerMinion(t *testing.T, tailnetKey, nodePub, host, osName string) string {
	t.Helper()
	var out struct {
		NodeID string `json:"node_id"`
	}
	c.call(t, "/v1/register-minion", map[string]string{
		"tailnet_key": tailnetKey, "node_pub": nodePub, "host": host, "os": osName,
	}, &out)
	return out.NodeID
}

func (c *coordClient) promote(t *testing.T) fleetd.RealmStatus {
	t.Helper()
	var st fleetd.RealmStatus
	c.call(t, "/v1/promote", nil, &st)
	return st
}

func (c *coordClient) sendPing(t *testing.T, to, nonce string) fleetd.SendResult {
	t.Helper()
	var res fleetd.SendResult
	c.call(t, "/v1/send-ping", map[string]string{"to": to, "nonce": nonce}, &res)
	return res
}

func (c *coordClient) sendManyPings(t *testing.T, to string, count int) []string {
	t.Helper()
	var out struct {
		MsgIDs []string `json:"msg_ids"`
	}
	c.call(t, "/v1/send-many-pings", map[string]any{"to": to, "count": count}, &out)
	return out.MsgIDs
}

func (c *coordClient) startImpostor(t *testing.T) fleetd.RealmStatus {
	t.Helper()
	var st fleetd.RealmStatus
	c.call(t, "/v1/start-impostor", nil, &st)
	return st
}

func (c *coordClient) stopImpostor(t *testing.T) {
	t.Helper()
	c.call(t, "/v1/stop-impostor", nil, nil)
}

func (c *coordClient) scanPorts(t *testing.T, minionNodeKey string) portScanResult {
	t.Helper()
	var out portScanResult
	c.call(t, "/v1/scan-ports", map[string]string{"node_key": minionNodeKey}, &out)
	return out
}

func (c *coordClient) overlordLedger(t *testing.T) []api.EventRecord {
	t.Helper()
	var out struct {
		Events []api.EventRecord `json:"events"`
	}
	c.call(t, "/v1/ledger", nil, &out)
	return out.Events
}

func (c *coordClient) startHelloSubscribe(t *testing.T) {
	t.Helper()
	c.call(t, "/v1/sub-hello-start", nil, nil)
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

func (c *coordClient) startHeartbeatSubscribe(t *testing.T) {
	t.Helper()
	c.call(t, "/v1/sub-hb-start", nil, nil)
}

func (c *coordClient) waitHeartbeat(t *testing.T, nodeID string, timeout time.Duration) json.RawMessage {
	t.Helper()
	var out struct {
		Payload json.RawMessage `json:"payload"`
	}
	c.call(t, "/v1/sub-hb-wait", map[string]any{
		"node_id": nodeID, "timeout_ms": int(timeout / time.Millisecond),
	}, &out)
	return out.Payload
}

// ---------------------------------------------------------------------------------------------------------
// Linux coordinator server (started with TRELLIS_E2E_COORDINATOR=1)

type coordNode struct {
	name       string
	root       string
	stateDir   string
	ledgerPath string
	coreConfig string
	egressPath string
	sandbox    string
	homesDir   string
	wsDir      string
	relDir     string
	auxEP      string
	adminEP    string
	hostname   string
	keyFile    string
	heartbeatS int
	forceRealm bool
	proc       *managedProc
	svc        string // set when attached to an installed overlord service (T188)
}

type coordServer struct {
	mu          sync.Mutex
	trellisdExe string
	policyDir   string
	overlordKey string
	memberKey   string
	token       string
	attach      attachCfg
	ov          *coordNode
	imp         *coordNode
	helloCancel func()
	helloCh     <-chan fleetd.Delivery
	hbCancel    func()
	hbCh        <-chan fleetd.Delivery
}

func runCoordinatorMain() error {
	listenAddr := strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_LISTEN"))
	if listenAddr == "" {
		listenAddr = "0.0.0.0:0"
	}
	tokenFile := strings.TrimSpace(os.Getenv("TRELLIS_E2E_COORD_TOKEN_FILE"))
	var token string
	if tokenFile != "" {
		b, err := os.ReadFile(tokenFile)
		if err != nil {
			return err
		}
		token = strings.TrimSpace(string(b))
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
		arch := "amd64"
		if runtime.GOARCH == "arm64" {
			arch = "arm64"
		}
		trellisdExe = filepath.Join(repoRoot, "bin", runtime.GOOS+"-"+arch, "trellisd"+exeSuffix())
	}

	cs := &coordServer{
		trellisdExe: trellisdExe,
		policyDir:   filepath.Join(repoRoot, "policy"),
		overlordKey: overlordKey,
		memberKey:   strings.TrimSpace(os.Getenv("TRELLIS_E2E_MEMBER_AUTHKEY_FILE")),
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
	if cs.helloCancel != nil {
		cs.helloCancel()
		cs.helloCancel = nil
	}
	if cs.hbCancel != nil {
		cs.hbCancel()
		cs.hbCancel = nil
	}
	for _, n := range []*coordNode{cs.imp, cs.ov} {
		if n != nil && n.svc != "" {
			continue // an installed overlord is not the coordinator's to stop, log out or delete
		}
		if n != nil {
			n.stop()
			logoutTSNetRaw(n.stateDir, n.hostname)
			if sd := filepath.Dir(n.auxEP); sd != "" && sd != n.root {
				_ = os.RemoveAll(sd)
			}
			_ = os.RemoveAll(n.root)
		}
	}
	cs.imp, cs.ov = nil, nil
}

func logoutTSNetRaw(stateDir, hostname string) {
	logoutTailnetState(nil, stateDir, hostname)
}

func (cs *coordServer) handler() http.Handler {
	mux := http.NewServeMux()
	auth := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			if cs.token != "" {
				got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
				if subtle.ConstantTimeCompare([]byte(got), []byte(cs.token)) != 1 {
					http.Error(w, "unauthorized", http.StatusUnauthorized)
					return
				}
			}
			next(w, r)
		}
	}
	mux.HandleFunc("/v1/reset", auth(cs.handleReset))
	mux.HandleFunc("/v1/ensure-overlord", auth(cs.handleEnsureOverlord))
	mux.HandleFunc("/v1/stop-overlord", auth(cs.handleStopOverlord))
	mux.HandleFunc("/v1/kill9-overlord", auth(cs.handleKill9Overlord))
	mux.HandleFunc("/v1/start-overlord", auth(cs.handleStartOverlord))
	mux.HandleFunc("/v1/export-pin", auth(cs.handleExportPin))
	mux.HandleFunc("/v1/register-minion", auth(cs.handleRegisterMinion))
	mux.HandleFunc("/v1/promote", auth(cs.handlePromote))
	mux.HandleFunc("/v1/send-ping", auth(cs.handleSendPing))
	mux.HandleFunc("/v1/send-many-pings", auth(cs.handleSendManyPings))
	mux.HandleFunc("/v1/start-impostor", auth(cs.handleStartImpostor))
	mux.HandleFunc("/v1/stop-impostor", auth(cs.handleStopImpostor))
	mux.HandleFunc("/v1/scan-ports", auth(cs.handleScanPorts))
	mux.HandleFunc("/v1/ledger", auth(cs.handleLedger))
	mux.HandleFunc("/v1/sub-hello-start", auth(cs.handleSubHelloStart))
	mux.HandleFunc("/v1/sub-hello-collect", auth(cs.handleSubHelloCollect))
	mux.HandleFunc("/v1/sub-hb-start", auth(cs.handleSubHBStart))
	mux.HandleFunc("/v1/sub-hb-wait", auth(cs.handleSubHBWait))
	return mux
}

func (cs *coordServer) newCoordNode(name, hostname string, heartbeatS int, forceRealm bool) (*coordNode, error) {
	root, err := os.MkdirTemp("", "trellis-test-e6c-"+name+"-")
	if err != nil {
		return nil, err
	}
	sockDir := root
	if runtime.GOOS != "windows" {
		if sd, err := os.MkdirTemp("/tmp", "trellis-e6cep-*"); err == nil {
			sockDir = sd
		}
	}
	if heartbeatS <= 0 {
		heartbeatS = 15
	}
	n := &coordNode{
		name:       name,
		root:       root,
		stateDir:   filepath.Join(root, "state"),
		ledgerPath: filepath.Join(root, "state", "ledger.db"),
		coreConfig: filepath.Join(root, "core.toml"),
		egressPath: filepath.Join(root, "egress.toml"),
		sandbox:    filepath.Join(root, "sandbox.toml"),
		homesDir:   filepath.Join(root, "homes"),
		wsDir:      filepath.Join(root, "ws"),
		relDir:     filepath.Join(root, "rel"),
		auxEP:      filepath.Join(sockDir, "aux.sock"),
		adminEP:    filepath.Join(sockDir, "admin.sock"),
		hostname:   hostname,
		keyFile:    cs.overlordKey,
		heartbeatS: heartbeatS,
		forceRealm: forceRealm,
	}
	for _, d := range []string{n.stateDir, n.homesDir, n.wsDir, n.relDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	if err := os.WriteFile(n.sandbox, []byte("schema_version = 1\n\n[linux]\nmode = \"auto\"\n"), 0o600); err != nil {
		return nil, err
	}
	cfg := fmt.Sprintf("[fleet]\nenabled = true\nheartbeat_s = %d\nhostname = %q\nauthkey_file = %q\n",
		heartbeatS, hostname, cs.overlordKey)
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
	if n.forceRealm {
		args = append(args, "--force-realm")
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
			lastErr := ""
			if _, err := callJSONRPC(n.adminEP, true, "core.hello", map[string]any{
				"client_version": "0.1.0", "api": []string{"core.v1"},
			}); err != nil {
				lastErr = err.Error()
			}
			p.stop()
			n.proc = nil
			return fmt.Errorf("timeout waiting for READY (last admin core.hello error: %s)\nstdout:\n%s\nstderr:\n%s",
				lastErr, p.stdoutString(), p.stderrString())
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

func (cs *coordServer) handleReset(w http.ResponseWriter, _ *http.Request) {
	cs.cleanupAll()
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleEnsureOverlord(w http.ResponseWriter, r *http.Request) {
	var req struct {
		HeartbeatS   int    `json:"heartbeat_s"`
		OverlordHost string `json:"overlord_host"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	desiredHost := ""
	if h := strings.TrimSpace(req.OverlordHost); h != "" {
		desiredHost = strings.TrimPrefix(strings.ToLower(h), "trellis-overlord-")
		if !strings.HasPrefix(desiredHost, e6HostPrefix) {
			desiredHost = e6HostPrefix + desiredHost
		}
	}
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.ov == nil && cs.attach.admin != "" {
		cs.ov = cs.attach.node()
	}
	if cs.ov != nil && cs.ov.svc == "" && ((req.HeartbeatS > 0 && cs.ov.heartbeatS != req.HeartbeatS) || (desiredHost != "" && cs.ov.hostname != desiredHost)) {
		cs.ov.stop()
		logoutTSNetRaw(cs.ov.stateDir, cs.ov.hostname)
		_ = os.RemoveAll(cs.ov.root)
		cs.ov = nil
	}
	if cs.ov == nil {
		host := testHostname("winov")
		if desiredHost != "" {
			host = desiredHost
		}
		n, err := cs.newCoordNode("ov", host, req.HeartbeatS, false)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		if err := n.start(cs.trellisdExe, cs.policyDir); err != nil {
			logoutTSNetRaw(n.stateDir, n.hostname)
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
	if cs.helloCancel != nil {
		cs.helloCancel()
		cs.helloCancel = nil
	}
	if cs.hbCancel != nil {
		cs.hbCancel()
		cs.hbCancel = nil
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

func (cs *coordServer) handleStartOverlord(w http.ResponseWriter, _ *http.Request) {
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
	st, err := cs.ov.realmStatus()
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeHTTPJSON(w, st)
}

func (cs *coordServer) handleExportPin(w http.ResponseWriter, _ *http.Request) {
	cs.mu.Lock()
	ov := cs.ov
	cs.mu.Unlock()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	pinPath := filepath.Join(ov.root, "pin.json")
	out, err := exec.Command(cs.trellisdExe, "realm", "export-pin", pinPath,
		"--state-dir", ov.stateDir, adminEndpointFlag(), ov.adminEP).CombinedOutput()
	if err != nil {
		http.Error(w, fmt.Sprintf("%v: %s", err, out), 500)
		return
	}
	b, err := os.ReadFile(pinPath)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeHTTPJSON(w, map[string]json.RawMessage{"pin": b})
}

func (cs *coordServer) handleRegisterMinion(w http.ResponseWriter, r *http.Request) {
	var req struct {
		TailnetKey string `json:"tailnet_key"`
		NodePub    string `json:"node_pub"`
		Host       string `json:"host"`
		OS         string `json:"os"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	cs.mu.Lock()
	ov := cs.ov
	cs.mu.Unlock()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	out, err := exec.Command(cs.trellisdExe, "node", "add", req.TailnetKey, req.NodePub,
		"--host", req.Host, "--os", req.OS, "--state-dir", ov.stateDir).CombinedOutput()
	if err != nil {
		http.Error(w, fmt.Sprintf("%v: %s", err, out), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(out)
}

func (cs *coordServer) handlePromote(w http.ResponseWriter, _ *http.Request) {
	cs.mu.Lock()
	ov := cs.ov
	cs.mu.Unlock()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	out, err := exec.Command(cs.trellisdExe, "realm", "promote",
		"--state-dir", ov.stateDir, adminEndpointFlag(), ov.adminEP).CombinedOutput()
	if err != nil {
		http.Error(w, fmt.Sprintf("%v: %s", err, out), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(out)
}

func (cs *coordServer) handleSendPing(w http.ResponseWriter, r *http.Request) {
	var req struct {
		To    string `json:"to"`
		Nonce string `json:"nonce"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	cs.mu.Lock()
	ov := cs.ov
	cs.mu.Unlock()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	raw, err := callJSONRPC(ov.adminEP, true, "fleet.send", map[string]any{
		"kind": "node.ping", "to": req.To, "payload": map[string]string{"nonce": req.Nonce},
	})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (cs *coordServer) handleSendManyPings(w http.ResponseWriter, r *http.Request) {
	var req struct {
		To    string `json:"to"`
		Count int    `json:"count"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	cs.mu.Lock()
	ov := cs.ov
	cs.mu.Unlock()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	ids := make([]string, 0, req.Count)
	for i := 0; i < req.Count; i++ {
		raw, err := callJSONRPC(ov.adminEP, true, "fleet.send", map[string]any{
			"kind": "node.ping", "to": req.To, "payload": map[string]string{"nonce": fmt.Sprintf("c-%03d", i)},
		})
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		var res fleetd.SendResult
		if err := json.Unmarshal(raw, &res); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		ids = append(ids, res.MsgID)
	}
	writeHTTPJSON(w, map[string]any{"msg_ids": ids})
}

func (cs *coordServer) handleStartImpostor(w http.ResponseWriter, _ *http.Request) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.imp != nil {
		cs.imp.stop()
		logoutTSNetRaw(cs.imp.stateDir, cs.imp.hostname)
		_ = os.RemoveAll(cs.imp.root)
		cs.imp = nil
	}
	imp, err := cs.newCoordNode("imp", testHostname("imp"), 15, true)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if err := imp.start(cs.trellisdExe, cs.policyDir); err != nil {
		logoutTSNetRaw(imp.stateDir, imp.hostname)
		_ = os.RemoveAll(imp.root)
		http.Error(w, err.Error(), 500)
		return
	}
	cs.imp = imp
	st, err := imp.realmStatus()
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeHTTPJSON(w, st)
}

func (cs *coordServer) handleStopImpostor(w http.ResponseWriter, _ *http.Request) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.imp != nil {
		cs.imp.stop()
		logoutTSNetRaw(cs.imp.stateDir, cs.imp.hostname)
		_ = os.RemoveAll(cs.imp.root)
		cs.imp = nil
	}
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleScanPorts(w http.ResponseWriter, r *http.Request) {
	var req struct {
		NodeKey string `json:"node_key"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	if strings.TrimSpace(req.NodeKey) == "" {
		http.Error(w, "node_key is required", 400)
		return
	}
	cs.mu.Lock()
	var ovNodeKey string
	if cs.ov != nil && cs.ov.proc != nil {
		if st, err := cs.ov.realmStatus(); err == nil {
			ovNodeKey = st.NodeKey
		}
	}
	memberKey := cs.memberKey
	overlordKey := cs.overlordKey
	cs.mu.Unlock()

	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Minute)
	defer cancel()
	res, err := scanMinionFromTailnet(ctx, memberKey, overlordKey, ovNodeKey, req.NodeKey)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeHTTPJSON(w, res)
}

func (cs *coordServer) handleLedger(w http.ResponseWriter, _ *http.Request) {
	cs.mu.Lock()
	ov := cs.ov
	cs.mu.Unlock()
	if ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	var out []api.EventRecord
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
		out = append(out, res.Events...)
		if len(res.Events) < 500 {
			break
		}
		from = res.Events[len(res.Events)-1].Seq + 1
	}
	writeHTTPJSON(w, map[string]any{"events": out})
}

func (cs *coordServer) handleSubHelloStart(w http.ResponseWriter, _ *http.Request) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	if cs.helloCancel != nil {
		cs.helloCancel()
	}
	ch, cancel, err := subscribeStream(cs.ov.adminEP, []string{"hello"})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	cs.helloCh, cs.helloCancel = ch, cancel
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleSubHelloCollect(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Prefix    string `json:"prefix"`
		Want      int    `json:"want"`
		TimeoutMS int    `json:"timeout_ms"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	cs.mu.Lock()
	ch := cs.helloCh
	cs.mu.Unlock()
	if ch == nil {
		http.Error(w, "not subscribed", 400)
		return
	}
	deadline := time.After(time.Duration(req.TimeoutMS) * time.Millisecond)
	var seqs []string
	for len(seqs) < req.Want {
		select {
		case d, ok := <-ch:
			if !ok {
				http.Error(w, "subscription closed", 500)
				return
			}
			var h struct {
				Versions map[string]string `json:"versions"`
			}
			_ = json.Unmarshal(d.Envelope.Payload, &h)
			if a := h.Versions["aux"]; strings.HasPrefix(a, req.Prefix) {
				seqs = append(seqs, a)
			}
		case <-deadline:
			http.Error(w, fmt.Sprintf("got %d/%d hellos", len(seqs), req.Want), 504)
			return
		}
	}
	writeHTTPJSON(w, map[string]any{"seqs": seqs})
}

func (cs *coordServer) handleSubHBStart(w http.ResponseWriter, _ *http.Request) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if cs.ov == nil {
		http.Error(w, "no overlord", 400)
		return
	}
	if cs.hbCancel != nil {
		cs.hbCancel()
	}
	ch, cancel, err := subscribeStream(cs.ov.adminEP, []string{"heartbeat"})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	cs.hbCh, cs.hbCancel = ch, cancel
	writeHTTPJSON(w, map[string]bool{"ok": true})
}

func (cs *coordServer) handleSubHBWait(w http.ResponseWriter, r *http.Request) {
	var req struct {
		NodeID    string `json:"node_id"`
		TimeoutMS int    `json:"timeout_ms"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	cs.mu.Lock()
	ch := cs.hbCh
	cs.mu.Unlock()
	if ch == nil {
		http.Error(w, "not subscribed", 400)
		return
	}
	deadline := time.After(time.Duration(req.TimeoutMS) * time.Millisecond)
	for {
		select {
		case d, ok := <-ch:
			if !ok {
				http.Error(w, "subscription closed", 500)
				return
			}
			if req.NodeID == "" || d.From == req.NodeID {
				writeHTTPJSON(w, map[string]any{"payload": d.Envelope.Payload})
				return
			}
		case <-deadline:
			http.Error(w, "timed out waiting for heartbeat", 504)
			return
		}
	}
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
