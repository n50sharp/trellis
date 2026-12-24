// Overlord /canvas/ routes on :4443 (design 10.5 to 10.7). Only an untagged device of the tailnet owner passes WhoIs; GET is proxied to overlord aux on its
// canvas socket with the login the core sets; lease, input and approvals are handled by the core itself.
package fleetd

import (
	"context"
	"encoding/json"
	"errors"
	"mime"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/live"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

// HeaderLogin carries the WhoIs login to overlord aux; the core always overwrites any client copy.
const HeaderLogin = "Trellis-Login"

const canvasLeaseTimeout = 5 * time.Second // design 10.5: no reply in 5 s is "not taken"

// LoginWhoIs is the tailnet.Node extension that names the login of a peer (tsnet UserProfile.LoginName).
// A node without it admits nobody to /canvas/.
type LoginWhoIs interface {
	WhoIsLogin(ctx context.Context, remoteAddr string) (tailnet.Peer, string, error)
}

// CanvasLive is the part of live.Service the canvas uses (realm-signed live.lease and live.input).
type CanvasLive interface {
	Request(ctx context.Context, nodeID, kind string, body []byte, timeout time.Duration) (live.Message, error)
	Publish(ctx context.Context, targetNode string, h live.Header, body []byte) (bool, error)
}

// CanvasApprovals is the part of broker.Service the canvas uses.
type CanvasApprovals interface {
	Show(ctx context.Context, id string) (broker.View, error)
	Decide(ctx context.Context, approver, id string, approve bool, reason string) (broker.Ticket, error)
}

// Canvas configures the overlord /canvas/ front door.
type Canvas struct {
	OwnerLogin string // [fleet] owner_login: the only login served
	AuxSocket  string // overlord aux canvas socket (AF_UNIX path)
	Live       CanvasLive
	Approvals  CanvasApprovals
	Nodes      func(ctx context.Context) []string // active node ids to ask when an approval is not on this core; nil = the registry
	ConfigPath string                             // core config file the setup page writes [fleet] owner_login to
	GetDir     string                             // resolved get dir (install lines); "" = Config.GetDir, else <parent of state dir>/get
}

type canvasCounts struct{ denied, inputRefused atomic.Uint64 }

type canvasState struct {
	Canvas
	*canvasCounts                // shared across SetCanvas calls, so refusals before configuration are counted too
	owners        *ownerDevices  // local group: the signed-in devices, shared like the counts
	mux           *http.ServeMux // nil until SetCanvas
	mu            sync.Mutex
	leases        map[string]string // login|node|pane -> lease id last granted to that login
	seqs          map[string]int64  // login|pane -> last live.input seq
}

var canvases sync.Map // *Runtime -> *canvasState

func (r *Runtime) canvas() *canvasState {
	v, _ := canvases.LoadOrStore(r, &canvasState{canvasCounts: new(canvasCounts), owners: &ownerDevices{r: r}})
	return v.(*canvasState)
}

// SetCanvas configures /canvas/; until it is called every /canvas/ request is 403.
func (r *Runtime) SetCanvas(c Canvas) {
	if c.GetDir == "" {
		c.GetDir = r.cfg.GetDir
	}
	if c.GetDir == "" && r.cfg.StateDir != "" { // the default release layout (cmd/trellisd fleet.go get_dir)
		cand := filepath.Join(filepath.Dir(filepath.Clean(r.cfg.StateDir)), "get")
		if info, err := os.Stat(cand); err == nil && info.IsDir() {
			c.GetDir = cand
		}
	}
	if c.Nodes == nil {
		c.Nodes = r.activeNodeIDs
	}
	st := &canvasState{Canvas: c, canvasCounts: r.canvas().canvasCounts, owners: r.canvas().owners, mux: http.NewServeMux(),
		leases: map[string]string{}, seqs: map[string]int64{}}
	rp := &httputil.ReverseProxy{FlushInterval: -1, // frames stream through unbuffered
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme, pr.Out.URL.Host, pr.Out.Host = "http", "canvas", "canvas"
			dropOwnerCookie(pr.Out.Header)
		},
		Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialAux(ctx, c.AuxSocket) // AF_UNIX, or the named pipe on Windows (auxdial_windows.go)
		}}}
	st.mux.Handle("GET /canvas/", rp)
	st.mux.HandleFunc("POST /canvas/{node}/{pane}/lease", st.lease)
	st.mux.HandleFunc("POST /canvas/{node}/{pane}/input", st.input)
	st.mux.HandleFunc("POST /canvas/approvals/{id}", st.approve)
	canvases.Store(r, st)
}

