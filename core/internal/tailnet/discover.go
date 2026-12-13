package tailnet

import (
	"context"
	"errors"

	"trellis.dev/core/internal/errs"
)

// Rejection reasons matching schema/v1/events.json peer_rejected.reason.
const (
	ReasonImpostor     = "impostor"
	ReasonForeignRealm = "foreign_realm"
)

// Sentinel errors a Verify callback may return to select the rejection reason.
var (
	ErrForeignRealm = errs.New(errs.E_STALE_EPOCH, "tailnet: candidate belongs to a foreign realm")
	ErrImpostor     = errs.New(errs.E_BAD_SIGNATURE, "tailnet: candidate failed overlord verification")
)

// OverlordPin identifies the expected overlord for discovery and reconnection.
// Defined locally so tailnet has no dependency on core/internal/realm.
type OverlordPin struct {
	RealmID         string                                     `json:"realm_id"`
	OverlordNodeKey string                                     `json:"overlord_node_key"`
	LastAddr        string                                     `json:"last_addr,omitempty"`
	Host            string                                     `json:"host,omitempty"`
	Verify          func(ctx context.Context, peer Peer) error `json:"-"`
}

// Rejected describes an online tag:trellis-overlord candidate that failed
// verification so the caller can record a peer_rejected ledger event.
type Rejected struct {
	Peer   Peer
	Reason string
	Detail string
}

// FindOverlord inspects online peers tagged tag:trellis-overlord and returns
// the accepted overlord along with every rejected candidate.
func FindOverlord(ctx context.Context, node Node, pin OverlordPin) (Peer, []Rejected, error) {
	if node == nil {
		return Peer{}, nil, errs.New(errs.E_BAD_REQUEST, "tailnet: node is required")
	}
	if pin.OverlordNodeKey == "" && pin.Verify == nil {
		return Peer{}, nil, errs.New(errs.E_BAD_REQUEST, "tailnet: overlord pin requires OverlordNodeKey or Verify")
	}
	peers, err := node.Peers(ctx)
	if err != nil {
		return Peer{}, nil, err
	}
	return findOverlordInPeers(ctx, peers, pin)
}

func findOverlordInPeers(ctx context.Context, peers []Peer, pin OverlordPin) (Peer, []Rejected, error) {
	var (
		chosen    Peer
		hasChosen bool
		rejected  []Rejected
	)

	for _, p := range peers {
		if !p.Online || !p.HasTag(TagOverlord) {
			continue
		}
		ok, rej := checkOverlordCandidate(ctx, p, pin)
		if !ok {
			rejected = append(rejected, rej)
			continue
		}
		if !hasChosen || (pin.OverlordNodeKey != "" && p.NodeKey == pin.OverlordNodeKey && chosen.NodeKey != pin.OverlordNodeKey) {
			chosen = p.Clone()
			hasChosen = true
		}
	}

	if !hasChosen {
		return Peer{}, rejected, errs.New(errs.E_NOT_FOUND, "tailnet: no valid overlord found")
	}
	return chosen, rejected, nil
}

func checkOverlordCandidate(ctx context.Context, p Peer, pin OverlordPin) (bool, Rejected) {
	if pin.Verify != nil {
		err := pin.Verify(ctx, p)
		if err == nil {
			return true, Rejected{}
		}
		reason := classifyVerifyErr(err, p, pin)
		return false, Rejected{
			Peer:   p.Clone(),
			Reason: reason,
			Detail: err.Error(),
		}
	}

	if p.NodeKey == pin.OverlordNodeKey {
		return true, Rejected{}
	}
	return false, Rejected{
		Peer:   p.Clone(),
		Reason: ReasonImpostor,
		Detail: "node key does not match pinned overlord",
	}
}

func classifyVerifyErr(err error, p Peer, pin OverlordPin) string {
	if errors.Is(err, ErrForeignRealm) {
		return ReasonForeignRealm
	}
	var e *errs.Error
	if errors.As(err, &e) && e.Code == errs.E_STALE_EPOCH {
		return ReasonForeignRealm
	}
	if errors.Is(err, ErrImpostor) {
		return ReasonImpostor
	}
	if pin.OverlordNodeKey != "" && p.NodeKey != pin.OverlordNodeKey {
		return ReasonImpostor
	}
	return ReasonForeignRealm
}
