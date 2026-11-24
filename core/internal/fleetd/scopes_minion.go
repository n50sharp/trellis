package fleetd

// Minion scopes, sys.revoke and the local stop (card T082): specs/007-m2-join-and-trust/spec.md design
// decisions 6 and 9, scenarios 4 and 7. Scopes come from the join reply and scope.set, kept in
// <state>/fleetd/scopes.json; a command kind outside them is refused (peer_rejected out_of_scope).

import (
	"context"
	"encoding/json"
	"os"
	"slices"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleet"
)

// ReasonOutOfScope is declared once in objects.go ("out_of_scope") and shared by the command scope gate here.

// DefaultScopes are a new node's scopes (registry default).
var DefaultScopes = []string{"view", "pause_kill"}

func (r *Runtime) loadScopes() {
	s := DefaultScopes
	if b, err := os.ReadFile(r.fpath(scopesFile)); err == nil {
		var x []string
		if json.Unmarshal(b, &x) == nil {
			s = x
		}
	}
	r.mnx.scopes.Store(&s)
}

func (r *Runtime) saveScopes(s []string) {
	b, _ := json.Marshal(s)
	if err := os.WriteFile(r.fpath(scopesFile), b, 0o600); err != nil {
		r.cfg.Logf("fleetd: save scopes: %v", err)
	}
	r.mnx.scopes.Store(&s)
}

// minionGate fences every overlord message, then refuses a kind whose scope this node lacks.
func (r *Runtime) minionGate(env envelope.Envelope) bool {
	if !r.fenceOverlord(env) {
		return false
	}
	spec, _ := fleet.DefaultKinds().Lookup(env.Kind)
	if s := r.mnx.scopes.Load(); spec.Scope == "" || spec.Scope == "none" || s != nil && slices.Contains(*s, spec.Scope) {
		return true
	}
	r.rejected(&fleet.Rejection{Reason: ReasonOutOfScope, Sender: env.Sender, Kind: env.Kind, MsgID: env.MsgID,
		Realm: env.Realm, Epoch: env.Epoch})
	return false
}

func (r *Runtime) minionHandlers() {
	r.mnx.revoked = make(chan struct{})
	r.OnKind("scope.set", func(env envelope.Envelope, _ fleet.Msg) error {
		var p struct {
			Scopes []string `json:"scopes"`
		}
		if err := json.Unmarshal(env.Payload, &p); err != nil {
			return err
		}
		r.saveScopes(p.Scopes)
		return nil
	})
	r.OnKind("sys.revoke", func(env envelope.Envelope, _ fleet.Msg) error {
		var p struct {
			NodeID string `json:"node_id"`
			Reason string `json:"reason"`
		}
		if json.Unmarshal(env.Payload, &p) != nil || p.NodeID == "" || p.NodeID != r.selfIDStr() {
			return nil
		}
		if err := os.WriteFile(r.fpath(revokedFile), []byte(p.Reason+"\n"), 0o600); err != nil {
			r.cfg.Logf("fleetd: write revoked: %v", err)
		}
		r.setMState(StateRevoked, p.Reason)
		r.mnx.once.Do(func() { close(r.mnx.revoked) })
		return nil
	})
	for kind, kill := range map[string]bool{"node.pause": false, "node.kill": true} {
		r.OnKind(kind, func(env envelope.Envelope, _ fleet.Msg) error {
			if r.cfg.Stop == nil {
				r.cfg.Logf("fleetd: %s: no local stop store", kind)
				return nil
			}
			return r.cfg.Stop.Set(context.Background(), "overlord", kill)
		})
	}
	r.OnKind("node.resume", func(env envelope.Envelope, _ fleet.Msg) error {
		if r.cfg.Stop == nil {
			r.cfg.Logf("fleetd: node.resume: no local stop store")
			return nil
		}
		return r.cfg.Stop.Clear(context.Background(), "overlord")
	})
}
