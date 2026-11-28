// Agent pane tools proxy: pane.open, pane.snapshot, pane.act, pane.lease, pane.list (architecture A10 "Provides";
// spec 008 card T093 item 4, design decisions 7 to 9; defect card t_5ed8bddd). The A10 PaneController lives in
// aux-node; the core forwards each call over the node-local aux pane socket (newline JSON-RPC 2.0, the aux.v1
// envelope) and returns the controller's result unchanged. The core stamps agent_id from the caller's principal,
// so an agent can only ever name itself; the controller then enforces per-agent pane ownership.
package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"runtime"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
)

// DefaultPaneSocket is the aux-node pane controller socket (mirrors aux-node DEFAULT_LINUX_PANE_SOCKET).
const DefaultPaneSocket = "/run/trellis/aux/pane.sock"

// paneMaxReply caps one aux reply line (snapshots and screenshots are well below this).
const paneMaxReply = 8 << 20

// PaneViewport is the optional pane viewport in CSS px.
type PaneViewport struct {
	W int `json:"w"`
	H int `json:"h"`
}

// PaneOpenParams are the pane.open parameters. agent_id is set by the core for agent callers.
type PaneOpenParams struct {
	AgentID   string        `json:"agent_id,omitempty"`
	SessionID string        `json:"session_id,omitempty"`
	URL       string        `json:"url"`
	Viewport  *PaneViewport `json:"viewport,omitempty"`
	// Canvas opens the pane straight into an Operation canvas slot: "main" or "canvas2" (D17). Empty: no slot.
	Canvas string `json:"canvas,omitempty"`
}

// PaneCanvasShowParams are the pane.canvas_show parameters: show an already open pane of this agent in a slot.
type PaneCanvasShowParams struct {
	AgentID string `json:"agent_id,omitempty"`
	PaneID  string `json:"pane_id"`
	Canvas  string `json:"canvas"` // main | canvas2
}

// PaneCanvasShowResult is the pane.canvas_show result.
type PaneCanvasShowResult struct {
	PaneID string `json:"pane_id"`
	Canvas string `json:"canvas"`
}

// PaneSnapshotParams are the pane.snapshot parameters.
type PaneSnapshotParams struct {
	AgentID string `json:"agent_id,omitempty"`
	PaneID  string `json:"pane_id"`
	Full    bool   `json:"full,omitempty"`
}

// PaneActParams are the pane.act parameters; request is one action or a batch (design decision 8).
type PaneActParams struct {
	AgentID string          `json:"agent_id,omitempty"`
	PaneID  string          `json:"pane_id"`
	Request json.RawMessage `json:"request"`
	Intent  string          `json:"intent,omitempty"`
}

// PaneLeaseParams are the pane.lease parameters; the agent may only yield.
type PaneLeaseParams struct {
	AgentID string `json:"agent_id,omitempty"`
	PaneID  string `json:"pane_id"`
	Op      string `json:"op"`
	Reason  string `json:"reason,omitempty"`
}

// PaneListParams are the pane.list parameters.
type PaneListParams struct {
	AgentID string `json:"agent_id,omitempty"`
}

// PaneLeaseView is a pane's control lease (design 10.5).
type PaneLeaseView struct {
	State   string `json:"state"`
	Holder  string `json:"holder"`
	LeaseID string `json:"lease_id,omitempty"`
}

// PaneView describes one open pane.
type PaneView struct {
	PaneID   string        `json:"pane_id"`
	AgentID  string        `json:"agent_id"`
	App      string        `json:"app"`
	URL      string        `json:"url"`
	Lease    PaneLeaseView `json:"lease"`
	NextStep int           `json:"next_step,omitempty"`
	// Labels from the open stamp (pane.list forwards the aux result unchanged; these document it).
	Title    string `json:"title,omitempty"`
	Source   string `json:"source,omitempty"`    // owner_open_app | mission_task
	OpenedBy string `json:"opened_by,omitempty"` // login that opened it
	OpenedAt string `json:"opened_at,omitempty"`
	InCanvas string `json:"in_canvas,omitempty"` // main | second | none
}

// PaneOpenResult is the pane.open result.
type PaneOpenResult struct {
	Pane     PaneView `json:"pane"`
	Snapshot string   `json:"snapshot,omitempty"`
}

// PaneSnapshotResult is the pane.snapshot result.
type PaneSnapshotResult struct {
	Text  string        `json:"text"`
	URL   string        `json:"url"`
	Note  string        `json:"note,omitempty"`
	Lease PaneLeaseView `json:"lease"`
}

// PaneActError is a step error.
type PaneActError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// PaneScreenshot is the screenshot bytes returned by pane.act (kind: "screenshot"), capped at 5 MiB.
type PaneScreenshot struct {
	MediaType string `json:"media_type"`
	Base64    string `json:"base64"`
}

