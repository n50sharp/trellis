package fleetd

// Ledger replication (E13-S01; docs/spec/05-design.md section 4 ledger.batch and
// ledger.ack, sections 3.1 hash rule and 3.5 fleet_events; architecture 6.2, storage principle 1): the
// overlord verifies every batch (epoch, node id, hash chain from the last accepted head), acks the highest
// contiguous seq, ignores duplicates, answers a gap with its real head (reason "gap", so a minion whose cursor
// is ahead after an overlord restore rewinds: bk1c, docs/v1.3.2/bk0-backup-all-machines.md Evidence 13 and
// restore order step 7), hands verified events to aux and reports per-node acked_seq and sync lag for fleet.status.
// It answers ledger.fetch with the asking minion's own stored events, as it wrote them (bk1d).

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

// ErrLedgerGap is returned by Accept, with the accepted head, when a batch starts after that head; the
// handler answers it with ledger.ack {acked_seq: head, reason: "gap"}.
var ErrLedgerGap = errors.New("fleetd: ledger batch leaves a gap")

// NodeSync is one node's replication state in fleet.status.
type NodeSync struct {
	NodeID   string    `json:"node_id"`
	AckedSeq int64     `json:"acked_seq"`
	AckedAt  time.Time `json:"acked_at,omitzero"`
	LagS     float64   `json:"lag_s"`             // now (at read) minus ts of the newest acked event
	Refused  uint64    `json:"refused,omitempty"` // events refused (broken chain, wrong node id)
}

type replHead struct {
	hash, ts string // head hash and ts of the newest acked event
	ledger   string // the node_id the sender's events carry (its ledger's node id, bound at the first event)
	sync     NodeSync
}

// ReplServer is the overlord side of ledger replication.
type ReplServer struct {
	Epoch   func() int64                                                        // realm epoch; a batch from another epoch is refused
	Deliver func(node string, evs []ledger.Event) error                         // verified events of sender node, stored under it; nil: dropped
	Now     func() time.Time                                                    // nil: time.Now
	Head    func(node string) (seq int64, hash, ts, ledgerNode string)          // stored head of a sender's imported events (restart); nil: none
	Fetch   func(node string, fromSeq int64, limit int) ([]ledger.Event, error) // node's stored events from fromSeq as it wrote them; nil: no ledger.fetch answer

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
func (s *ReplServer) Seed(node string, seq int64, hash, ts string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	h := s.head(node)
	h.hash, h.ts, h.sync.AckedSeq = hash, ts, seq
}

func (s *ReplServer) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// Accept verifies batch b from node (the authenticated sender; every event must carry it as node_id) sent in epoch and returns the highest contiguous accepted seq.
// Events at or below the head are duplicates and ignored; the first event that breaks the chain stops
// the batch (the prefix before it is accepted). A batch starting after head+1 is ErrLedgerGap, returned
// with the head.
func (s *ReplServer) Accept(node string, epoch int64, b LedgerBatch) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Epoch != nil && epoch != s.Epoch() {
		return 0, fmt.Errorf("fleetd: ledger batch epoch %d, realm epoch %d", epoch, s.Epoch())
	}
	h := s.head(node)
	if h.ledger == "" && s.Head != nil && h.sync.AckedSeq == 0 {
		// After an overlord restart: reseed the sender's chain head from its stored imported events.
		if sq, hs, t, ln := s.Head(node); sq > 0 {
			h.hash, h.ts, h.sync.AckedSeq, h.ledger = hs, t, sq, ln
		}
	}
	if h.ledger == "" && len(b.Events) > 0 {
		// The ledger node id is not the fleet id and need not be unique (every core defaults to "n-local"):
		// bind it to this sender at its first event; events are stored under the sender (Deliver).
		h.ledger = b.Events[0].NodeID
	}
	seq, hash, ts := h.sync.AckedSeq, h.hash, h.ts
	if b.FromSeq > seq+1 || (len(b.Events) > 0 && b.Events[0].Seq != b.FromSeq) {
		return seq, fmt.Errorf("%w: from_seq %d, head %d", ErrLedgerGap, b.FromSeq, seq)
	}
	var ok []ledger.Event
	for _, e := range b.Events {
		if e.Seq <= seq {
			continue // duplicate after a replay
		}
		if verifyNext(e, h.ledger, seq, hash) != nil {
			h.sync.Refused++
			break
		}
		ok = append(ok, Withhold(e)) // defence in depth: a secret payload is never kept here
		seq, hash, ts = e.Seq, e.Hash, e.TS
	}
	if len(ok) == 0 {
		return seq, nil
	}
	if s.Deliver != nil {
		if err := s.Deliver(node, ok); err != nil {
			return 0, err // not acked: the minion resends
		}
	}
	h.hash, h.ts, h.sync.AckedSeq, h.sync.AckedAt = hash, ts, seq, s.now()
	return seq, nil
}

