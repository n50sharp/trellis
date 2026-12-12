// Live core API handlers (docs/spec/05-design.md sections 2.2, 10.1-10.5; specs/008-app-control-slice
// design decision 6): HTTP POST live.publish, JSON-RPC takeover live.subscribe, and live.reply.
package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/live"
)

func init() {
	httpMethods["/live.publish"] = "live.publish"
	httpMethods["/live/publish"] = "live.publish"
}

// LiveService is the live messaging backend (*live.Service).
type LiveService interface {
	Publish(ctx context.Context, targetNode string, h live.Header, body []byte) (dropped bool, err error)
	Subscribe(kinds []string) (<-chan live.Message, func(), error)
	Reply(ctx context.Context, corrID string, payload []byte) error
}

// RegisterLive wires live.publish (HTTP POST), live.subscribe and live.reply onto s.
func (s *Server) RegisterLive(svc LiveService) {
	prev := s.HTTP
	s.HTTP = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/live.publish" || r.URL.Path == "/live/publish" {
			handleLivePublish(svc, w, r)
			return
		}
		if prev != nil {
			prev.ServeHTTP(w, r)
			return
		}
		WriteHTTPError(w, http.StatusNotFound, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("no HTTP method at %q", r.URL.Path)))
	})
	s.Handle("live.subscribe", func(_ context.Context, _ string, raw json.RawMessage) (any, *errs.Error) {
		var p struct {
			Kinds []string `json:"kinds,omitempty"`
		}
		if len(raw) > 0 && string(raw) != "null" && json.Unmarshal(raw, &p) != nil {
			return nil, errs.New(errs.E_BAD_REQUEST, "invalid live.subscribe params")
		}
		ch, cancel, err := svc.Subscribe(p.Kinds)
		if err != nil {
			return nil, asErrs(err)
		}
		return Takeover{Result: map[string]bool{"subscribed": true}, Run: func(ctx context.Context, conn io.ReadWriteCloser) {
			defer cancel()
			ctx, stop := context.WithCancel(ctx)
			defer stop()
			go func() { _, _ = io.Copy(io.Discard, bufio.NewReader(conn)); stop() }()
			enc := json.NewEncoder(conn)
			for {
				select {
				case <-ctx.Done():
					return
				case m, ok := <-ch:
					if !ok || encodeWithDeadline(enc, conn, m) != nil {
						return
					}
				}
			}
		}}, nil
	})
	s.Handle("live.reply", func(ctx context.Context, _ string, raw json.RawMessage) (any, *errs.Error) {
		var p struct {
			CorrID  string          `json:"corr_id"`
			Payload json.RawMessage `json:"payload"`
		}
		if err := json.Unmarshal(raw, &p); err != nil || p.CorrID == "" || len(p.Payload) == 0 {
			return nil, errs.New(errs.E_BAD_REQUEST, "live.reply requires corr_id and payload")
		}
		if err := svc.Reply(ctx, p.CorrID, p.Payload); err != nil {
			return nil, asErrs(err)
		}
		return OKResult{OK: true}, nil
	})
}

// StreamWriteDeadline is how long one write to a live.subscribe or fleet.subscribe client may block (R206): a
// client that stopped reading loses its stream after this, instead of pinning its queued frames until the pipe closes.
const StreamWriteDeadline = 5 * time.Second

// encodeWithDeadline writes v as one JSON line. A write still blocked after StreamWriteDeadline closes conn, which
// fails the write; the caller then returns and its deferred cancel unsubscribes. (The takeover connection hides
// SetWriteDeadline, so a timer that closes it is the one way that works on every transport.)
func encodeWithDeadline(enc *json.Encoder, conn io.Closer, v any) error {
	t := time.AfterFunc(StreamWriteDeadline, func() { _ = conn.Close() })
	defer t.Stop()
	return enc.Encode(v)
}

func handleLivePublish(svc LiveService, w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteHTTPError(w, http.StatusMethodNotAllowed, errs.New(errs.E_BAD_REQUEST, "live.publish requires POST"))
		return
	}
	var hdr live.Header
	if err := json.Unmarshal([]byte(r.Header.Get(live.HeaderLiveReq)), &hdr); err != nil {
		WriteHTTPError(w, http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, "invalid or missing Trellis-Live-Req"))
		return
	}
	spec, ok := fleet.DefaultKinds().Lookup(hdr.Kind)
	if !ok || !strings.HasPrefix(hdr.Kind, "live.") {
		WriteHTTPError(w, http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, "unknown live kind "+hdr.Kind))
		return
	}
	if spec.Origin == fleet.OriginC || hdr.Origin == envelope.OriginCore {
		WriteHTTPError(w, http.StatusForbidden, errs.New(errs.E_FORBIDDEN, "origin core kinds cannot be published by aux"))
		return
	}
	hdr.Origin = envelope.OriginAux
	body, err := io.ReadAll(io.LimitReader(r.Body, live.MaxBodyBytes+1))
	if err != nil || len(body) > live.MaxBodyBytes {
		WriteHTTPError(w, http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, "body read failed or exceeds 512 KiB"))
		return
	}
	if (hdr.BodyLen != 0 && hdr.BodyLen != len(body)) || (hdr.BodySHA256 != "" && hdr.BodySHA256 != live.BodySHA256(body)) {
		WriteHTTPError(w, http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, "body_len or body_sha256 mismatch"))
		return
	}
	if hdr.BodyType == "application/json" && len(body) > 0 {
		canon, err := envelope.Canonical(body)
		if err != nil || ((hdr.BodyLen != 0 || hdr.BodySHA256 != "") && !bytes.Equal(canon, body)) {
			WriteHTTPError(w, http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, "JSON body must be valid JCS"))
			return
		}
		body = canon
	}
	to := r.URL.Query().Get("to")
	if to == "" {
		to = r.Header.Get(live.HeaderLiveTo)
	}
	dropped, err := svc.Publish(r.Context(), to, hdr, body)
	if err != nil {
		e := asErrs(err)
		status := map[string]int{errs.E_FORBIDDEN: 403, errs.E_BAD_REQUEST: 400, errs.E_UNAVAILABLE: 503}[e.Code]
		if status == 0 {
			status = 500
		}
		WriteHTTPError(w, status, e)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "dropped": dropped})
}

func asErrs(err error) *errs.Error {
	var e *errs.Error
	if errors.As(err, &e) {
		return e
	}
	return errs.New(errs.E_INTERNAL, err.Error())
}