// CanvasCounters reports refused requests: denied (WhoIs, origin, unconfigured) and input_refused (no current lease).
func (r *Runtime) CanvasCounters() map[string]uint64 {
	st := r.canvas()
	return map[string]uint64{"denied": st.denied.Load(), "input_refused": st.inputRefused.Load()}
}

func (r *Runtime) canvasRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/canvas/", func(w http.ResponseWriter, q *http.Request) {
		if login, ok := r.missionOwner(w, q); ok { // mission.go; a yes means SetCanvas was called
			q.Header.Set(HeaderLogin, login) // replaces every client copy
			r.canvas().mux.ServeHTTP(w, q)
		}
	})
}

// canvasSameOrigin refuses what another web page in the owner's browser could send: the Host must name this
// overlord (no DNS rebinding), and a state change needs Content-Type application/json (a cross-origin fetch then
// needs a preflight the core never grants), no cross-site or same-site Sec-Fetch-Site, and no foreign Origin.
// A local group checks the Origin of a GET too, since a WebSocket of another program on this machine would bring the
// cookie along, and lets no add-on in (docs/v1.5.0/ax20-tailscale-optional.md D8).
func (r *Runtime) canvasSameOrigin(q *http.Request) bool {
	if !r.canvasOwnHost(q.Host) {
		return false
	}
	o := q.Header.Get("Origin")
	read := q.Method == http.MethodGet || q.Method == http.MethodHead
	if read && (!r.cfg.Local || o == "") {
		return true
	}
	// A bodiless DELETE (the Stop sheet's Resume: DELETE /ops/stop, Accept only) carries no content type; a
	// cross-site DELETE is always CORS-preflighted, so the JSON content-type rule is only needed with a body.
	bodiless := read || q.Method == http.MethodDelete && q.ContentLength == 0
	if mt, _, err := mime.ParseMediaType(q.Header.Get("Content-Type")); !bodiless && (err != nil || mt != "application/json") {
		return false
	}
	browserExt := !r.cfg.Local && isBrowserExtAllowedPath(q.URL.Path) && isChromeExtensionOrigin(o)
	if s := q.Header.Get("Sec-Fetch-Site"); s != "" && s != "same-origin" && s != "none" && !(browserExt && s == "cross-site") {
		return false
	}
	if o == "" {
		return true // not a browser: non-browser clients on the owner's device pass WhoIs alone
	}
	if browserExt {
		return true
	}
	u, err := url.Parse(o)
	return err == nil && u.Host == q.Host && r.canvasOwnHost(u.Host)
}

func isBrowserExtAllowedPath(path string) bool {
	return strings.HasPrefix(path, "/mission/api/browser/") ||
		path == "/mission/api/assist" ||
		strings.HasPrefix(path, "/mission/api/assist/")
}

func isChromeExtensionOrigin(origin string) bool {
	if origin == "" {
		return false
	}
	u, err := url.Parse(origin)
	return err == nil && u.Scheme == "chrome-extension" && u.Host != ""
}

// canvasOwnHost: host[:port] is this node's tailnet IP, its short name or its MagicDNS name (<host>.<tailnet>.ts.net).
// Local group: a private address of this machine, its name or <name>.local. Never localhost or a loopback address: a
// browser sends a cookie it keeps there to every program on this machine.
func (r *Runtime) canvasOwnHost(hostport string) bool {
	h := hostport
	if sh, _, err := net.SplitHostPort(hostport); err == nil {
		h = sh
	}
	self := r.node.Self()
	if a, err := netip.ParseAddr(strings.Trim(h, "[]")); err == nil {
		return slices.Contains(self.Addrs, a.Unmap()) && (!r.cfg.Local || a.Unmap().IsPrivate())
	}
	h = strings.ToLower(strings.TrimSuffix(h, "."))
	me := strings.ToLower(self.Host)
	if r.cfg.Local {
		return me != "" && me != "localhost" && (h == me || h == me+".local")
	}
	return me != "" && (h == me || (strings.HasPrefix(h, me+".") && strings.HasSuffix(h, ".ts.net")))
}

var leaseOps = map[string]bool{"take_over": true, "hand_back": true, "pause": true, "resume_agent": true, "resume_human": true}

