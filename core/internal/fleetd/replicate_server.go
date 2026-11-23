package fleetd

// T098 (specs/009-missions/tasks.md sprint 9 wave 1, story E13-S01; docs/spec/05-design.md section 4 rows
// ledger.batch and ledger.ack, sections 3.1 hash rule and 3.5 fleet_events; architecture 6.2 and storage
// principle 1): the overlord verifies every pushed batch (epoch, node id, hash chain from the last accepted
// head), acks the highest contiguous seq, ignores duplicates, refuses a gap with no ack, hands verified
// events to aux, and reports per-node acked_seq and sync lag for fleet.status.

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
	Refused  uint64    `json:"refused,omitempty"` // events refused (broken chain, bad node id)
}

type replHead struct {
	seq      int64
	hash     string
	ledgerID string
	sync     NodeSync
}

// ReplServer is the overlord side of ledger replication.
type ReplServer struct {
	Epoch   func() int64                                 // current realm epoch; a batch from another epoch is refused
	Deliver func(node string, evs []ledger.Event) error // verified events to aux (fleet_events); nil: dropped
	Now     func() time.Time                             // nil: time.Now
	Logf    func(format string, args ...any)

	mu    sync.Mutex
	heads map[string]*replHead
}

func (s *ReplServer) head(node string) *replHead {
	if s.heads == nil {
		s.heads = map[string]*replHead{}
	}
	h := s.heads[node]
	if h == nil {
		h = &replHead{sync: NodeSync{NodeID: node}}
		s.heads[node] = h
	}
	return h
}

// Seed sets the accepted head of node (from aux fleet_events after an overlord restart).
func (s *ReplServer) Seed(node string, seq int64, hash, ledgerID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	h := s.head(node)
	h.seq, h.hash, h.ledgerID, h.sync.AckedSeq = seq, hash, ledgerID, seq
}

// Accept verifies batch b from node sent in epoch and returns the highest contiguous accepted seq.
// Events at or below the head are duplicates and ignored; the first event that breaks the chain
// stops the batch (the prefix before it is accepted). A batch starting after head+1 is ErrLedgerGap.
func (s *ReplServer) Accept(node string, epoch int64, b LedgerBatch) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Epoch != nil && epoch != s.Epoch() {
		return 0, fmt.Errorf("fleetd: ledger batch epoch %d, realm epoch %d", epoch, s.Epoch())
	}
	h := s.head(node)
	if b.FromSeq > h.seq+1 || (len(b.Events) > 0 && b.Events[0].Seq != b.FromSeq) {
		return 0, fmt.Errorf("%w: from_seq %d, head %d", ErrLedgerGap, b.FromSeq, h.seq)
	}
	seq, hash, lid := h.seq, h.hash, h.ledgerID
	var ok []ledger.Event
	for _, e := range b.Events {
		if e.Seq <= seq {
			continue // duplicate after a replay
		}
		if err := verifyNext(e, seq, hash, lid); err != nil {
			h.sync.Refused++
			if s.Logf != nil {
				s.Logf("fleetd: ledger from %s refused: %v", node, err)
			}
			break
		}
		e = Withhold(e) // defence in depth: a secret payload is never stored here
		ok = append(ok, e)
		seq, hash, lid = e.Seq, e.Hash, e.NodeID
	}
	if len(ok) == 0 {
		return h.seq, nil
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
	h.seq, h.hash, h.ledgerID = seq, hash, lid
	h.sync.AckedSeq, h.sync.AckedAt, h.sync.LagS = seq, now, 0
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
		if err := json.Unmarshal(env.Payload, &b); err != nil {
			return nil // never valid: no ack
		}
		acked, err := s.Accept(env.Sender, env.Epoch, b)
		if err != nil {
			if s.Logf != nil {
				s.Logf("fleetd: ledger batch from %s: %v", env.Sender, err)
			}
			return nil
		}
		return link().Reply(env, m, KindLedgerAck, LedgerAck{AckedSeq: acked})
	}
}

// verifyNext checks that e follows (seq, hash) of ledger lid: seq, node id, prev_hash, payload_hash and hash.
func verifyNext(e ledger.Event, seq int64, hash, lid string) error {
	if seq == 0 {
		hash = ledger.GenesisHash(e.NodeID)
	} else if e.NodeID != lid {
		return fmt.Errorf("seq %d: node_id %q, want %q", e.Seq, e.NodeID, lid)
	}
	if e.Seq != seq+1 || e.PrevHash != hash {
		return fmt.Errorf("seq %d: chain break after seq %d", e.Seq, seq)
	}
	if e.Payload != nil && sha256Hex(e.Payload) != e.PayloadHash {
		return fmt.Errorf("seq %d: payload_hash mismatch", e.Seq)
	}
	got, err := eventHash(e)
	if err != nil || got != e.Hash {
		return fmt.Errorf("seq %d: hash mismatch", e.Seq)
	}
	return nil
}

// eventHash recomputes the design 3.1 hash: sha256(prev_hash || JCS(header) || payload_hash).
func eventHash(e ledger.Event) (string, error) {
	opt := func(v string) *string {
		if v == "" {
			return nil
		}
		return &v
	}
	hdr, err := envelope.Canonical(map[string]any{"seq": e.Seq, "event_id": e.EventID, "node_id": e.NodeID,
		"ts": e.TS, "agent_id": opt(e.AgentID), "session_id": opt(e.SessionID), "turn_id": opt(e.TurnID),
		"kind": e.Kind, "principal": e.Principal, "sensitivity": e.Sensitivity, "key_id": opt(e.KeyID),
		"blob_ref": opt(e.BlobRef), "payload_hash": e.PayloadHash, "prev_hash": e.PrevHash, "imported": e.Imported})
	if err != nil {
		return "", err
	}
	return sha256Hex(append(append([]byte(e.PrevHash), hdr...), e.PayloadHash...)), nil
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return "sha256:" + hex.EncodeToString(sum[:])
}