// PaneActResult is the pane.act result (one step, or a batch summary with steps).
type PaneActResult struct {
	OK            bool            `json:"ok"`
	Step          int             `json:"step"`
	Kind          string          `json:"kind"`
	Summary       string          `json:"summary"`
	Result        string          `json:"result,omitempty"`
	ApprovalState string          `json:"approval_state,omitempty"`
	EventID       string          `json:"event_id,omitempty"`
	Error         *PaneActError   `json:"error,omitempty"`
	Steps         json.RawMessage `json:"steps,omitempty"`
	Snapshot      json.RawMessage `json:"snapshot,omitempty"`
	Screenshot    *PaneScreenshot `json:"screenshot,omitempty"`
}

// PaneListResult is the pane.list result.
type PaneListResult struct {
	Panes []PaneView `json:"panes"`
}

var paneCallTimeout = map[string]time.Duration{
	"pane.open":        60 * time.Second,
	"pane.snapshot":    30 * time.Second,
	"pane.act":         180 * time.Second, // an approval may take up to 120 s
	"pane.lease":       10 * time.Second,
	"pane.list":        5 * time.Second,
	"pane.canvas_show": 10 * time.Second,
}

// paneCanvasSlot reports whether c names an Operation canvas slot ("" is allowed for pane.open: no slot).
func paneCanvasSlot(c string) bool { return c == "main" || c == "canvas2" }

// paneSocketPath is s.PaneSocket, else $TRELLIS_PANE_SOCKET, else DefaultPaneSocket.
func (s *Server) paneSocketPath() string {
	if p := strings.TrimSpace(s.PaneSocket); p != "" {
		return p
	}
	if p := strings.TrimSpace(os.Getenv("TRELLIS_PANE_SOCKET")); p != "" {
		return p
	}
	return platformPaneSocket()
}