// lease is POST /canvas/<node>/<pane>/lease {op, note?}: a realm-signed live.lease request, reply of 10.5.
func (st *canvasState) lease(w http.ResponseWriter, q *http.Request) {
	var in struct {
		Op   string `json:"op"`
		Note string `json:"note"`
	}
	if !decodeCanvas(w, q, 4<<10, &in) {
		return
	}
	if !leaseOps[in.Op] || len([]rune(in.Note)) > 2000 || (in.Note != "" && in.Op != "hand_back") {
		canvasErr(w, errs.New(errs.E_BAD_REQUEST, "canvas: bad lease op or note"))
		return
	}
	login, node, pane := q.Header.Get(HeaderLogin), q.PathValue("node"), q.PathValue("pane")
	key := login + "|" + node + "|" + pane
	req := map[string]any{"pane_id": pane, "op": in.Op, "login": login, "role": "owner"}
	if in.Note != "" {
		req["note"] = in.Note
	}
	st.mu.Lock()
	if id := st.leases[key]; id != "" && (in.Op == "hand_back" || in.Op == "pause") {
		req["lease_id"] = id
	}
	st.mu.Unlock()
	body, _ := json.Marshal(req)
	if st.Live == nil {
		canvasErr(w, errs.New(errs.E_UNAVAILABLE, "canvas: live service not running on this core"))
		return
	}
	msg, err := st.Live.Request(q.Context(), node, "live.lease", body, canvasLeaseTimeout)
	if e := (*errs.Error)(nil); errors.As(err, &e) && e.Code == errs.E_TIMEOUT {
		writeJSON(w, http.StatusGatewayTimeout, map[string]any{"ok": false, "error": errs.E_TIMEOUT, "message": "not taken"})
		return
	} else if err != nil {
		canvasErr(w, err)
		return
	}
	var rep struct {
		OK      bool   `json:"ok"`
		State   string `json:"state"`
		Holder  string `json:"holder"`
		LeaseID string `json:"lease_id"`
	}
	if json.Unmarshal(msg.Body, &rep) != nil {
		canvasErr(w, errs.New(errs.E_UNAVAILABLE, "canvas: bad lease reply"))
		return
	}
	if rep.OK {
		st.mu.Lock()
		if rep.State == "human" && rep.LeaseID != "" && (rep.Holder == "human:"+login || rep.Holder == login) {
			st.leases[key] = rep.LeaseID
		} else {
			delete(st.leases, key)
		}
		st.mu.Unlock()
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(msg.Body)
}

// input is POST /canvas/<node>/<pane>/input?lease_id=: a 10.6 batch without login and seq; the core adds them and
// publishes realm-signed live.input, only under the lease this core last granted to this login.
func (st *canvasState) input(w http.ResponseWriter, q *http.Request) {
	login, node, pane, lid := q.Header.Get(HeaderLogin), q.PathValue("node"), q.PathValue("pane"), q.URL.Query().Get("lease_id")
	st.mu.Lock()
	held := lid != "" && st.leases[login+"|"+node+"|"+pane] == lid
	st.mu.Unlock()
	if !held {
		st.inputRefused.Add(1)
		canvasErr(w, errs.New(errs.E_CONFLICT, "canvas: lease_id is not this login's current lease"))
		return
	}
	var in struct {
		SentAt string            `json:"sent_at"`
		Events []json.RawMessage `json:"events"`
	}
	if !decodeCanvas(w, q, 8<<10, &in) {
		return
	}
	if len(in.Events) == 0 || len(in.Events) > 64 {
		canvasErr(w, errs.New(errs.E_BAD_REQUEST, "canvas: 1 to 64 events per batch"))
		return
	}
	st.mu.Lock()
	sk := login + "|" + pane
	seq := max(st.seqs[sk]+1, time.Now().UnixMicro()) // survives a core restart
	st.seqs[sk] = seq
	st.mu.Unlock()
	body, _ := json.Marshal(map[string]any{"pane_id": pane, "lease_id": lid, "login": login, "seq": seq,
		"sent_at": in.SentAt, "events": in.Events})
	if st.Live == nil {
		canvasErr(w, errs.New(errs.E_UNAVAILABLE, "canvas: live service not running on this core"))
		return
	}
	dropped, err := st.Live.Publish(q.Context(), node, live.Header{Kind: "live.input", PaneID: pane,
		BodyType: "application/json"}, body)
	if err != nil {
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "seq": seq, "dropped": dropped})
}

