// The core.v1 route table (v1.2.0 N4): one row per method of docs/spec/05-design.md section 2.2 with its
// callers, the ops open to more callers, and its handler. handleLine refuses a method without a row and a
// caller outside it; dispatch runs the row's handler, or the one another package registered with Handle.
package api

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"trellis.dev/core/internal/errs"
)

// handler serves one method; principal is the resolved caller, params the raw JSON-RPC params.
type handler func(s *Server, ctx context.Context, principal, method string, params json.RawMessage) (any, int, *errs.Error)

type route struct {
	perms []PrincipalType
	ops   map[string][]PrincipalType // an op of the method open to more callers (spec 008 O8c)
	run   handler                    // nil: the MethodFunc registered with Handle
	// off is the E_UNAVAILABLE text when run is nil and nothing is registered; "" answers E_NOT_FOUND.
	off string
}

var (
	pXGPA = []PrincipalType{PermAux, PermAgent, PermPlugin, PermAdmin}
	pXGA  = []PrincipalType{PermAux, PermAgent, PermAdmin}
	pXGP  = []PrincipalType{PermAux, PermAgent, PermPlugin}
	pXG   = []PrincipalType{PermAux, PermAgent}
	pXA   = []PrincipalType{PermAux, PermAdmin}
	pGX   = []PrincipalType{PermAgent, PermAux}
	pGA   = []PrincipalType{PermAgent, PermAdmin}
	pX    = []PrincipalType{PermAux}
	pG    = []PrincipalType{PermAgent}
	pA    = []PrincipalType{PermAdmin}
)

const brokerOff = "broker is not configured on this core"