// Sync returns the replication state of every node seen, for fleet.status. Lag is taken at read time, so
// a minion that stops pushing shows a growing lag.
func (s *ReplServer) Sync() []NodeSync {
	s.mu.Lock()
	defer s.mu.Unlock()
	now, out := s.now(), make([]NodeSync, 0, len(s.heads))
	for _, h := range s.heads {
		ns := h.sync
		at, err := time.Parse(time.RFC3339Nano, h.ts)
		if err != nil {
			at = ns.AckedAt
		}
		if ns.AckedSeq > 0 && now.After(at) {
			ns.LagS = now.Sub(at).Seconds()
		}
		out = append(out, ns)
	}
	return out
}

// Handler is the ledger.batch handler: it replies ledger.ack, with reason "gap" and the real head for a gap,
// unless the batch is refused whole (stale epoch, aux down).
func (s *ReplServer) Handler(link func() *fleet.Link) fleet.KindHandler {
	return func(env envelope.Envelope, m fleet.Msg) error {
		var b LedgerBatch
		if json.Unmarshal(env.Payload, &b) != nil {
			return nil // never valid: no ack
		}
		acked, err := s.Accept(env.Sender, env.Epoch, b)
		if errors.Is(err, ErrLedgerGap) {
			// The minion's cursor is past our head (we were restored from an older backup): tell it where we are.
			return link().Reply(env, m, KindLedgerAck, LedgerAck{AckedSeq: acked, Reason: AckReasonGap})
		}
		if err != nil {
			return nil // stale epoch or aux down: no ack, the minion retries
		}
		return link().Reply(env, m, KindLedgerAck, LedgerAck{AckedSeq: acked})
	}
}

// FetchHandler is the ledger.fetch handler: it answers the asking minion (env.Sender, never another node)
// with its own stored events from from_seq, as its ledger wrote them, one page at a time (more: ask again).
// No answer when it cannot read them: the minion's request times out and it asks again next session.
func (s *ReplServer) FetchHandler(link func() *fleet.Link) fleet.KindHandler {
	return func(env envelope.Envelope, m fleet.Msg) error {
		var f LedgerFetch
		if s.Fetch == nil || json.Unmarshal(env.Payload, &f) != nil || f.FromSeq < 1 {
			return nil
		}
		evs, err := s.Fetch(env.Sender, f.FromSeq, MaxBatchEvents)
		if err != nil {
			return nil
		}
		fit, cut := fitBatch(evs)
		if fit == nil {
			fit = []ledger.Event{}
		}
		return link().Reply(env, m, KindLedgerFetchReply, LedgerFetchReply{Events: fit, More: cut || len(evs) == MaxBatchEvents})
	}
}

// verifyNext checks that e follows (seq, hash) of node's ledger: node id, seq, prev_hash, payload (only a
// secret event may come without one), payload_hash and hash.
func verifyNext(e ledger.Event, node string, seq int64, hash string) error {
	if e.NodeID != node {
		return fmt.Errorf("seq %d: node_id %q from sender %q", e.Seq, e.NodeID, node)
	}
	if seq == 0 {
		hash = ledger.GenesisHash(node)
	}
	if e.Payload == nil && e.Sensitivity != ledger.SensitivitySecret {
		return fmt.Errorf("seq %d: %s payload missing", e.Seq, e.Sensitivity)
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
