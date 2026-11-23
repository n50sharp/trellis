// Raw CDP pipe relay for pane.cdp {pane_id} (spec 008 design decision 1, takeover.go pattern).
package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
)

// PaneCDPParams are the pane.cdp JSON-RPC parameters.
type PaneCDPParams struct {
	PaneID string `json:"pane_id"`
}

// PaneCDPSession represents an exclusive attachment to a running pane's CDP pipes.
type PaneCDPSession struct {
	Pipe    io.ReadWriteCloser
	Done    <-chan struct{}
	Release func()
}

// PaneCDPOpener looks up paneID and acquires exclusive CDP pipe access.
type PaneCDPOpener func(paneID string) (*PaneCDPSession, *errs.Error)

// RegisterPaneCDP registers the aux-only pane.cdp takeover handler on srv.
func RegisterPaneCDP(srv *Server, open PaneCDPOpener) {
	srv.Handle("pane.cdp", func(_ context.Context, _ string, raw json.RawMessage) (any, *errs.Error) {
		if len(raw) == 0 || string(raw) == "null" {
			return nil, errs.New(errs.E_BAD_REQUEST, "pane.cdp: pane_id is required")
		}
		var p PaneCDPParams
		dec := json.NewDecoder(strings.NewReader(string(raw)))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&p); err != nil {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("pane.cdp: invalid params: %v", err))
		}
		if strings.TrimSpace(p.PaneID) == "" {
			return nil, errs.New(errs.E_BAD_REQUEST, "pane.cdp: pane_id is required")
		}
		if open == nil {
			return nil, errs.New(errs.E_UNAVAILABLE, "pane.cdp: not configured")
		}
		sess, e := open(p.PaneID)
		if e != nil {
			return nil, e
		}
		return Takeover{
			Result: OKResult{OK: true},
			Run:    func(ctx context.Context, conn io.ReadWriteCloser) { relayPaneCDP(ctx, conn, sess) },
		}, nil
	})
}

func relayPaneCDP(ctx context.Context, conn io.ReadWriteCloser, sess *PaneCDPSession) {
	defer func() {
		if sess != nil && sess.Release != nil {
			sess.Release()
		}
	}()
	defer conn.Close()
	if sess == nil || sess.Pipe == nil {
		return
	}
	upDone, downDone := make(chan struct{}), make(chan struct{})
	go func() { defer close(upDone); _, _ = io.Copy(sess.Pipe, conn) }()
	go func() { defer close(downDone); _, _ = io.Copy(conn, sess.Pipe) }()
	select {
	case <-upDone:
	case <-downDone:
	case <-sess.Done:
	case <-ctx.Done():
	}
	_ = conn.Close()
	<-upDone
	if dl, ok := sess.Pipe.(interface{ SetReadDeadline(time.Time) error }); ok {
		if dl.SetReadDeadline(time.Now()) == nil {
			<-downDone
			_ = dl.SetReadDeadline(time.Time{})
			return
		}
	}
	select {
	case <-downDone:
	case <-sess.Done:
		<-downDone
	default:
	}
}
