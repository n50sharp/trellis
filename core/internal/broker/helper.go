package broker

// The privileged helper channel (T043; plan decision 4): the core runs each approved action in a child
// process started from its own executable (`trellisd helper`), root on Linux, LocalSystem on Windows. The
// child reads one HelperRequest as JSON on stdin, re-verifies everything with the platform runner
// (`newPlatformRunner`) against the trust store file and its own used-grants table, and writes one
// HelperResponse as JSON on stdout. HelperRunner is the core side and implements Runner.

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
)

// Helper limits.
const (
	// HelperTimeout bounds one helper process (the longest op timeout plus start-up slack).
	HelperTimeout    = 6 * time.Minute
	maxHelperRequest = 8 << 20
	maxHelperOutput  = 1 << 20
	// TrustStoreFile and HelperUsedFile live in <state>/broker.
	TrustStoreFile = "trust.json"
	HelperUsedFile = "helper_used_grants.json"
)

// HelperRequest is what the core sends the helper.
type HelperRequest struct {
	Grant      Grant    `json:"grant"`
	Action     Action   `json:"action"`
	TrustStore string   `json:"trust_store"`           // trust store file (WriteTrustStore)
	NodeID     string   `json:"node_id"`               // this node
	UsedGrants string   `json:"used_grants,omitempty"` // the helper's own single-use table
	DenyRoots  []string `json:"deny_roots,omitempty"`  // fs.write_outside refuses these trees
}

// HelperResponse is what the helper answers: the transcript, and the error when the op was refused or failed.
type HelperResponse struct {
	Transcript
	Stdout    []byte      `json:"stdout"`
	Stderr    []byte      `json:"stderr"`
	Truncated bool        `json:"truncated,omitempty"`
	Error     *errs.Error `json:"error,omitempty"`
}

type trustFile struct {
	Keys map[string]string `json:"keys"` // key id -> base64 Ed25519 public key
}

// WriteTrustStore saves t's public keys to path (atomically, 0600).
func WriteTrustStore(path string, t *TrustStore) error {
	f := trustFile{Keys: map[string]string{}}
	t.mu.RLock()
	for id, k := range t.keys {
		f.Keys[id] = base64.StdEncoding.EncodeToString(k)
	}
	t.mu.RUnlock()
	return writeJSON(path, f)
}

// LoadTrustStore reads a trust store file written by WriteTrustStore.
func LoadTrustStore(path string) (*TrustStore, error) {
	var f trustFile
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, errs.New(errs.EUnavailable, fmt.Sprintf("broker helper: read trust store: %v", err))
	}
	if err := json.Unmarshal(b, &f); err != nil || len(f.Keys) == 0 {
		return nil, errs.New(errs.EUnavailable, "broker helper: trust store is empty or corrupt")
	}
	t := &TrustStore{keys: map[string]ed25519.PublicKey{}}
	for id, s := range f.Keys {
		k, err := base64.StdEncoding.DecodeString(s)
		if err != nil || len(k) != ed25519.PublicKeySize {
			return nil, errs.New(errs.EUnavailable, "broker helper: bad key "+id+" in trust store")
		}
		t.Add(id, k)
	}
	return t, nil
}

func asErr(err error) *errs.Error {
	var e *errs.Error
	if errors.As(err, &e) {
		return e
	}
	return errs.New(errs.EInternal, err.Error())
}

// ServeHelper is the body of `trellisd helper`: one request from in, one response to out. It returns the
// process exit code (0 when a response was written, whatever the op's outcome).
func ServeHelper(ctx context.Context, in io.Reader, out io.Writer) int {
	return serveHelper(ctx, in, out, newPlatformRunner)
}

func serveHelper(ctx context.Context, in io.Reader, out io.Writer, build func(*TrustStore, string, []string, *UsedGrants) Runner) int {
	resp := helperRunWith(ctx, in, build)
	if resp.Stdout == nil {
		resp.Stdout = []byte{}
	}
	if resp.Stderr == nil {
		resp.Stderr = []byte{}
	}
	if err := json.NewEncoder(out).Encode(resp); err != nil {
		return 1
	}
	return 0
}

func helperRun(ctx context.Context, in io.Reader) HelperResponse {
	return helperRunWith(ctx, in, newPlatformRunner)
}