// approve is POST /canvas/approvals/<id> {decision, reason?}: decide as human:<login>, app.act requests only.
func (st *canvasState) approve(w http.ResponseWriter, q *http.Request) {
	var in struct {
		Decision string `json:"decision"`
		Reason   string `json:"reason"`
		Node     string `json:"node"`
	}
	if !decodeCanvas(w, q, 4<<10, &in) {
		return
	}
	if in.Decision != "approve" && in.Decision != "deny" {
		canvasErr(w, errs.New(errs.E_BAD_REQUEST, "canvas: decision is approve or deny"))
		return
	}
	id := q.PathValue("id")
	login := q.Header.Get(HeaderLogin)
	v, err := st.Approvals.Show(q.Context(), id)
	if err == nil && v.Op != broker.OpAppAct {
		err = errs.New(errs.E_FORBIDDEN, "canvas: only app.act approvals")
	}
	if e := (*errs.Error)(nil); errors.As(err, &e) && e.Code == errs.E_NOT_FOUND {
		if code, body, ok := st.decideRemote(q.Context(), in.Node, login, id, in.Decision, in.Reason); ok {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(code)
			_, _ = w.Write(body)
			return
		}
	}
	if err != nil {
		canvasErr(w, err)
		return
	}
	t, err := st.Approvals.Decide(q.Context(), "human:"+login, id, in.Decision == "approve", in.Reason)
	if err != nil {
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, t)
}

// decideRemote forwards the decision to the node that owns the request (live.lease op decide_approval, answered by
// that node's live service from its own broker): the named node, else every active node in turn. ok is false when no
// node knows the id, so the caller keeps its own 404. A node's error comes back with the canvas status for its code.
func (st *canvasState) decideRemote(ctx context.Context, node, login, id, decision, reason string) (int, []byte, bool) {
	if st.Live == nil {
		return 0, nil, false
	}
	nodes := []string{node}
	if node == "" {
		nodes = nil
		if st.Nodes != nil {
			nodes = st.Nodes(ctx)
		}
	}
	body, _ := json.Marshal(map[string]any{"pane_id": "approval", "op": "decide_approval", "login": login, "role": "owner",
		"approval_id": id, "decision": decision, "reason": reason})
	for _, n := range nodes {
		msg, err := st.Live.Request(ctx, n, "live.lease", body, canvasLeaseTimeout)
		if err != nil {
			continue
		}
		var rep struct {
			OK    *bool  `json:"ok"`
			Error string `json:"error"`
		}
		if json.Unmarshal(msg.Body, &rep) != nil || (rep.OK != nil && !*rep.OK && rep.Error == errs.E_NOT_FOUND) {
			continue
		}
		code := http.StatusOK
		if rep.OK != nil && !*rep.OK {
			if code = canvasStatus[rep.Error]; code == 0 {
				code = http.StatusServiceUnavailable
			}
		}
		return code, msg.Body, true
	}
	return 0, nil, false
}

func decodeCanvas(w http.ResponseWriter, q *http.Request, limit int64, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, q.Body, limit)).Decode(v); err != nil {
		canvasErr(w, errs.New(errs.E_BAD_REQUEST, "canvas: bad JSON body"))
		return false
	}
	return true
}

var canvasStatus = map[string]int{errs.E_BAD_REQUEST: 400, errs.E_FORBIDDEN: 403, errs.E_NOT_FOUND: 404,
	errs.E_CONFLICT: 409, errs.E_EXPIRED: 410, errs.E_TIMEOUT: 504}

func canvasErr(w http.ResponseWriter, err error) {
	e := (*errs.Error)(nil)
	if !errors.As(err, &e) {
		e = errs.New(errs.E_UNAVAILABLE, err.Error())
	}
	code := canvasStatus[e.Code]
	if code == 0 {
		code = http.StatusServiceUnavailable
	}
	writeJSON(w, code, map[string]any{"ok": false, "error": e.Code, "message": e.Message})
}

func (r *Runtime) activeNodeIDs(ctx context.Context) []string {
	if r.reg == nil {
		return nil
	}
	ns, _ := r.reg.List(ctx)
	var ids []string
	for _, n := range ns {
		if n.State == registry.StateActive {
			ids = append(ids, n.NodeID)
		}
	}
	return ids
}
