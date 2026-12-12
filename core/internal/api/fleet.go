package api

// T067 fleet API (specs/006-m2-the-fleet/spec.md design decisions 5, 6, 8; docs/spec/05-design.md
// section 2.2 rows fleet.*; architecture K12 realm.status, realm.promote): fleet.status,
// fleet.send, fleet.request, fleet.subscribe, realm.status, realm.promote. Server.Fleet is nil
// when [fleet] enabled = false: every method answers E_UNAVAILABLE and no fleet code runs.

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/fleetobj"
	"trellis.dev/core/internal/netpolicy"
	"trellis.dev/core/internal/registry"
)

// Fleet is the fleet runtime behind the API (*fleetd.Runtime).
type Fleet interface {
	Status(ctx context.Context) (fleetd.Status, error)
	RealmStatus() fleetd.RealmStatus
	Promote(ctx context.Context) (fleetd.RealmStatus, error)
	Send(ctx context.Context, principal string, p fleetd.SendParams) (fleetd.SendResult, error)
	Request(ctx context.Context, principal string, p fleetd.SendParams) (fleetd.RequestResult, error)
	Subscribe(kinds []string) (<-chan fleetd.Delivery, func())
	Doctor(ctx context.Context) ([]netpolicy.Finding, error)
	Registry() *registry.Registry
	Approve(ctx context.Context, id, by string) error
	Revoke(ctx context.Context, id, reason, by string) error
	SetScopes(ctx context.Context, id string, scopes []string, by string) error
	SendObject(ctx context.Context, to string, ref blob.Hash) (fleetobj.Manifest, error)
	RotateKey(ctx context.Context) error
}

// NodeListParams filter node.list by state (optional).
type NodeListParams struct {
	State string `json:"state,omitempty"`
}

// NodeListResult is node.list.
type NodeListResult struct {
	Nodes []registry.Node `json:"nodes"`
}

// NodeApproveParams are the parameters of node.approve.
type NodeApproveParams struct {
	NodeID string `json:"node_id"`
}

// NodeRevokeParams are the parameters of node.revoke.
type NodeRevokeParams struct {
	NodeID string `json:"node_id"`
	Reason string `json:"reason,omitempty"`
}

// NodeScopeSetParams are the parameters of node.scope_set.
type NodeScopeSetParams struct {
	NodeID string   `json:"node_id"`
	Scopes []string `json:"scopes"`
}

// FleetSendObjectParams are the parameters of fleet.send_object.
type FleetSendObjectParams struct {
	To  string `json:"to,omitempty"`
	Ref string `json:"ref"`
}

// FleetDoctorResult is fleet.doctor: live tailnet policy findings with their exact fixes.
type FleetDoctorResult struct {
	Findings []netpolicy.Finding `json:"findings"`
}

// FleetSubscribeParams are the parameters of fleet.subscribe (kinds empty = every kind).
type FleetSubscribeParams struct {
	Kinds []string `json:"kinds,omitempty"`
}

// FleetSubscribeResult answers fleet.subscribe; after it the connection carries one JSON
// fleetd.Delivery per line until the client closes it.
type FleetSubscribeResult struct {
	Subscribed bool `json:"subscribed"`
}