func helperRunWith(ctx context.Context, in io.Reader, build func(*TrustStore, string, []string, *UsedGrants) Runner) HelperResponse {
	fail := func(err error) HelperResponse {
		return HelperResponse{Transcript: Transcript{ExitCode: -1}, Error: asErr(err)}
	}
	b, err := io.ReadAll(io.LimitReader(in, maxHelperRequest+1))
	if err != nil || len(b) > maxHelperRequest {
		return fail(errs.New(errs.EBadRequest, "broker helper: request unreadable or too large"))
	}
	var req HelperRequest
	dec := json.NewDecoder(strings.NewReader(string(b)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		return fail(errs.New(errs.EBadRequest, "broker helper: bad request: "+err.Error()))
	}
	trust, err := LoadTrustStore(req.TrustStore)
	if err != nil {
		return fail(err)
	}
	var used *UsedGrants
	if req.UsedGrants != "" {
		if used, err = OpenUsedGrants(req.UsedGrants); err != nil {
			return fail(err)
		}
	}
	r := build(trust, req.NodeID, req.DenyRoots, used)
	tr, err := r.Run(ctx, req.Grant, req.Action)
	resp := HelperResponse{Transcript: tr, Stdout: tr.Stdout, Stderr: tr.Stderr,
		Truncated: strings.HasSuffix(string(tr.Stdout), TruncatedMarker) || strings.HasSuffix(string(tr.Stderr), TruncatedMarker)}
	if err != nil {
		resp.Error = asErr(err)
	}
	return resp
}

// HelperRunner implements Runner by starting the helper as a child of the core.
type HelperRunner struct {
	// Exe is the helper binary ("" = the core's own executable, os.Executable) and Args its arguments
	// (nil = ["helper"]).
	Exe  string
	Args []string
	// StateDir is the core state directory: the trust store and the helper's used-grants table live in
	// StateDir/broker.
	StateDir  string
	NodeID    string
	DenyRoots []string
	Timeout   time.Duration // 0 = HelperTimeout
}

// PublishTrust writes the trust store file the helper verifies grants with. Call once after broker.New.
func (h *HelperRunner) PublishTrust(t *TrustStore) error {
	dir := filepath.Join(h.StateDir, "broker")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("broker helper: mkdir: %v", err))
	}
	return WriteTrustStore(filepath.Join(dir, TrustStoreFile), t)
}

// Run implements Runner.
func (h *HelperRunner) Run(ctx context.Context, g Grant, a Action) (Transcript, error) {
	exe := h.Exe
	if exe == "" {
		var err error
		if exe, err = os.Executable(); err != nil {
			return Transcript{ExitCode: -1}, errs.New(errs.EUnavailable, "broker helper: own executable: "+err.Error())
		}
	}
	args := h.Args
	if args == nil {
		args = []string{"helper"}
	}
	dir := filepath.Join(h.StateDir, "broker")
	req, err := json.Marshal(HelperRequest{Grant: g, Action: a, TrustStore: filepath.Join(dir, TrustStoreFile), NodeID: h.NodeID,
		UsedGrants: filepath.Join(dir, HelperUsedFile), DenyRoots: h.DenyRoots})
	if err != nil {
		return Transcript{ExitCode: -1}, errs.New(errs.EInternal, "broker helper: encode request")
	}
	timeout := h.Timeout
	if timeout <= 0 {
		timeout = HelperTimeout
	}
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	c := exec.CommandContext(cctx, exe, args...)
	c.Env = platformEnv()
	c.Dir = filepath.Dir(exe)
	c.Stdin = strings.NewReader(string(req))
	var stdout, stderr capped
	stdout.limit, stderr.limit = maxHelperOutput, MaxOutputBytes
	c.Stdout, c.Stderr = &stdout, &stderr
	c.WaitDelay = 2 * time.Second
	runErr := c.Run()
	if cctx.Err() != nil {
		return Transcript{ExitCode: -1}, errs.New(errs.ETimeout, "broker helper: did not answer within "+timeout.String())
	}
	var resp HelperResponse
	if err := json.Unmarshal(stdout.buf.Bytes(), &resp); err != nil {
		msg := fmt.Sprintf("broker helper: no valid response (%v): %v %s", runErr, err, strings.TrimSpace(stderr.buf.String()))
		return Transcript{ExitCode: -1}, errs.New(errs.EInternal, msg)
	}
	tr := resp.Transcript
	tr.Stdout, tr.Stderr = resp.Stdout, resp.Stderr
	if resp.Error != nil {
		return tr, resp.Error
	}
	return tr, nil
}