func (s *Server) dispatchPane(ctx context.Context, principal, method string, raw json.RawMessage) (any, int, *errs.Error) {
	// [pane] enabled registers pane.cdp (trellisd servePane); without it there is no controller to reach.
	if s.registered("pane.cdp") == nil && s.PaneDial == nil && strings.TrimSpace(s.PaneSocket) == "" {
		e := errs.New(errs.E_UNAVAILABLE, method+": panes are not enabled on this node ([pane] enabled = false)")
		e.Retryable = false
		return nil, rpcCodeServerError, e
	}
	agentID, e := paneCaller(principal)
	if e != nil {
		return nil, rpcCodeServerError, e
	}
	var fwd any
	switch method {
	case "pane.open":
		var p PaneOpenParams
		if e := decodePaneParams(method, raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if strings.TrimSpace(p.URL) == "" {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, "pane.open: url is required")
		}
		if p.AgentID, e = paneAgent(method, agentID, p.AgentID); e != nil {
			return nil, rpcCodeServerError, e
		}
		if p.Canvas != "" && !paneCanvasSlot(p.Canvas) {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, `pane.open: canvas must be "main" or "canvas2"`)
		}
		fwd = p
	case "pane.snapshot":
		var p PaneSnapshotParams
		if e := decodePaneParams(method, raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if e := needPaneID(method, p.PaneID); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if p.AgentID, e = paneAgent(method, agentID, p.AgentID); e != nil {
			return nil, rpcCodeServerError, e
		}
		fwd = p
	case "pane.act":
		var p PaneActParams
		if e := decodePaneParams(method, raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if e := needPaneID(method, p.PaneID); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if t := bytes.TrimSpace(p.Request); len(t) == 0 || t[0] != '{' {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, "pane.act: request must be an object")
		}
		if p.AgentID, e = paneAgent(method, agentID, p.AgentID); e != nil {
			return nil, rpcCodeServerError, e
		}
		fwd = p
	case "pane.lease":
		var p PaneLeaseParams
		if e := decodePaneParams(method, raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if e := needPaneID(method, p.PaneID); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if p.Op != "yield" {
			return nil, rpcCodeServerError, errs.New(errs.E_FORBIDDEN, "pane.lease: the agent may only yield a pane")
		}
		if p.AgentID, e = paneAgent(method, agentID, p.AgentID); e != nil {
			return nil, rpcCodeServerError, e
		}
		fwd = p
	case "pane.canvas_show":
		var p PaneCanvasShowParams
		if e := decodePaneParams(method, raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if e := needPaneID(method, p.PaneID); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if !paneCanvasSlot(p.Canvas) {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, `pane.canvas_show: canvas must be "main" or "canvas2"`)
		}
		if p.AgentID, e = paneAgent(method, agentID, p.AgentID); e != nil {
			return nil, rpcCodeServerError, e
		}
		fwd = p
	case "pane.list":
		var p PaneListParams
		if e := decodePaneParams(method, raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if p.AgentID, e = paneAgent(method, agentID, p.AgentID); e != nil {
			return nil, rpcCodeServerError, e
		}
		fwd = p
	default:
		return nil, rpcCodeMethodNotFound, errs.New(errs.E_NOT_FOUND, "unknown method "+method)
	}
	out, e := s.callPaneAux(ctx, method, fwd)
	if e != nil {
		if e.Code == errs.E_BAD_REQUEST {
			return nil, rpcCodeInvalidParams, e
		}
		return nil, rpcCodeServerError, e
	}
	return out, 0, nil
}

// paneCaller returns the caller's agent id ("" for aux, which must name the agent).
func paneCaller(principal string) (string, *errs.Error) {
	if principal == "aux" {
		return "", nil
	}
	if id, ok := strings.CutPrefix(principal, "agent:"); ok && strings.TrimSpace(id) != "" {
		return id, nil
	}
	return "", errs.New(errs.E_FORBIDDEN, "pane tools need an agent principal")
}

// paneAgent resolves the agent id to forward: an agent caller may only name itself.
func paneAgent(method, caller, given string) (string, *errs.Error) {
	given = strings.TrimSpace(given)
	if caller != "" {
		if given != "" && given != caller {
			return "", errs.New(errs.E_FORBIDDEN, method+": agent_id must be the calling agent")
		}
		return caller, nil
	}
	if given == "" {
		return "", errs.New(errs.E_BAD_REQUEST, method+": agent_id is required for aux callers")
	}
	return given, nil
}

func needPaneID(method, id string) *errs.Error {
	if strings.TrimSpace(id) == "" {
		return errs.New(errs.E_BAD_REQUEST, method+": pane_id is required")
	}
	return nil
}

func decodePaneParams(method string, raw json.RawMessage, v any) *errs.Error {
	if len(bytes.TrimSpace(raw)) == 0 || string(bytes.TrimSpace(raw)) == "null" {
		raw = json.RawMessage("{}")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("%s: invalid params: %v", method, err))
	}
	return nil
}

func (s *Server) dialPane(ctx context.Context) (net.Conn, error) {
	if s.PaneDial != nil {
		return s.PaneDial(ctx)
	}
	path := s.paneSocketPath()
	if runtime.GOOS == "windows" && strings.HasPrefix(path, `\\`) {
		return dialPanePipe(ctx, path)
	}
	var d net.Dialer
	return d.DialContext(ctx, "unix", path)
}

// callPaneAux sends one request on a fresh aux connection and returns the raw result.
func (s *Server) callPaneAux(ctx context.Context, method string, params any) (json.RawMessage, *errs.Error) {
	ctx, cancel := context.WithTimeout(ctx, paneCallTimeout[method])
	defer cancel()
	conn, err := s.dialPane(ctx)
	if err != nil {
		return nil, errs.New(errs.E_UNAVAILABLE, method+": aux pane controller unreachable: "+err.Error())
	}
	defer conn.Close()
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Now()) })
	defer stop()

	req, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, method+": "+err.Error())
	}
	if _, err := conn.Write(append(req, '\n')); err != nil {
		return nil, errs.New(errs.E_UNAVAILABLE, method+": aux pane controller write: "+err.Error())
	}
	line, err := bufio.NewReader(io.LimitReader(conn, paneMaxReply)).ReadBytes('\n')
	if err != nil {
		if len(line) >= paneMaxReply {
			return nil, errs.New(errs.E_INTERNAL, method+": aux reply too large")
		}
		if ctx.Err() != nil {
			return nil, errs.New(errs.E_TIMEOUT, method+": aux pane controller did not answer in time")
		}
		return nil, errs.New(errs.E_UNAVAILABLE, method+": aux pane controller read: "+err.Error())
	}
	var resp struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Message string `json:"message"`
			Data    *struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"data"`
		} `json:"error"`
	}
	if err := json.Unmarshal(line, &resp); err != nil {
		return nil, errs.New(errs.E_INTERNAL, method+": bad aux reply: "+err.Error())
	}
	if resp.Error != nil {
		code, msg := errs.E_INTERNAL, resp.Error.Message
		if resp.Error.Data != nil {
			if c := resp.Error.Data.Code; errs.Valid(c) || strings.HasPrefix(c, "E_") {
				code = c // the controller's code, unchanged
			}
			if resp.Error.Data.Message != "" {
				msg = resp.Error.Data.Message
			}
		}
		return nil, errs.New(code, msg)
	}
	if len(resp.Result) == 0 {
		return json.RawMessage("null"), nil
	}
	return resp.Result, nil
}
