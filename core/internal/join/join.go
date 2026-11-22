// Package join decides fleet join requests (specs/007-m2-join-and-trust design decisions 1, 2, 3 and 9;
// wire format schema/v1/fleet/join.json; Cedar action node.join in policy/default.cedar). It is a library:
// the HTTP handler on the overlord tsnet :4443 and the credential live in fleetd.
package join

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

// Outcomes (join.response outcome).
const (
	Approve    = "approve"
	Quarantine = "quarantine"
	Deny       = "deny"
)

// Deny reasons of the checks that run before Cedar, in check order.
const (
	ReasonBadRequest      = "bad_request"
	ReasonBadSignature    = "bad_signature"
	ReasonStaleTS         = "stale_ts"
	ReasonReplayedNonce   = "replayed_nonce"
	ReasonBadTag          = "bad_tag"
	ReasonTailnetKeyBound = "tailnet_key_bound"
	ReasonRevokedKey      = "revoked_key"
	ReasonNoRule          = "no_rule" // Cedar ask: no rule matched
	ReasonInternal        = "internal_error"
)

// Tags accepted on a joining peer (design decision 1).
const (
	TagPending = "tag:trellis-pending"
	TagMinion  = "tag:trellis-minion"
)

// SignatureHeader carries the base64 Ed25519 signature of the request body.
const SignatureHeader = "Trellis-Signature"

// Clock skew and nonce window (design decision 2).
const (
	MaxSkew     = 60 * time.Second
	NonceWindow = 10 * time.Minute
)

// Versions is join.request versions.
type Versions struct {
	Core string `json:"core"`
	Aux  string `json:"aux,omitempty"`
}

// Request is join.request, the POST /v1/join body.
type Request struct {
	V        int      `json:"v"`
	NodePub  string   `json:"node_pub"`
	Hostname string   `json:"hostname"` // display only, never identity
	OS       string   `json:"os"`
	Arch     string   `json:"arch"`
	Versions Versions `json:"versions"`
	Nonce    string   `json:"nonce"`
	TS       string   `json:"ts"`
	Invite   string   `json:"invite,omitempty"`
}

// Credential is the realm-signed channel credential (design decision 7), issued by fleetd on approve.
type Credential struct {
	V          int      `json:"v"`
	NodeID     string   `json:"node_id"`
	TailnetKey string   `json:"tailnet_key"`
	NodePub    string   `json:"node_pub"`
	Scopes     []string `json:"scopes"`
	Realm      string   `json:"realm"`
	Epoch      int64    `json:"epoch"`
	IssuedAt   string   `json:"issued_at"`
	Expires    string   `json:"expires"`
	Sig        string   `json:"sig"`
}

// Response is join.response. Evaluate leaves Credential nil; the caller adds it on approve.
type Response struct {
	Outcome    string      `json:"outcome"`
	Reason     string      `json:"reason"`
	NodeID     string      `json:"node_id,omitempty"`
	Scopes     []string    `json:"scopes,omitempty"`
	Credential *Credential `json:"credential,omitempty"`
}

// Sign returns the base64 Ed25519 signature of key over the JCS form of req.
func Sign(req Request, key ed25519.PrivateKey) (string, error) {
	b, err := envelope.Canonical(req)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(ed25519.Sign(key, b)), nil
}

// Verify checks sig against req.NodePub over the JCS form of req.
func Verify(req Request, sig string) error {
	pub, err := hex.DecodeString(req.NodePub)
	s, err2 := base64.StdEncoding.DecodeString(sig)
	if err != nil || err2 != nil || len(pub) != ed25519.PublicKeySize {
		return errs.New(errs.EBadSignature, "join: malformed node key or signature")
	}
	b, err := envelope.Canonical(req)
	if err != nil || !ed25519.Verify(pub, b, s) {
		return errs.New(errs.EBadSignature, "join: signature does not verify")
	}
	return nil
}

// Policy is the Cedar decision engine (*policy.Engine).
type Policy interface {
	Decide(policy.Request) policy.Decision
}

// Deps are what Evaluate reads and writes.
type Deps struct {
	Registry *registry.Registry
	Policy   Policy
	Now      func() time.Time
}