var routes = map[string]route{
	"core.hello":         {perms: pXGPA, run: (*Server).handleHello},
	"health.ping":        {perms: pXG, run: (*Server).handleHealthPing},
	"ledger.append":      {perms: pXG, run: (*Server).handleLedgerAppend},
	"ledger.read":        {perms: pXGA, run: (*Server).handleLedgerRead},
	"ledger.query":       {perms: pXGA, run: (*Server).handleLedgerQuery},
	"ledger.subscribe":   {perms: pX},
	"ledger.head":        {perms: pXGA, run: (*Server).handleLedgerHead},
	"ledger.verify":      {perms: pXA, run: (*Server).handleLedgerVerify},
	"ledger.redact":      {perms: pA},
	"audit.export":       {perms: pA, run: (*Server).handleAuditExport},
	"blob.put":           {perms: pXGP, run: routeBlobPut}, // blob.go: JSON-RPC base64 put (pane frames, e2e008 S03)
	"blob.get":           {perms: pXGPA, run: routeBlobGet},
	"policy.decide":      {perms: pXG, run: routePolicyDecide},
	"policy.status":      {perms: pXGA, run: (*Server).handlePolicyStatus},
	"escalate":           {perms: pG, ops: map[string][]PrincipalType{"app.act": pX}, off: brokerOff}, // broker.go (T038)
	"escalation.status":  {perms: []PrincipalType{PermAgent, PermAux, PermAdmin}, off: brokerOff},
	"escalation.consume": {perms: pX, off: brokerOff}, // spec 008 O8c: single use, bound to the action digest (T089)
	"approvals.list":     {perms: pA, off: brokerOff},
	"approvals.show":     {perms: pA, off: brokerOff},
	"approvals.decide":   {perms: pA, off: brokerOff},
	"net.request":        {perms: []PrincipalType{PermAgent, PermPlugin, PermAux}},
	"secret.list":        {perms: pXGA},
	"secret.put":         {perms: pA},
	"secret.rotate":      {perms: pA},
	"secret.revoke":      {perms: pA},
	"proc.launch":        {perms: pX},
	"proc.signal":        {perms: pXA},
	"proc.list":          {perms: pXA},
	"pane.cdp":           {perms: pX},                               // spec 008 O8c: HTTP upgrade, CDP relay of one pane (T086)
	"pane.open":          {perms: pGX, run: (*Server).dispatchPane}, // A10 agent pane tools, proxied to aux (pane_tools.go)
	"pane.snapshot":      {perms: pGX, run: (*Server).dispatchPane},
	"pane.act":           {perms: pGX, run: (*Server).dispatchPane},
	"pane.lease":         {perms: pGX, run: (*Server).dispatchPane},
	"pane.list":          {perms: pGX, run: (*Server).dispatchPane},
	"pane.canvas_show":   {perms: pGX, run: (*Server).dispatchPane},
	"bus.attach":         {perms: pX},
	"bus.connect":        {perms: pG},
	"profile.create":     {perms: pX},
	"profile.delete":     {perms: pX},
	"fleet.send":         {perms: pXA, run: routeFleetSend},
	"fleet.request":      {perms: pXA, run: (*Server).dispatchFleet}, // fleet.go (T067)
	"fleet.subscribe":    {perms: pXA, run: (*Server).dispatchFleet},
	"fleet.status":       {perms: pXGA, run: (*Server).dispatchFleet},
	"fleet.doctor":       {perms: pA, run: (*Server).dispatchFleet},
	"fleet.send_object":  {perms: pXA, run: (*Server).dispatchFleet},
	"realm.status":       {perms: pXA, run: (*Server).dispatchFleet},
	"realm.promote":      {perms: pA, run: (*Server).dispatchFleet},
	"node.list":          {perms: pA, run: (*Server).dispatchFleet}, // spec 007 O7c: node.* run on the overlord only
	"node.approve":       {perms: pA, run: (*Server).dispatchFleet},
	"node.revoke":        {perms: pA, run: (*Server).dispatchFleet},
	"node.scope_set":     {perms: pA, run: (*Server).dispatchFleet},
	"node.restart":       {perms: pXA, run: (*Server).handleNodeRestart}, // restart.go (R34)
	"policy.check":       {perms: pXA, run: (*Server).handlePolicyCheck}, // spec 013 tail.go
	"policy.versions":    {perms: pXA, run: (*Server).handlePolicyVersions},
	"release.apply":      {perms: pX, run: (*Server).handleReleaseApply},
	"backup.run":         {perms: pXA, run: (*Server).handleBackupRun},
	"backup.status":      {perms: pXA, run: (*Server).handleBackupStatus},
	"release.status":     {perms: pXA},
	"release.stage":      {perms: pA},
	"release.activate":   {perms: pA},
	"release.rollback":   {perms: pA},
	"release.quarantine": {perms: pA},
	"term.run":           {perms: pX, run: routeUI}, // spec 015: one owner-approved terminal command (ui.go, term package)
	"fleet.invites":      {perms: pX, run: routeUI}, // spec 015: invites with their node state (ui.go)
	// R30: store/rotate provider key in vault & upsert egress profile (serve_egress.go)
	"provider.setup":            {perms: pX, off: "provider setup is not configured on this node"},
	"gate.run":                  {perms: pX, run: routeGate}, // gate.go (spec 011)
	"gate.report":               {perms: pX, run: routeGate},
	"stop.status":               {perms: pXGA, run: (*Server).handleStopStatus}, // ops.go
	"stop.set":                  {perms: pA, run: (*Server).handleStopSet},
	"stop.clear":                {perms: pA, run: (*Server).handleStopClear},
	"telemetry.flight_recorder": {perms: pXA, run: (*Server).handleFlightRecorder},
	"identity.verify_assertion": {perms: pX},
	"sign.verify":               {perms: pX},
	"live.publish":              {perms: pX}, // live.go
	"live.subscribe":            {perms: pX},
	"live.reply":                {perms: pX},
	"budget.status":             {perms: pGA, run: (*Server).handleBudgetStatus}, // budget.go (T041)
	"budget.set":                {perms: pA, run: (*Server).handleBudgetSet},
}

