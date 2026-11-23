package fleetd

// T098 (specs/009-missions/tasks.md sprint 9 wave 1, story E13-S01; docs/spec/05-design.md section 4 rows
// ledger.batch and ledger.ack, section 3.1 repl_cursor; architecture 6.2): the minion pushes its ledger to
// the overlord. Events after the last acked seq go in batches of at most 256 events or 1 MiB; a secret
// event travels as its header plus payload_hash only (the payload never leaves the node); a failed push is
// retried after the outbox backoff; the acked seq is kept in repl_cursor of the node's ledger.db.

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
	KindLedgerBatch = "ledger.batch"
	KindLedgerAck   = "ledger.ack"
	MaxBatchEvents  = 256
	MaxBatchBytes   = 1 << 20
	replStream      = "ledger"
)

// LedgerBatch is the ledger.batch payload; LedgerAck the ledger.ack payload.
type LedgerBatch struct {
	FromSeq int64          `json:"from_seq"`
	Events  []ledger.Event `json:"events"`
}

// LedgerAck is the ledger.ack payload: the highest contiguous seq the overlord accepted.
type LedgerAck struct {
	AckedSeq int64 `json:"acked_seq"`
}

// LedgerReader reads ledger events from a seq (ledger.Writer).
type LedgerReader interface {
	Read(fromSeq int64, limit int) ([]ledger.Event, error)
}

// Replicator pushes one minion's ledger to the overlord.
type Replicator struct {
	Link    func() *fleet.Link // the current link (nil while down)
	NodeID  string             // own fleet node id
	Ledger  LedgerReader
	Timeout time.Duration // per batch request; default 10 s
	Backoff time.Duration // wait after a failed push; default 2 s (the reconnect/outbox backoff)

	db *sql.DB
	mu sync.Mutex
}

// OpenReplicator opens the replication cursor in the ledger database at ledgerPath.
func OpenReplicator(ledgerPath, nodeID string, led LedgerReader, link func() *fleet.Link) (*Replicator, error) {
	db, err := sql.Open("sqlite", ledgerPath)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS repl_cursor (stream TEXT PRIMARY KEY, last_acked_seq INTEGER);`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("fleetd: repl cursor: %w", err)
	}
	return &Replicator{Link: link, NodeID: nodeID, Ledger: led, db: db}, nil
}

// Close closes the cursor database.
func (p *Replicator) Close() error { return p.db.Close() }

// Acked returns the last seq the overlord acked (0: none).
func (p *Replicator) Acked() (int64, error) {
	var seq int64
	err := p.db.QueryRow(`SELECT last_acked_seq FROM repl_cursor WHERE stream = ?`, replStream).Scan(&seq)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return seq, err
}

func (p *Replicator) setAcked(seq int64) error {
	_, err := p.db.Exec(`INSERT INTO repl_cursor(stream, last_acked_seq) VALUES (?, ?)
ON CONFLICT(stream) DO UPDATE SET last_acked_seq = excluded.last_acked_seq`, replStream, seq)
	return err
}

// Withhold returns e as it may leave the node: a secret event loses its payload (header and payload_hash stay).
func Withhold(e ledger.Event) ledger.Event {
	if e.Sensitivity == ledger.SensitivitySecret {
		e.Payload = nil
	}
	return e
}

// nextBatch builds the batch after acked: at most MaxBatchEvents events and MaxBatchBytes of JSON (always one).
func (p *Replicator) nextBatch(acked int64) (LedgerBatch, error) {
	evs, err := p.Ledger.Read(acked+1, MaxBatchEvents)
	if err != nil {
		return LedgerBatch{}, err
	}
	b := LedgerBatch{FromSeq: acked + 1}
	size := 0
	for _, e := range evs {
		e = Withhold(e)
		raw, err := json.Marshal(e)
		if err != nil {
			return LedgerBatch{}, err
		}
		if size += len(raw); len(b.Events) > 0 && size > MaxBatchBytes {
			break
		}
		b.Events = append(b.Events, e)
	}
	return b, nil
}

// Push sends every event after the acked seq and returns how many the overlord acked. It stops at the
// first failed request or when the overlord makes no progress (a refused event).
func (p *Replicator) Push(ctx context.Context) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	acked, err := p.Acked()
	if err != nil {
		return 0, err
	}
	timeout := p.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	sent := 0
	for ctx.Err() == nil {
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
			return sent, fmt.Errorf("fleetd: ledger push: bad reply %q", rep.Kind)
		}
		last := b.Events[len(b.Events)-1].Seq
		switch {
		case ack.AckedSeq > last:
			return sent, fmt.Errorf("fleetd: ledger push: ack %d past the batch end %d", ack.AckedSeq, last)
		case ack.AckedSeq <= acked:
			return sent, fmt.Errorf("fleetd: ledger push: overlord refused seq %d (acked %d)", acked+1, ack.AckedSeq)
		}
		if err := p.setAcked(ack.AckedSeq); err != nil {
			return sent, err
		}
		sent += int(ack.AckedSeq - acked)
		acked = ack.AckedSeq
	}
	return sent, ctx.Err()
}

// Run pushes now, then on every kick or every interval, and after a failure waits Backoff, until ctx is done.
func (p *Replicator) Run(ctx context.Context, every time.Duration, kick <-chan struct{}) {
	backoff := p.Backoff
	if backoff <= 0 {
		backoff = 2 * time.Second
	}
	for {
		wait := every
		if _, err := p.Push(ctx); err != nil {
			wait = backoff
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