// Evaluate decides a join from the WhoIs peer of the connection, the signature header and the body.
// The returned Membership is the join event payload; a zero Outcome means record nothing (idempotent re-join).
func Evaluate(ctx context.Context, d Deps, peer tailnet.Peer, sig string, req Request) (Response, audit.Membership) {
	now := time.Now
	if d.Now != nil {
		now = d.Now
	}
	deny := func(nodeID, reason string) (Response, audit.Membership) {
		return Response{Outcome: Deny, Reason: reason}, audit.Membership{NodeID: nodeID, Outcome: Deny, Reason: reason, By: "join"}
	}
	if req.V != 1 || strings.TrimSpace(peer.NodeKey) == "" || strings.TrimSpace(peer.Host) == "" {
		return deny("", ReasonBadRequest)
	}
	if Verify(req, sig) != nil {
		return deny("", ReasonBadSignature)
	}
	pub := strings.ToLower(req.NodePub)
	ts, err := time.Parse(time.RFC3339Nano, req.TS)
	if skew := now().Sub(ts); err != nil || skew > MaxSkew || skew < -MaxSkew {
		return deny("", ReasonStaleTS)
	}
	if req.Nonce == "" {
		return deny("", ReasonBadRequest)
	}
	if seen, err := d.Registry.SeenNonce(ctx, req.Nonce, NonceWindow); err != nil {
		return deny("", ReasonInternal)
	} else if seen {
		return deny("", ReasonReplayedNonce)
	}
	tag := ""
	if peer.HasTag(TagPending) {
		tag = TagPending
	} else if peer.HasTag(TagMinion) {
		tag = TagMinion
	} else {
		return deny("", ReasonBadTag)
	}
	row, err := d.Registry.Get(ctx, peer.NodeKey)
	var e *errs.Error
	found := err == nil
	if err != nil && !(errors.As(err, &e) && e.Code == errs.ENotFound) {
		return deny("", ReasonInternal)
	}
	if found {
		keys, err := d.Registry.ActiveKeys(ctx, row.NodeID)
		if err != nil {
			return deny(row.NodeID, ReasonInternal)
		}
		if !contains(keys, pub) {
			return deny(row.NodeID, ReasonTailnetKeyBound)
		}
	}
	if revoked, err := d.Registry.KeyRevoked(ctx, pub); err != nil {
		return deny(row.NodeID, ReasonInternal)
	} else if revoked {
		return deny(row.NodeID, ReasonRevokedKey)
	}
	if found { // idempotent re-join: the existing row, no event, no invite
		out := Response{Outcome: Approve, Reason: row.StateReason, NodeID: row.NodeID, Scopes: row.Scopes}
		if row.State != registry.StateActive {
			out.Outcome, out.Scopes = Quarantine, nil
		}
		return out, audit.Membership{}
	}
	dups, err := d.Registry.ByHost(ctx, peer.Host)
	if err != nil {
		return deny("", ReasonInternal)
	}
	dupOf, dupHost := "", "false"
	if len(dups) > 0 {
		dupOf, dupHost = dups[len(dups)-1].NodeID, "true"
	}
	nodeID, invite := registry.NewNodeID(), "none"
	if req.Invite != "" {
		if invite, err = d.Registry.ConsumeInvite(ctx, req.Invite, nodeID); err != nil {
			return deny("", ReasonInternal)
		}
	}
	dec := d.Policy.Decide(policy.Request{
		Principal: "node:" + peer.Host, Action: "node.join",
		Resource: policy.Resource{Attrs: map[string]string{"tag": tag, "invite": invite, "duplicate_host": dupHost}},
		Context:  policy.Context{Risk: 2},
	})
	reason, outcome, state := strings.Join(dec.PolicyIDs, ","), Quarantine, registry.StateQuarantined
	switch dec.Effect {
	case policy.Permit:
		outcome, state = Approve, registry.StateActive
	case policy.Forbid:
		return deny("", reason)
	}
	if reason == "" {
		reason = ReasonNoRule
	}
	n, err := d.Registry.AddJoined(ctx, registry.JoinRow{NodeID: nodeID, TailnetNodeKey: peer.NodeKey, NodePub: pub,
		Host: peer.Host, OS: req.OS, State: state, StateReason: reason, DuplicateOf: dupOf})
	if err != nil {
		if errors.As(err, &e) && e.Code == errs.EConflict {
			return deny("", ReasonTailnetKeyBound)
		}
		return deny("", ReasonInternal)
	}
	out := Response{Outcome: outcome, Reason: reason, NodeID: n.NodeID}
	if outcome == Approve {
		out.Scopes = n.Scopes
	}
	return out, audit.Membership{NodeID: n.NodeID, Outcome: outcome, Reason: reason, By: "policy"}
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}
