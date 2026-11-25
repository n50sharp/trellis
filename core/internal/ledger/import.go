package ledger

// e2e009 S4 (docs/spec/03-architecture.md K8): events replicated from another node (ledger.batch on the
// overlord) keep the origin's seq, event_id, ts and hash. They are not part of this node's chain, so they
// live in their own table keyed by (origin, seq) and are served by ImportedEvents and ImportedSince.
//
// The origin is the authenticated fleet id of the sender, not the event's own node_id: every core opens
// its ledger with the trellisd serve default node id ("n-local") unless --node-id is given, so the ledger
// node id names no node. The event's own node_id is kept as ledger_node_id (it is part of the hash).

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

const importedCols = `node_id, seq, event_id, ts, agent_id, session_id, turn_id, kind, principal, sensitivity,
  key_id, payload_ct, blob_ref, payload_hash, prev_hash, hash`

// importedMigrate adds ledger_node_id to an imported_events table made before it existed.
const importedMigrate = `ALTER TABLE imported_events ADD COLUMN ledger_node_id TEXT NOT NULL DEFAULT ''`

func migrateImported(db *sql.DB) error {
	if _, err := db.Exec(importedMigrate); err != nil && !strings.Contains(err.Error(), "duplicate column") {
		return err
	}
	return nil
}

// ImportedEvent is an imported event with its arrival position on this node (import_seq, increasing in
// the order events were stored, across all origins).
type ImportedEvent struct {
	Event
	ImportSeq int64
}

// Import stores events replicated from origin (the sender's fleet node id) as imported (imported = 1),
// idempotently by (origin, seq). A withheld secret event has no payload; only its header and payload_hash
// are kept.
func (w *Writer) Import(ctx context.Context, origin string, events []Event) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return errors.New("ledger: writer is closed")
	}
	if origin == "" {
		return errors.New("ledger: import: origin node id is empty")
	}
	tx, err := w.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("ledger: import: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, e := range events {
		var ct any
		if e.Payload != nil {
			ct = e.Payload
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO imported_events (`+importedCols+`, ledger_node_id)
VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, origin, e.Seq, e.EventID, e.TS, toNullString(e.AgentID),
			toNullString(e.SessionID), toNullString(e.TurnID), e.Kind, e.Principal, e.Sensitivity,
			toNullString(e.KeyID), ct, toNullString(e.BlobRef), e.PayloadHash, e.PrevHash, e.Hash, e.NodeID); err != nil {
			return fmt.Errorf("ledger: import seq %d: %w", e.Seq, err)
		}
	}
	return tx.Commit()
}

func scanImported(rows *sql.Rows) ([]ImportedEvent, error) {
	defer rows.Close()
	var out []ImportedEvent
	for rows.Next() {
		var ie ImportedEvent
		e := &ie.Event
		var ag, se, tu, ky, br *string
		if err := rows.Scan(&ie.ImportSeq, &e.NodeID, &e.Seq, &e.EventID, &e.TS, &ag, &se, &tu, &e.Kind, &e.Principal,
			&e.Sensitivity, &ky, &e.Payload, &br, &e.PayloadHash, &e.PrevHash, &e.Hash); err != nil {
			return nil, fmt.Errorf("ledger: imported scan: %w", err)
		}
		for p, v := range map[*string]*string{&e.AgentID: ag, &e.SessionID: se, &e.TurnID: tu, &e.KeyID: ky, &e.BlobRef: br} {
			if v != nil {
				*p = *v
			}
		}
		e.Imported = 1
		out = append(out, ie)
	}
	return out, rows.Err()
}

// ImportedEvents returns up to limit imported events with seq >= fromSeq, ordered by origin then seq;
// node limits it to one origin ("": all). Each has Imported = 1 and NodeID = its origin.
func (w *Writer) ImportedEvents(node string, fromSeq int64, limit int) ([]Event, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return nil, errors.New("ledger: writer is closed")
	}
	rows, err := w.db.Query(`SELECT rowid, `+importedCols+` FROM imported_events
WHERE seq >= ? AND (? = '' OR node_id = ?) ORDER BY node_id, seq LIMIT ?`, fromSeq, node, node, limit)
	if err != nil {
		return nil, fmt.Errorf("ledger: imported read: %w", err)
	}
	ies, err := scanImported(rows)
	out := make([]Event, 0, len(ies))
	for _, ie := range ies {
		out = append(out, ie.Event)
	}
	return out, err
}

// ImportedSince returns up to limit imported events with import_seq >= fromImportSeq in arrival order,
// of one origin (node) or all (""). A reader that keeps the last import_seq it saw misses none.
func (w *Writer) ImportedSince(node string, fromImportSeq int64, limit int) ([]ImportedEvent, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return nil, errors.New("ledger: writer is closed")
	}
	rows, err := w.db.Query(`SELECT rowid, `+importedCols+` FROM imported_events
WHERE rowid >= ? AND (? = '' OR node_id = ?) ORDER BY rowid LIMIT ?`, fromImportSeq, node, node, limit)
	if err != nil {
		return nil, fmt.Errorf("ledger: imported read: %w", err)
	}
	return scanImported(rows)
}

// ImportedHead returns the newest imported event of origin node (seq 0: none), to reseed the overlord's
// chain head after a restart; ledgerNode is the node_id the origin's events carry.
func (w *Writer) ImportedHead(node string) (seq int64, hash, ts, ledgerNode string, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return 0, "", "", "", errors.New("ledger: writer is closed")
	}
	err = w.db.QueryRow(`SELECT seq, hash, ts, ledger_node_id FROM imported_events WHERE node_id = ? ORDER BY seq DESC LIMIT 1`,
		node).Scan(&seq, &hash, &ts, &ledgerNode)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return
}

// NodeID returns this writer's own node id.
func (w *Writer) NodeID() string { return w.nodeID }

// Path returns the ledger.db path.
func (w *Writer) Path() string { return w.path }
