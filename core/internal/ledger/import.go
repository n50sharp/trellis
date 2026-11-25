package ledger

// e2e009 S4 (docs/spec/03-architecture.md K8): events replicated from another node (ledger.batch on the
// overlord) keep the origin's node_id, seq, event_id, ts and hash. They are not part of this node's chain,
// so they live in their own table keyed by (node_id, seq) and are served by ImportedEvents.

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

const importedCols = `node_id, seq, event_id, ts, agent_id, session_id, turn_id, kind, principal, sensitivity,
  key_id, payload_ct, blob_ref, payload_hash, prev_hash, hash`

// Import stores events from other nodes as imported (imported = 1), idempotently by (node_id, seq).
// A withheld secret event has no payload; only its header and payload_hash are kept.
func (w *Writer) Import(ctx context.Context, events []Event) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return errors.New("ledger: writer is closed")
	}
	tx, err := w.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("ledger: import: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, e := range events {
		if e.NodeID == "" || e.NodeID == w.nodeID {
			return fmt.Errorf("ledger: import seq %d: node_id %q is not another node", e.Seq, e.NodeID)
		}
		var ct any
		if e.Payload != nil {
			ct = e.Payload
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO imported_events (`+importedCols+`)
VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, e.NodeID, e.Seq, e.EventID, e.TS, toNullString(e.AgentID),
			toNullString(e.SessionID), toNullString(e.TurnID), e.Kind, e.Principal, e.Sensitivity,
			toNullString(e.KeyID), ct, toNullString(e.BlobRef), e.PayloadHash, e.PrevHash, e.Hash); err != nil {
			return fmt.Errorf("ledger: import seq %d: %w", e.Seq, err)
		}
	}
	return tx.Commit()
}

// ImportedEvents returns up to limit imported events with seq >= fromSeq, ordered by node_id then seq;
// node limits it to one origin node ("": all). Each has Imported = 1.
func (w *Writer) ImportedEvents(node string, fromSeq int64, limit int) ([]Event, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return nil, errors.New("ledger: writer is closed")
	}
	rows, err := w.db.Query(`SELECT `+importedCols+` FROM imported_events
WHERE seq >= ? AND (? = '' OR node_id = ?) ORDER BY node_id, seq LIMIT ?`, fromSeq, node, node, limit)
	if err != nil {
		return nil, fmt.Errorf("ledger: imported read: %w", err)
	}
	defer rows.Close()
	var out []Event
	for rows.Next() {
		var e Event
		var ag, se, tu, ky, br *string
		if err := rows.Scan(&e.NodeID, &e.Seq, &e.EventID, &e.TS, &ag, &se, &tu, &e.Kind, &e.Principal,
			&e.Sensitivity, &ky, &e.Payload, &br, &e.PayloadHash, &e.PrevHash, &e.Hash); err != nil {
			return nil, fmt.Errorf("ledger: imported scan: %w", err)
		}
		for p, v := range map[*string]*string{&e.AgentID: ag, &e.SessionID: se, &e.TurnID: tu, &e.KeyID: ky, &e.BlobRef: br} {
			if v != nil {
				*p = *v
			}
		}
		e.Imported = 1
		out = append(out, e)
	}
	return out, rows.Err()
}

// ImportedHead returns the newest imported event of node (seq 0: none), to reseed the overlord's chain
// head after a restart.
func (w *Writer) ImportedHead(node string) (seq int64, hash, ts string, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return 0, "", "", errors.New("ledger: writer is closed")
	}
	err = w.db.QueryRow(`SELECT seq, hash, ts FROM imported_events WHERE node_id = ? ORDER BY seq DESC LIMIT 1`,
		node).Scan(&seq, &hash, &ts)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return
}

// NodeID returns this writer's own node id.
func (w *Writer) NodeID() string { return w.nodeID }

// Path returns the ledger.db path.
func (w *Writer) Path() string { return w.path }
