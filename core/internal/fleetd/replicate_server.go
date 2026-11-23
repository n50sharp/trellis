package fleetd

// T098 (specs/009-missions/tasks.md wave 1, E13-S01; docs/spec/05-design.md section 4 ledger.batch and
// ledger.ack, sections 3.1 hash rule and 3.5 fleet_events; architecture 6.2, storage principle 1): the
// overlord verifies every batch (epoch, node id, hash chain from the last accepted head), acks the highest
// contiguous seq, ignores duplicates, refuses a gap with no ack, hands verified events to aux and reports
// per-node acked_seq and sync lag for fleet.status.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/ledger"
)

// ErrLedgerGap is returned by Accept when a batch starts after the accepted head (no ack is sent).
var ErrLedgerGap = errors.New("fleetd: ledger batch leaves a gap")

// NodeSync is one node's replication state in fleet.status.
type NodeSync struct {
	NodeID   string    `json:"node_id"`
	AckedSeq int64     `json:"acked_seq"`
	AckedAt  time.Time `json:"acked_at,omitzero"`
	LagS     float64   `json:"lag_s"`             // ack time minus ts of the newest acked event
	Refused  uint64    `json:"refused,omitempty"` // events refused (broken chain, wrong node id)
}

type replHead struct {
	hash, ledgerID string
	sync           NodeSync
}

// ReplServer is the overlord side of ledger replication.
type ReplServer struct {
	Epoch   func() int64                                // realm epoch; a batch from another epoch is refused
	Deliver func(node string, evs []ledger.Event) error // verified events to aux (fleet_events); nil: dropped
	Now     func() time.Time                            // nil: time.Now

	mu    sync.Mutex
	heads map[string]*replHead
}

func (s *ReplServer) head(node string) *replHead {
	if s.heads == nil {
		s.heads = map[string]*replHead{}
	}
	if s.heads[node] == nil {
		s.heads[node] = &replHead{sync: NodeSync{NodeID: node}}
	}
	return s.heads[node]
}

// Seed sets the accepted head of node (from aux fleet_events after an overlord restart).
func (s *ReplServer) Seed(node string, seq int64, hash, ledgerID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	h := s.head(node)
	h.hash, h.ledgerID, h.sync.AckedSeq = hash, ledgerID, seq
}

// Accept verifies batch b from node sent in epoch and returns the highest contiguous accepted seq.
// Events at or below the head are duplicates and ignored; the first event that breaks the chain stops
// the batch (the prefix before it is accepted). A batch starting after head+1 is ErrLedgerGap.
func (s *ReplServer) Accept(node string, epoch int64, b LedgerBatch) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Epoch != nil && epoch != s.Epoch() {
		return 0, fmt.Errorf("fleetd: ledger batch epoch %d, realm epoch %d", epoch, s.Epoch())
	}
	h := s.head(node)
	seq, hash, lid := h.sync.AckedSeq, h.hash, h.ledgerID
	if b.FromSeq > seq+1 || (len(b.Events) > 0 && b.Events[0].Seq != b.FromSeq) {
		return 0, fmt.Errorf("%w: from_seq %d, head %d", ErrLedgerGap, b.FromSeq, seq)
	}
	var ok []ledger.Event
	for _, e := range b.Events {
		if e.Seq <= seq {
			continue // duplicate after a replay
		}
		if verifyNext(e, seq, hash, lid) != nil {
			h.sync.Refused++
			break
		}
		ok = append(ok, Withhold(e)) // defence in depth: a secret payload is never kept here
		seq, hash, lid = e.Seq, e.Hash, e.NodeID
	}
	if len(ok) == 0 {
		return seq, nil
	}
	if s.Deliver != nil {
		if err := s.Deliver(node, ok); err != nil {
			return 0, err // not acked: the minion resends
		}
	}
	now := time.Now()
	if s.Now != nil {
		now = s.Now()
	}
	h.hash, h.ledgerID, h.sync.AckedSeq, h.sync.AckedAt, h.sync.LagS = hash, lid, seq, now, 0
	if ts, err := time.Parse(time.RFC3339Nano, ok[len(ok)-1].TS); err == nil && now.After(ts) {
		h.sync.LagS = now.Sub(ts).Seconds()
	}
	return seq, nil
}

// Sync returns the replication state of every node seen, for fleet.status.
func (s *ReplServer) Sync() []NodeSync {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]NodeSync, 0, len(s.heads))
	for _, h := range s.heads {
		out = append(out, h.sync)
	}
	return out
}

// Handler is the ledger.batch handler: it replies ledger.ack unless the batch is refused whole.
func (s *ReplServer) Handler(link func() *fleet.Link) fleet.KindHandler {
	return func(env envelope.Envelope, m fleet.Msg) error {
		var b LedgerBatch
		if json.Unmarshal(env.Payload, &b) != nil {
			return nil // never valid: no ack
		}
		acked, err := s.Accept(env.Sender, env.Epoch, b)
		if err != nil {
			return nil // gap, stale epoch or aux down: no ack, the minion retries
		}
		return link().Reply(env, m, KindLedgerAck, LedgerAck{AckedSeq: acked})
	}
}

// verifyNext checks that e follows (seq, hash) of ledger lid: seq, node id, prev_hash, payload_hash, hash.
func verifyNext(e ledger.Event, seq int64, hash, lid string) error {
	if seq == 0 {
		hash = ledger.GenesisHash(e.NodeID)
	} else if e.NodeID != lid {
		return fmt.Errorf("seq %d: node_id %q, want %q", e.Seq, e.NodeID, lid)
	}
	if e.Seq != seq+1 || e.PrevHash != hash || (e.Payload != nil && sha256Hex(e.Payload) != e.PayloadHash) {
		return fmt.Errorf("seq %d: chain or payload_hash break", e.Seq)
	}
	if got, err := eventHash(e); err != nil || got != e.Hash {
		return fmt.Errorf("seq %d: hash mismatch", e.Seq)
	}
	return nil
}

// eventHash recomputes the design 3.1 hash: sha256(prev_hash || JCS(header) || payload_hash).
func eventHash(e ledger.Event) (string, error) {
	opt := func(v string) any {
		if v == "" {
			return nil
		}
		return v
	}
	hdr, err := envelope.Canonical(map[string]any{"seq": e.Seq, "event_id": e.EventID, "node_id": e.NodeID,
		"ts": e.TS, "agent_id": opt(e.AgentID), "session_id": opt(e.SessionID), "turn_id": opt(e.TurnID),
		"kind": e.Kind, "principal": e.Principal, "sensitivity": e.Sensitivity, "key_id": opt(e.KeyID),
		"blob_ref": opt(e.BlobRef), "payload_hash": e.PayloadHash, "prev_hash": e.PrevHash, "imported": e.Imported})
	return sha256Hex(append(append([]byte(e.PrevHash), hdr...), e.PayloadHash...)), err
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return "sha256:" + hex.EncodeToString(sum[:])
}
