package realm

// Second-overlord state machine (spec 006 scenario 6 and design decision 8, stories E11-S03 and E11-S04,
// architecture K12 and failure row "Two overlords, same realm"). The caller probes other overlord-tagged
// peers on start and every 30 s and feeds each answer (and every sys.realm announcement) to Observe.

import (
	"context"
	"sync"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
)

// State is the overlord's command state. Only StateActive may sign commands or accept joins.
type State string

const (
	StateActive  State = "active"
	StateStandby State = "standby" // same realm, another node holds the lease
	StateRefused State = "refused" // a foreign-realm overlord exists and --force-realm was not given
	StateDemoted State = "demoted" // a same-realm peer with a higher epoch exists (standby until promoted)
)

// PeerStatus is what a probe or a realm announcement says about another overlord-tagged node.
type PeerStatus struct {
	NodeID  string // the peer's tailnet node key (or host when unknown), named in realm_conflict other_node
	RealmID string
	Epoch   int64
	Active  bool // the peer holds the lease
}

// Overlord drives the overlord's state from Start, Observe and Promote. Every transition into standby,
// refused, demoted and every forced foreign realm appends realm_conflict {what, realm_id, epoch, other_node,
// other_realm, other_epoch}. Methods are safe for concurrent use.
type Overlord struct {
	id *Identity
	l  Appender

	mu          sync.Mutex
	state       State // "" until Start or a same-realm observation decides
	started     bool
	force       bool
	foreign     []PeerStatus // foreign peers seen before Start
	forced      map[string]bool
	seenForeign map[string]bool
	maxEpoch    int64 // highest same-realm peer epoch seen
}

// NewOverlord returns the state machine for identity id, appending events to l.
func NewOverlord(id *Identity, l Appender) *Overlord {
	return &Overlord{id: id, l: l, forced: map[string]bool{}, seenForeign: map[string]bool{}}
}

// State returns the current state ("" before Start when no peer decided it yet).
func (o *Overlord) State() State {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.state
}

// Active reports whether this overlord may command the fleet.
func (o *Overlord) Active() bool { return o.State() == StateActive }

// Start resolves the start decision after the start-up probe. A foreign realm seen before Start refuses the
// start with E_CONFLICT unless forceRealm (typed --force-realm at the console), which appends
// realm_conflict {forced} per foreign realm and continues. With no standby or demotion decided, the overlord
// becomes active.
func (o *Overlord) Start(ctx context.Context, forceRealm bool) (State, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.started, o.force = true, forceRealm
	pending := o.foreign
	o.foreign = nil
	for _, p := range pending {
		if err := o.foreignLocked(ctx, p); err != nil {
			return o.state, err
		}
	}
	if o.state == StateRefused {
		return o.state, errs.New(errs.E_CONFLICT, "realm: another realm's overlord is on this tailnet; start with --force-realm to override")
	}
	if o.state == "" {
		o.state = StateActive
	}
	return o.state, nil
}

// Observe applies one peer status. Same realm: a higher epoch demotes, an active peer with the same epoch
// makes this node standby, a lower epoch is ignored (that peer demotes itself). Foreign realm: refused unless
// started with forceRealm. The returned error is only a ledger failure.
func (o *Overlord) Observe(ctx context.Context, p PeerStatus) (State, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	own := o.id.RealmID()
	if p.RealmID != own {
		if !o.started {
			o.foreign = append(o.foreign, p)
			return o.state, nil
		}
		return o.state, o.foreignLocked(ctx, p)
	}
	if p.Epoch > o.maxEpoch {
		o.maxEpoch = p.Epoch
	}
	if o.state == StateRefused {
		return o.state, nil
	}
	ep := o.id.Epoch()
	switch {
	case p.Epoch > ep && o.state != StateDemoted:
		return o.state, o.transitionLocked(ctx, StateDemoted, "demoted", p, "")
	case p.Epoch == ep && p.Active && (o.state == "" || o.state == StateActive):
		return o.state, o.transitionLocked(ctx, StateStandby, "standby", p, "")
	}
	return o.state, nil
}

func (o *Overlord) foreignLocked(ctx context.Context, p PeerStatus) error {
	if o.force {
		if o.forced[p.RealmID] {
			return nil
		}
		o.forced[p.RealmID] = true
		return o.eventLocked(ctx, "forced", p, "started with --force-realm")
	}
	if o.state == StateRefused {
		return nil
	}
	// Refusal is a start-time decision (spec 006 scenario 6: the NEW overlord of a foreign realm refuses to start).
	// An overlord that is already running keeps its state when a foreign-realm overlord appears later: that peer is
	// the one that refuses, and minions reject it by pin. Record it once per foreign realm.
	if o.state != "" {
		if o.seenForeign[p.RealmID] {
			return nil
		}
		o.seenForeign[p.RealmID] = true
		return o.eventLocked(ctx, "foreign_overlord", p, "foreign realm overlord appeared while this overlord runs")
	}
	return o.transitionLocked(ctx, StateRefused, "refused", p, "foreign realm overlord on the tailnet")
}

func (o *Overlord) transitionLocked(ctx context.Context, to State, what string, p PeerStatus, detail string) error {
	o.state = to
	return o.eventLocked(ctx, what, p, detail)
}

func (o *Overlord) eventLocked(ctx context.Context, what string, p PeerStatus, detail string) error {
	payload := map[string]any{
		"what": what, "realm_id": o.id.RealmID(), "epoch": o.id.Epoch(),
		"other_node": p.NodeID, "other_epoch": p.Epoch,
	}
	if p.RealmID != o.id.RealmID() {
		payload["other_realm"] = p.RealmID
	}
	if detail != "" {
		payload["detail"] = detail
	}
	ev, err := newEvent(events.KindRealmConflict, Principal, payload)
	if err != nil {
		return err
	}
	return appendEvent(ctx, o.l, ev)
}

// Promote (trellisd realm promote) bumps the epoch past every epoch seen and makes this overlord active. The
// caller announces the new epoch on sys.realm. A refused overlord cannot be promoted (E_CONFLICT).
func (o *Overlord) Promote(ctx context.Context) (int64, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.state == StateRefused {
		return 0, errs.New(errs.E_CONFLICT, "realm: a foreign realm overlord is present; promote refused")
	}
	ep, err := o.id.bumpPast(o.maxEpoch)
	if err != nil {
		return 0, err
	}
	o.started = true
	o.state = StateActive
	return ep, nil
}