func (s *Server) dispatchFleet(ctx context.Context, principal, method string, raw json.RawMessage) (any, int, *errs.Error) {
	if s.Fleet == nil {
		return nil, rpcCodeServerError, errs.New(errs.EUnavailable, "fleet is not enabled on this node ([fleet] enabled = false)")
	}
	var (
		out any
		err error
	)
	switch method {
	case "fleet.status":
		out, err = s.Fleet.Status(ctx)
	case "realm.status":
		out = s.Fleet.RealmStatus()
	case "realm.promote":
		out, err = s.Fleet.Promote(ctx)
	case "fleet.doctor":
		var f []netpolicy.Finding
		f, err = s.Fleet.Doctor(ctx)
		out = FleetDoctorResult{Findings: append([]netpolicy.Finding{}, f...)}
	case "fleet.send", "fleet.request":
		var p fleetd.SendParams
		if e := decodeBudgetParams(raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if method == "fleet.send" {
			out, err = s.Fleet.Send(ctx, principal, p)
		} else if principal == "admin" && p.Kind == "key.rotate" && (len(p.Payload) == 0 || string(p.Payload) == "null" || string(p.Payload) == "{}") {
			if err = s.Fleet.RotateKey(ctx); err == nil {
				out = fleetd.RequestResult{}
			}
		} else {
			out, err = s.Fleet.Request(ctx, principal, p)
		}
	case "node.list":
		var p NodeListParams
		if e := decodeBudgetParams(raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		reg := s.Fleet.Registry()
		if reg == nil {
			return nil, rpcCodeServerError, errs.New(errs.EConflict, "fleetd: node commands run on a running overlord")
		}
		var nodes []registry.Node
		if nodes, err = reg.List(ctx); err == nil {
			filtered := make([]registry.Node, 0, len(nodes))
			for _, n := range nodes {
				if p.State == "" || n.State == p.State {
					filtered = append(filtered, n)
				}
			}
			out = NodeListResult{Nodes: filtered}
		}
	case "node.approve", "node.revoke", "node.scope_set":
		var p struct {
			NodeID string   `json:"node_id"`
			Reason string   `json:"reason"`
			Scopes []string `json:"scopes"`
		}
		if e := decodeBudgetParams(raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if strings.TrimSpace(p.NodeID) == "" || (method == "node.scope_set" && p.Scopes == nil) {
			return nil, rpcCodeInvalidParams, errs.New(errs.EBadRequest, "node_id (and scopes for scope_set) required")
		}
		switch method {
		case "node.approve":
			err = s.Fleet.Approve(ctx, p.NodeID, principal)
		case "node.revoke":
			err = s.Fleet.Revoke(ctx, p.NodeID, p.Reason, principal)
		case "node.scope_set":
			err = s.Fleet.SetScopes(ctx, p.NodeID, p.Scopes, principal)
		}
		if err == nil {
			out = OKResult{OK: true}
		}
	case "fleet.send_object":
		var p FleetSendObjectParams
		if e := decodeBudgetParams(raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		h, herr := parseBlobRef(p.Ref)
		if herr != nil {
			return nil, rpcCodeInvalidParams, errs.New(errs.EBadRequest, "invalid ref: "+herr.Error())
		}
		out, err = s.Fleet.SendObject(ctx, p.To, h)
		if errors.Is(err, os.ErrNotExist) {
			err = errs.New(errs.ENotFound, err.Error())
		}
	case "fleet.subscribe":
		var p FleetSubscribeParams
		if e := decodeBudgetParams(raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		var ch <-chan fleetd.Delivery
		var cancel func()
		if c, ok := s.Fleet.(interface {
			SubscribeCapped(kinds []string) (<-chan fleetd.Delivery, func(), error)
		}); ok {
			var serr error
			if ch, cancel, serr = c.SubscribeCapped(p.Kinds); serr != nil { // at most fleetd.MaxSubscribers streams
				var e *errs.Error
				if !errors.As(serr, &e) {
					e = errs.New(errs.EUnavailable, serr.Error())
				}
				return nil, rpcCodeServerError, e
			}
		} else {
			ch, cancel = s.Fleet.Subscribe(p.Kinds)
		}
		return Takeover{Result: FleetSubscribeResult{Subscribed: true}, Run: func(ctx context.Context, conn io.ReadWriteCloser) {
			defer cancel()
			ctx, stop := context.WithCancel(ctx)
			defer stop()
			go func() { _, _ = io.Copy(io.Discard, bufio.NewReader(conn)); stop() }()
			enc := json.NewEncoder(conn)
			for {
				select {
				case <-ctx.Done():
					return
				case d, ok := <-ch:
					if !ok || encodeWithDeadline(enc, conn, d) != nil {
						return
					}
				}
			}
		}}, 0, nil
	}
	if err != nil {
		var e *errs.Error
		if errors.As(err, &e) {
			if e.Code == errs.EBadRequest {
				return nil, rpcCodeInvalidParams, e
			}
			return nil, rpcCodeServerError, e
		}
		code := errs.EInternal
		if strings.Contains(err.Error(), "link down") {
			code = errs.EUnavailable
		}
		return nil, rpcCodeServerError, errs.New(code, err.Error())
	}
	return out, 0, nil
}
