package realm

// Two-signer detector on the minion (spec 006 scenario 6, story E11-S04, architecture failure row "Two
// overlords, same realm": equal epoch, minions read-only and alert).

import (
	"slices"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

// DefaultSignerWindow is the sliding window of the two-signer detector.
const DefaultSignerWindow = 60 * time.Second

type signRec struct {
	node  string
	epoch int64
	at    time.Time
}

// TwoSigners records (node key, epoch) of every verified overlord message in a sliding window. When two
// different node keys sign the highest epoch in the window, the minion goes read-only and Record returns a
// realm_conflict {two_signers} event once. A single signer on a higher epoch (after trellisd realm promote)
// clears read-only. Methods are safe for concurrent use.
type TwoSigners struct {
	realmID string
	window  time.Duration

	mu       sync.Mutex
	recs     []signRec
	readOnly bool
	reported bool
	signers  []string
}

// NewTwoSigners returns a detector for realmID; window <= 0 means DefaultSignerWindow.
func NewTwoSigners(realmID string, window time.Duration) *TwoSigners {
	if window <= 0 {
		window = DefaultSignerWindow
	}
	return &TwoSigners{realmID: realmID, window: window}
}

// Record notes a verified overlord message signed on behalf of node (its tailnet node key) at epoch, seen at
// time at. It returns the realm_conflict event to append when a conflict starts, else nil; other_node is
// the signer whose message started the conflict and detail lists every signer of that epoch.
func (d *TwoSigners) Record(node string, epoch int64, at time.Time) *ledger.Event {
	d.mu.Lock()
	defer d.mu.Unlock()
	cut := at.Add(-d.window)
	kept := d.recs[:0]
	for _, r := range d.recs {
		// Keep every message in the window, one record per (node, epoch) with its latest time: a stale or
		// reordered message at a lower epoch must not evict that node's record of a higher epoch.
		if r.at.After(cut) && (r.node != node || r.epoch != epoch) {
			kept = append(kept, r)
		}
	}
	d.recs = append(kept, signRec{node: node, epoch: epoch, at: at})

	var top int64
	for _, r := range d.recs {
		top = max(top, r.epoch)
	}
	var nodes []string
	for _, r := range d.recs {
		if r.epoch == top {
			nodes = append(nodes, r.node)
		}
	}
	slices.Sort(nodes)
	if len(nodes) < 2 {
		d.readOnly, d.reported, d.signers = false, false, nil
		return nil
	}
	d.readOnly, d.signers = true, nodes
	if d.reported {
		return nil
	}
	d.reported = true
	ev, err := newEvent(events.KindRealmConflict, Principal, map[string]any{
		"what": "two_signers", "realm_id": d.realmID, "epoch": top,
		"other_node": node, "detail": "signers " + strings.Join(nodes, ","),
	})
	if err != nil {
		return nil
	}
	return &ev
}

// ReadOnly reports whether the minion must refuse overlord commands (two signers on the same epoch).
func (d *TwoSigners) ReadOnly() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.readOnly
}

// Signers returns the sorted node keys signing the conflicting epoch (nil when not read-only).
func (d *TwoSigners) Signers() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Clone(d.signers)
}
