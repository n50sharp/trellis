package fleetd

// Ledger replication (E13-S01; docs/spec/05-design.md section 4 ledger.batch and
// ledger.ack, section 3.1 repl_cursor; architecture 6.2): the minion pushes its ledger after the last acked
// seq in batches of at most 256 events or 1 MiB; a secret event goes as header plus payload_hash only; a
// failed push is retried after the outbox backoff; the acked seq is kept in repl_cursor of ledger.db.
// A ledger.ack with reason "gap" carries the overlord's real head (it was restored from an older backup):
// the minion rewinds its cursor to it and resends (bk1c, docs/v1.3.2/bk0-backup-all-machines.md Evidence 13).
// A minion restored from an older backup takes its own events after its head back from the overlord
// (ledger.fetch, CatchUp) when a link session opens, before it pushes (bk1d, restore order step 7).

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/ledger"
)

// Fleet kinds and limits of ledger replication.
const (
	KindLedgerBatch      = "ledger.batch"
	KindLedgerAck        = "ledger.ack"
	KindLedgerFetch      = "ledger.fetch"
	KindLedgerFetchReply = "ledger.fetch.reply"
	MaxBatchEvents       = 256
	MaxBatchBytes        = 1 << 20
)

// LedgerBatch is the ledger.batch payload.
type LedgerBatch struct {
	FromSeq int64          `json:"from_seq"`
	Events  []ledger.Event `json:"events"`
}

// LedgerAck is the ledger.ack payload: the highest contiguous seq the overlord accepted. Reason is set
// when the batch was refused: AckReasonGap means it started after the overlord's head, AckedSeq.
type LedgerAck struct {
	AckedSeq int64  `json:"acked_seq"`
	Reason   string `json:"reason,omitempty"`
}

// LedgerFetch is the ledger.fetch payload: a minion asks for its own events from FromSeq.
type LedgerFetch struct {
	FromSeq int64 `json:"from_seq"`
}

// LedgerFetchReply is the ledger.fetch.reply payload: the asker's events from from_seq as its ledger wrote
// them (a secret event without payload); More: there are more, ask again after the last.
type LedgerFetchReply struct {
	Events []ledger.Event `json:"events"`
	More   bool           `json:"more,omitempty"`
}

// AckReasonGap is the ledger.ack reason for a batch that starts after the overlord's head.
const AckReasonGap = "gap"

// LedgerReader reads ledger events from a seq (ledger.Writer).
type LedgerReader interface {
	Read(fromSeq int64, limit int) ([]ledger.Event, error)
}

// Reapplier is a ledger that can take its own events back as they were written (ledger.Writer).
type Reapplier interface {
	Head() (seq int64, hash string)
	NodeID() string
	Reapply(ctx context.Context, events []ledger.Event) error
}

// Replicator pushes one minion's ledger to the overlord.
type Replicator struct {
	Link    func() *fleet.Link // the current link (nil while down)
	NodeID  string             // own fleet node id = the ledger's node_id (the overlord refuses any other)
	Ledger  LedgerReader
	Timeout time.Duration // per batch request; default 10 s
	Backoff time.Duration // wait after a failed push; default 2 s (the reconnect/outbox backoff)

	db *sql.DB
	mu sync.Mutex
}

// OpenReplicator opens the replication cursor in the ledger database at ledgerPath.
func OpenReplicator(ledgerPath, nodeID string, led LedgerReader, link func() *fleet.Link) (*Replicator, error) {
	db, err := sql.Open("sqlite", ledgerPath)
	if err == nil {
		db.SetMaxOpenConns(1)
		_, err = db.Exec(`PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS repl_cursor (stream TEXT PRIMARY KEY, last_acked_seq INTEGER);`)
		if err != nil {
			_ = db.Close()
		}
	}
	if err != nil {
		return nil, fmt.Errorf("fleetd: repl cursor: %w", err)
	}
	return &Replicator{Link: link, NodeID: nodeID, Ledger: led, db: db}, nil
}

// Close closes the cursor database.
func (p *Replicator) Close() error { return p.db.Close() }

// Acked returns the last seq the overlord acked (0: none).
func (p *Replicator) Acked() (int64, error) {
	var seq int64
	err := p.db.QueryRow(`SELECT last_acked_seq FROM repl_cursor WHERE stream = 'ledger'`).Scan(&seq)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return seq, err
}

func (p *Replicator) setAcked(seq int64) error {
	_, err := p.db.Exec(`INSERT INTO repl_cursor(stream, last_acked_seq) VALUES ('ledger', ?)
ON CONFLICT(stream) DO UPDATE SET last_acked_seq = excluded.last_acked_seq`, seq)
	return err
}

// Withhold returns e as it may leave the node: a secret event loses its payload (header and payload_hash stay).
func Withhold(e ledger.Event) ledger.Event {
	if e.Sensitivity == ledger.SensitivitySecret {
		e.Payload = nil
	}
	return e
}

// fitBatch withholds secret payloads and keeps the leading events that fit one message: MaxBatchBytes of
// JSON (always one). cut: some were left out.
func fitBatch(evs []ledger.Event) (fit []ledger.Event, cut bool) {
	size := 0
	for i := range evs {
		evs[i] = Withhold(evs[i])
		raw, _ := json.Marshal(evs[i])
		if size += len(raw); i > 0 && size > MaxBatchBytes {
			return evs[:i], true
		}
	}
	return evs, false
}

// nextBatch builds the batch after acked: at most MaxBatchEvents events and MaxBatchBytes of JSON (always one).
func (p *Replicator) nextBatch(acked int64) (LedgerBatch, error) {
	evs, err := p.Ledger.Read(acked+1, MaxBatchEvents)
	fit, _ := fitBatch(evs)
	return LedgerBatch{FromSeq: acked + 1, Events: fit}, err
}

