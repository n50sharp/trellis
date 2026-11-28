package priv

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"time"
)

// Ops is what the helper can do. The real implementations are per OS (ops_linux.go, ops_windows.go); tests pass a fake.
// There is deliberately no method that runs a command: card 4b adds LaunchAs as its own op.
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
	Audit     AuditFunc
	Timeout   time.Duration // per request, default 30s
	PeerOf    func(c io.ReadWriteCloser) (string, error)
	maxReqLen int64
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
	if req.Op == OpLaunchAs {
		return Response{Version: Version, Code: CodeNotYet, Error: "launch-as is not in this helper version (R33 card 4b)"}
	}
	if err := req.Validate(s.Root); err != nil {
		return Response{Version: Version, Code: CodeRefused, Error: err.Error()}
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
