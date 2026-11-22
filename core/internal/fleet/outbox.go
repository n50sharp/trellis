package fleet

// Offline outbox (specs/006-m2-the-fleet design decision 6, docs/spec/03-architecture.md
// section 8.5, story E12-S08): sealed outgoing envelopes are queued in <state>/fleet.db with a
// monotonically increasing seq, drained in seq order, and removed only once publish returned
// nil (the JetStream ack). Drain stops at the first error and resumes from that row next time.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sync"

	"trellis.dev/core/internal/envelope"
)

// OutboxEntry is one queued message.
type OutboxEntry struct {
	Seq     int64
	Subject string
	MsgID   string
	Data    []byte // the sealed envelope JSON, published as is
}

// Envelope decodes the queued envelope.
func (e OutboxEntry) Envelope() (envelope.Envelope, error) {
	var env envelope.Envelope
	err := json.Unmarshal(e.Data, &env)
	return env, err
}

// Outbox is the durable queue of outgoing envelopes.
type Outbox struct {
	db      *sql.DB
	drainMu sync.Mutex
}

// OpenOutbox opens the outbox in <stateDir>/fleet.db.
func OpenOutbox(stateDir string) (*Outbox, error) {
	db, err := openDB(stateDir)
	if err != nil {
		return nil, err
	}
	return &Outbox{db: db}, nil
}

// Enqueue stores a sealed envelope for subject and returns its outbox seq.
func (o *Outbox) Enqueue(subject string, env envelope.Envelope) (int64, error) {
	if env.Sig == "" {
		return 0, errors.New("fleet: outbox: envelope is not sealed")
	}
	if subject == "" || env.MsgID == "" {
		return 0, errors.New("fleet: outbox: subject and msg_id are required")
	}
	data, err := json.Marshal(env)
	if err != nil {
		return 0, err
	}
	res, err := o.db.Exec(`INSERT INTO fleet_outbox(subject, msg_id, envelope) VALUES (?, ?, ?)`, subject, env.MsgID, data)
	if err != nil {
		return 0, fmt.Errorf("fleet: outbox enqueue: %w", err)
	}
	return res.LastInsertId()
}

// Depth returns the number of queued messages.
func (o *Outbox) Depth() (int, error) {
	var n int
	err := o.db.QueryRow(`SELECT COUNT(*) FROM fleet_outbox`).Scan(&n)
	return n, err
}

// Drain publishes queued messages in seq order, deleting each only after publish returns nil.
// It returns how many it sent and the first publish or context error. Messages enqueued while
// Drain runs are sent in the same pass. Only one Drain runs at a time.
func (o *Outbox) Drain(ctx context.Context, publish func(OutboxEntry) error) (int, error) {
	o.drainMu.Lock()
	defer o.drainMu.Unlock()
	sent := 0
	for {
		if err := ctx.Err(); err != nil {
			return sent, err
		}
		var e OutboxEntry
		err := o.db.QueryRowContext(ctx, `SELECT seq, subject, msg_id, envelope FROM fleet_outbox ORDER BY seq LIMIT 1`).
			Scan(&e.Seq, &e.Subject, &e.MsgID, &e.Data)
		if errors.Is(err, sql.ErrNoRows) {
			return sent, nil
		}
		if err != nil {
			return sent, fmt.Errorf("fleet: outbox read: %w", err)
		}
		if err := publish(e); err != nil {
			return sent, fmt.Errorf("fleet: outbox seq %d: %w", e.Seq, err)
		}
		if _, err := o.db.Exec(`DELETE FROM fleet_outbox WHERE seq = ?`, e.Seq); err != nil {
			return sent, fmt.Errorf("fleet: outbox delete seq %d: %w", e.Seq, err)
		}
		sent++
	}
}

// Close closes the database.
func (o *Outbox) Close() error { return o.db.Close() }

// Queue seals kind for the link's own subject and enqueues it in ob.
func (l *Link) Queue(ob *Outbox, kind string, payload any) (int64, error) {
	subject, err := l.kinds.SubjectFor(kind, l.cfg.NodeID)
	if err != nil {
		return 0, err
	}
	env, err := l.Seal(kind, payload, "")
	if err != nil {
		return 0, err
	}
	return ob.Enqueue(subject, env)
}

// DrainOutbox drains ob through the link's Transport (Nats-Msg-Id = msg_id).
func (l *Link) DrainOutbox(ctx context.Context, ob *Outbox) (int, error) {
	return ob.Drain(ctx, func(e OutboxEntry) error {
		return l.cfg.Transport.Publish(e.Subject, e.Data, e.MsgID)
	})
}