// CatchUp asks the overlord for this ledger's own events after its head and re-applies them as they were
// written (ledger.Writer.Reapply), so a minion restored from an older backup continues its chain where the
// overlord has it. It runs when a link session opens, before the Replicator pushes, and returns how many
// events it took back (0: the overlord has none past this head). It refuses, writing nothing, when this
// machine already wrote past its backup (its chain and the overlord's copy differ) or a fetched event does
// not check; it never rewrites an event. The cursor moves to the new head: the overlord holds those events.
func (p *Replicator) CatchUp(ctx context.Context) (int, error) {
	ra, ok := p.Ledger.(Reapplier)
	if !ok {
		return 0, nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	timeout, n := p.Timeout, 0
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	for {
		if err := ctx.Err(); err != nil {
			return n, err
		}
		head, hash := ra.Head()
		l := p.Link()
		if l == nil {
			return n, errors.New("fleetd: ledger catch-up: link down")
		}
		rep, err := l.Request(KindLedgerFetch, p.NodeID, LedgerFetch{FromSeq: head + 1}, timeout)
		if err != nil {
			return n, fmt.Errorf("fleetd: ledger catch-up: ask the overlord for this machine's events from seq %d: %w",
				head+1, err)
		}
		var r LedgerFetchReply
		if rep.Kind != KindLedgerFetchReply || json.Unmarshal(rep.Payload, &r) != nil {
			return n, fmt.Errorf("fleetd: ledger catch-up: bad %s reply", rep.Kind)
		}
		if len(r.Events) == 0 {
			break
		}
		first, last := r.Events[0], r.Events[len(r.Events)-1].Seq
		if first.NodeID != ra.NodeID() {
			return n, fmt.Errorf("fleetd: ledger catch-up: the overlord's copy is of ledger %q, this machine's ledger is %q; "+
				"nothing was written", first.NodeID, ra.NodeID())
		}
		if first.Seq == head+1 && first.PrevHash != hash {
			return n, fmt.Errorf("fleetd: ledger catch-up: this machine already wrote seq %d after it was restored, and it is "+
				"not the overlord's seq %d, so the overlord's seq %d to %d cannot follow it. Nothing was rewritten; "+
				"those events stay only on the overlord", head, head, head+1, last)
		}
		if err := ra.Reapply(ctx, r.Events); err != nil {
			return n, fmt.Errorf("fleetd: ledger catch-up: the overlord's copy of seq %d to %d: %w", first.Seq, last, err)
		}
		n += len(r.Events)
		if !r.More {
			break
		}
	}
	if n > 0 {
		head, _ := ra.Head()
		if acked, err := p.Acked(); err != nil || acked >= head {
			return n, err
		}
		return n, p.setAcked(head)
	}
	return n, nil
}

// Push sends every event after the acked seq and returns how many the overlord acked. It stops at the
// first failed request or when the overlord makes no progress (a refused event). A gap ack behind the cursor
// rewinds it once per Push.
func (p *Replicator) Push(ctx context.Context) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	acked, err := p.Acked()
	timeout, sent, rewound := p.Timeout, 0, false
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	for err == nil && ctx.Err() == nil {
		b, err := p.nextBatch(acked)
		if err != nil || len(b.Events) == 0 {
			return sent, err
		}
		l := p.Link()
		if l == nil {
			return sent, errors.New("fleetd: ledger push: link down")
		}
		rep, err := l.Request(KindLedgerBatch, p.NodeID, b, timeout)
		if err != nil {
			return sent, fmt.Errorf("fleetd: ledger push from seq %d: %w", b.FromSeq, err)
		}
		var ack LedgerAck
		if rep.Kind != KindLedgerAck || json.Unmarshal(rep.Payload, &ack) != nil {
			return sent, fmt.Errorf("fleetd: ledger push: bad %s reply", rep.Kind)
		}
		if ack.Reason == AckReasonGap {
			if rewound || ack.AckedSeq < 0 || ack.AckedSeq >= acked {
				return sent, fmt.Errorf("fleetd: ledger push: overlord head %d does not explain a gap at seq %d",
					ack.AckedSeq, b.FromSeq)
			}
			// The overlord was restored to an older head: resend from there (its duplicate check makes it safe).
			if err := p.setAcked(ack.AckedSeq); err != nil {
				return sent, err
			}
			acked, rewound = ack.AckedSeq, true
			continue
		}
		if last := b.Events[len(b.Events)-1].Seq; ack.AckedSeq > last {
			// CatchUp takes these back when the session opens; it could not (it says why in the log).
			return sent, fmt.Errorf("fleetd: ledger push: overlord already holds seq %d, past this ledger's seq %d "+
				"(was this machine restored from an older backup? see the ledger catch-up message)", ack.AckedSeq, last)
		}
		if ack.AckedSeq <= acked {
			return sent, fmt.Errorf("fleetd: ledger push: overlord refused seq %d", acked+1)
		}
		if err := p.setAcked(ack.AckedSeq); err != nil {
			return sent, err
		}
		sent, acked = sent+int(ack.AckedSeq-acked), ack.AckedSeq
	}
	if err == nil {
		err = ctx.Err()
	}
	return sent, err
}

// Run pushes now, then on every kick or every interval, and after a failure waits Backoff, until ctx is done.
func (p *Replicator) Run(ctx context.Context, every time.Duration, kick <-chan struct{}) {
	for {
		wait := every
		if _, err := p.Push(ctx); err != nil {
			wait = p.Backoff
			if wait <= 0 {
				wait = 2 * time.Second
			}
		}
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-kick:
		case <-t.C:
		}
		t.Stop()
	}
}
