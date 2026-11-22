package heartbeat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/ledger"
)

// TrackerConfig configures an overlord heartbeat Tracker.
type TrackerConfig struct {
	Link     *fleet.Link
	Interval time.Duration                               // default 15 s
	Missed   int                                         // default 3
	Appender Appender                                    // ledger appender for node_health
	Lease    func() Lease                                // returns lease to embed in heartbeat.reply
	Known    func(ctx context.Context) ([]string, error) // registered active node ids
	Now      func() time.Time                            // optional; defaults to time.Now
}

// Tracker evaluates minion heartbeats on the overlord, replies with realm leases,
// tracks per-node state, and appends node_health events to the ledger on state changes.
type Tracker struct {
	cfg     TrackerConfig
	started time.Time

	mu    sync.Mutex
	nodes map[string]*NodeState
}

// NewTracker returns a Tracker with defaults applied.
func NewTracker(cfg TrackerConfig) *Tracker {
	if cfg.Interval <= 0 {
		cfg.Interval = DefaultInterval
	}
	if cfg.Missed <= 0 {
		cfg.Missed = DefaultMissed
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	return &Tracker{
		cfg:     cfg,
		started: cfg.Now().UTC(),
		nodes:   map[string]*NodeState{},
	}
}

// Handler returns a fleet.KindHandler for Link.OnKind("heartbeat", ...).
// It rejects mismatched sender/node_id payloads, records the beat, appends node_health
// on recovery from unhealthy, and replies with heartbeat.reply when m.Reply is set.
func (t *Tracker) Handler() fleet.KindHandler {
	return func(env envelope.Envelope, m fleet.Msg) error {
		var bp beatPayload
		if err := json.Unmarshal(env.Payload, &bp); err != nil {
			return fmt.Errorf("heartbeat: decode payload: %w", err)
		}
		if env.Sender == "" || bp.NodeID != env.Sender {
			return fmt.Errorf("heartbeat: sender %q does not match payload node_id %q", env.Sender, bp.NodeID)
		}

		now := t.cfg.Now().UTC()
		info := Info{
			CoreVersion: bp.CoreVersion,
			AuxVersion:  bp.AuxVersion,
			Restarts:    bp.Restarts,
			Probation:   bp.Probation,
		}

		t.mu.Lock()
		rec, exists := t.nodes[env.Sender]
		if exists && rec.State == StateUnhealthy {
			if err := t.appendHealth(context.Background(), map[string]any{
				"node_id": env.Sender,
				"state":   StateHealthy,
			}); err != nil {
				t.mu.Unlock()
				return err
			}
		}
		if !exists {
			rec = &NodeState{NodeID: env.Sender}
			t.nodes[env.Sender] = rec
		}
		rec.State = StateHealthy
		rec.LastSeen = now
		rec.Missed = 0
		rec.Info = info
		t.mu.Unlock()

		if m.Reply == "" {
			return nil
		}
		if t.cfg.Link == nil {
			return errors.New("heartbeat: tracker needs a Link to reply")
		}
		var l Lease
		if t.cfg.Lease != nil {
			l = t.cfg.Lease()
		}
		reply := replyPayload{
			Lease: leaseWire{
				Realm: l.Realm,
				Epoch: l.Epoch,
				Until: l.Until.UTC().Format(time.RFC3339Nano),
			},
			TS: now.Format(time.RFC3339Nano),
		}
		return t.cfg.Link.Reply(env, m, "heartbeat.reply", reply)
	}
}

// Check evaluates all known and seen nodes and appends node_health on healthy->unhealthy transitions.
func (t *Tracker) Check(ctx context.Context) error {
	var known []string
	if t.cfg.Known != nil {
		var err error
		known, err = t.cfg.Known(ctx)
		if err != nil {
			return err
		}
	}

	now := t.cfg.Now().UTC()
	threshold := time.Duration(t.cfg.Missed) * t.cfg.Interval

	t.mu.Lock()
	defer t.mu.Unlock()

	for _, id := range known {
		if id == "" {
			continue
		}
		if _, ok := t.nodes[id]; !ok {
			t.nodes[id] = &NodeState{NodeID: id, State: StateHealthy}
		}
	}

	ids := make([]string, 0, len(t.nodes))
	for id := range t.nodes {
		ids = append(ids, id)
	}
	sort.Strings(ids)

	for _, id := range ids {
		rec := t.nodes[id]
		baseline := rec.LastSeen
		if baseline.IsZero() {
			baseline = t.started
		}
		elapsed := now.Sub(baseline)
		if elapsed < 0 {
			elapsed = 0
		}
		missed := int(elapsed / t.cfg.Interval)
		rec.Missed = missed

		if elapsed >= threshold && rec.State != StateUnhealthy {
			lastSeen := ""
			if !rec.LastSeen.IsZero() {
				lastSeen = rec.LastSeen.UTC().Format(time.RFC3339Nano)
			}
			if err := t.appendHealth(ctx, map[string]any{
				"node_id":   id,
				"state":     StateUnhealthy,
				"missed":    missed,
				"last_seen": lastSeen,
			}); err != nil {
				return err
			}
			rec.State = StateUnhealthy
		}
	}
	return nil
}

// Run calls Check every Interval/3 until ctx is canceled.
func (t *Tracker) Run(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	_ = t.Check(ctx)

	tick := t.cfg.Interval / 3
	if tick <= 0 {
		tick = 1
	}
	ticker := time.NewTicker(tick)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_ = t.Check(ctx)
		}
	}
}

// State returns the latest known state for nodeID.
func (t *Tracker) State(nodeID string) (NodeState, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	rec, ok := t.nodes[nodeID]
	if !ok {
		return NodeState{}, false
	}
	return *rec, true
}

// Snapshot returns a sorted slice of all tracked node states for the core API.
func (t *Tracker) Snapshot() []NodeState {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]NodeState, 0, len(t.nodes))
	for _, rec := range t.nodes {
		out = append(out, *rec)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].NodeID < out[j].NodeID
	})
	return out
}

func (t *Tracker) appendHealth(ctx context.Context, payload map[string]any) error {
	if t.cfg.Appender == nil {
		return errors.New("heartbeat: no ledger appender for node_health")
	}
	canon, err := envelope.Canonical(payload)
	if err != nil {
		return fmt.Errorf("heartbeat: encode node_health: %w", err)
	}
	ev := ledger.Event{
		Kind:        events.KindNodeHealth,
		Principal:   Principal,
		Sensitivity: ledger.SensitivityInternal,
		Payload:     canon,
	}
	if _, err := t.cfg.Appender.Append(ctx, []ledger.Event{ev}); err != nil {
		return fmt.Errorf("heartbeat: append node_health: %w", err)
	}
	return nil
}