// MethodPermissions maps each core.v1 method to its allowed principal types (read by internal/api/gen).
var MethodPermissions = func() map[string][]PrincipalType {
	m := make(map[string][]PrincipalType, len(routes))
	for name, r := range routes {
		m[name] = r.perms
	}
	return m
}()

// OpPermissions allow one op of a method beyond its row (spec 008 O8c; read by internal/api/gen).
var OpPermissions = func() map[string]map[string][]PrincipalType {
	m := map[string]map[string][]PrincipalType{}
	for name, r := range routes {
		if r.ops != nil {
			m[name] = r.ops
		}
	}
	return m
}()

// Rows whose handler lives in a file outside the route table's own (blob.go, fleet.go, gate.go, ui.go).
func routeBlobPut(s *Server, _ context.Context, _, _ string, p json.RawMessage) (any, int, *errs.Error) {
	return s.handleBlobPut(p)
}

func routeBlobGet(s *Server, ctx context.Context, principal, _ string, p json.RawMessage) (any, int, *errs.Error) {
	return s.handleBlobGet(ctx, principal, p)
}

func routePolicyDecide(s *Server, _ context.Context, principal, _ string, p json.RawMessage) (any, int, *errs.Error) {
	return s.handlePolicyDecide(principal, p)
}

func routeFleetSend(s *Server, ctx context.Context, principal, method string, p json.RawMessage) (any, int, *errs.Error) {
	if e := s.checkFleetSend(p); e != nil {
		return nil, rpcCodeServerError, e
	}
	return s.dispatchFleet(ctx, principal, method, p)
}

func routeUI(s *Server, ctx context.Context, _, method string, p json.RawMessage) (any, int, *errs.Error) {
	return s.dispatchUI(ctx, method, p)
}

func routeGate(s *Server, ctx context.Context, _, method string, p json.RawMessage) (any, int, *errs.Error) {
	return s.dispatchGate(ctx, method, p) // stays "planned" in gen until T137
}

// dispatch runs method's handler: its row's, else the one registered with Handle.
func (s *Server) dispatch(ctx context.Context, principal, method string, params json.RawMessage) (any, int, *errs.Error) {
	r := routes[method]
	if r.run != nil {
		return r.run(s, ctx, principal, method, params)
	}
	fn := s.registered(method)
	if fn == nil && r.off != "" {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, r.off)
	}
	if fn == nil {
		return nil, rpcCodeMethodNotFound, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("method %q is not implemented in this slice", method))
	}
	res, e := fn(ctx, principal, params)
	if e != nil {
		return nil, rpcCodeApplication(e), e
	}
	return res, 0, nil
}

// paramsMode is how strictly a handler reads its params.
type paramsMode int

const (
	paramsOptional paramsMode = iota // absent or null is fine; unknown fields are ignored
	paramsRequired                   // must be present (null is fine); unknown fields are ignored
	paramsStrict                     // absent or null is fine; an unknown field is refused
)

// decodeParams reads raw into v; every error is E_BAD_REQUEST.
func decodeParams(method string, raw json.RawMessage, v any, mode paramsMode) *errs.Error {
	if len(raw) == 0 && mode == paramsRequired {
		return errs.New(errs.E_BAD_REQUEST, method+": params are required")
	}
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	if mode == paramsStrict {
		dec := json.NewDecoder(strings.NewReader(string(raw)))
		dec.DisallowUnknownFields()
		if err := dec.Decode(v); err != nil {
			return errs.New(errs.E_BAD_REQUEST, "invalid params: "+err.Error())
		}
		return nil
	}
	if err := json.Unmarshal(raw, v); err != nil {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid %s params: %v", method, err))
	}
	return nil
}

// decodeBudgetParams is decodeParams in strict mode under the name fleet.go and gate.go call.
func decodeBudgetParams(raw json.RawMessage, dst any) *errs.Error {
	return decodeParams("", raw, dst, paramsStrict)
}
