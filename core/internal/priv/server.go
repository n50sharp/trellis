package priv

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"time"
)

// Ops is what the helper can do. The real implementations are per OS (ops_linux.go, ops_windows.go); tests pass a fake.
// There is deliberately no method that runs a command: launching is the separate, policy-pinned ProcOps.
type Ops interface {
	CreateAccount(ctx context.Context, name string) (Response, error)
	DeleteAccount(ctx context.Context, name string) error
	ApplyACL(ctx context.Context, path, account, rights string) error
}

// AuditFunc receives every request and the answer given, including refusals. The helper logs them (journal / event log);
// the core also records its side in the ledger (accounts.recordPriv).
type AuditFunc func(peer string, req Request, resp Response)

// Server answers one request per connection.
type Server struct {
	Root      string // owner's Trellis state dir: acl.apply is limited to it
	OwnerID   string // the only peer allowed: decimal uid on Linux, SID string on Windows
	Ops       Ops
	Procs     ProcOps      // launch.as / process.stop / process.stat; nil answers launch.as not_implemented
	Policy    LaunchPolicy // what launch.as may start
	Audit     AuditFunc
	Timeout   time.Duration // per request, default 30s
	PeerOf    func(c io.ReadWriteCloser) (string, error)
	maxReqLen int64

	ownMu sync.Mutex
	own   map[int]bool // pids launch.as returned: the only ones process.stop / process.stat accept
}

const defaultMaxRequest = 4096

// Handle serves exactly one request on c and closes it. The peer is checked before anything is read.
func (s *Server) Handle(ctx context.Context, c io.ReadWriteCloser) {
	defer c.Close()
	limit := s.maxReqLen
	if limit == 0 {
		limit = defaultMaxRequest
	}
	// Read at most one bounded line first (so the client is never left blocked on its write), but parse and act on
	// nothing until the peer is known to be the owner.
	raw, rerr := bufio.NewReader(io.LimitReader(c, limit+1)).ReadBytes('\n')
	peer, err := s.PeerOf(c)
	if err != nil || peer != s.OwnerID {
		resp := Response{Version: Version, Code: CodeRefused, Error: "peer is not the owner of this helper"}
		if err != nil {
			resp.Error = "cannot identify the peer"
		}
		s.audit(peerLabel(peer, err), Request{Op: "(connect)"}, resp)
		writeResp(c, resp)
		return
	}
	timeout := s.Timeout
	if timeout == 0 {
		timeout = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if rerr != nil && !errors.Is(rerr, io.EOF) {
		s.reject(c, peer, Request{}, CodeBadRequest, "cannot read request")
		return
	}
	if int64(len(raw)) > limit {
		s.reject(c, peer, Request{}, CodeBadRequest, "request too large")
		return
	}
	req, err := ParseRequest(raw)
	if err != nil {
		s.reject(c, peer, Request{}, CodeBadRequest, err.Error())
		return
	}
	resp := s.dispatch(ctx, req)
	s.audit(peer, req, resp)
	writeResp(c, resp)
}

func (s *Server) dispatch(ctx context.Context, req Request) Response {
	if (req.Op == OpLaunchAs || req.Op == OpProcessStop || req.Op == OpProcessStat) && s.Procs == nil {
		return Response{Version: Version, Code: CodeNotYet, Error: "this helper was started without launch support"}
	}
	if err := req.Validate(s.Root); err != nil {
		return Response{Version: Version, Code: CodeRefused, Error: err.Error()}
	}
	if req.Op == OpLaunchAs || req.Op == OpProcessStop || req.Op == OpProcessStat {
		return s.dispatchProc(ctx, req)
	}
	resp := Response{OK: true, Version: Version}
	var err error
	switch req.Op {
	case OpHello:
	case OpAccountCreate:
		resp, err = s.Ops.CreateAccount(ctx, req.Name)
		resp.Version = Version
	case OpAccountDelete:
		err = s.Ops.DeleteAccount(ctx, req.Name)
	case OpACLApply:
		err = s.Ops.ApplyACL(ctx, req.Path, req.Account, req.Rights)
	}
	if err != nil {
		return Response{Version: Version, Code: CodeFailed, Error: err.Error()}
	}
	resp.OK = true
	return resp
}

func (s *Server) reject(c io.Writer, peer string, req Request, code, msg string) {
	resp := Response{Version: Version, Code: code, Error: msg}
	s.audit(peer, req, resp)
	writeResp(c, resp)
}

func (s *Server) audit(peer string, req Request, resp Response) {
	if s.Audit != nil {
		s.Audit(peer, req, resp)
	}
}

func peerLabel(peer string, err error) string {
	if err != nil {
		return "unknown"
	}
	return peer
}

func writeResp(w io.Writer, r Response) {
	b, _ := json.Marshal(r)
	_, _ = w.Write(append(b, '\n'))
}

// Serve accepts connections until ctx ends; each is handled in its own goroutine.
func (s *Server) Serve(ctx context.Context, l net.Listener) error {
	go func() { <-ctx.Done(); _ = l.Close() }()
	for {
		c, err := l.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		go s.Handle(ctx, c)
	}
}

func (s *Server) dispatchProc(ctx context.Context, req Request) Response {
	fail := func(code string, err error) Response {
		return Response{Version: Version, Code: code, Error: err.Error()}
	}
	ok := Response{OK: true, Version: Version}
	if req.Op == OpLaunchAs {
		spec, err := s.Policy.Check(req)
		if err != nil {
			return fail(CodeRefused, err)
		}
		pid, err := s.Procs.Launch(ctx, spec)
		if err != nil {
			return fail(CodeFailed, err)
		}
		s.ownMu.Lock()
		if s.own == nil {
			s.own = map[int]bool{}
		}
		s.own[pid] = true
		s.ownMu.Unlock()
		ok.PID = pid
		return ok
	}
	s.ownMu.Lock()
	mine := s.own[req.PID]
	s.ownMu.Unlock()
	if !mine {
		return fail(CodeRefused, fmt.Errorf("pid %d is not a process this helper started", req.PID))
	}
	if req.Op == OpProcessStop {
		if err := s.Procs.Stop(ctx, req.PID, req.Kill); err != nil {
			return fail(CodeFailed, err)
		}
		return ok
	}
	running, code, err := s.Procs.Stat(ctx, req.PID)
	if err != nil {
		return fail(CodeFailed, err)
	}
	ok.PID, ok.State = req.PID, "running"
	if !running {
		s.ownMu.Lock()
		delete(s.own, req.PID) // gone: a later reuse of the number is not ours
		s.ownMu.Unlock()
		ok.State, ok.ExitCode = "exited", code
	}
	return ok
}
