package ledger

// bk1d (docs/v1.3.2/bk0-backup-all-machines.md Evidence 13 and restore order step 7; docs/spec/05-design.md
// section 3.1 hash rule): a minion restored from an older backup takes back the events it wrote after that
// backup from the overlord's copy, before it writes new ones, so its chain continues where the overlord has it.
// Append cannot do this (it assigns its own seq, event_id, ts and hash), so Reapply inserts each event as it
// is, after checking it is the exact next link of this ledger's own chain. It stays append-only: it never
// rewrites or deletes a row, and refuses anything that does not follow the head.

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"
)

// ErrReapplyRefused wraps every refusal of Reapply; nothing of the batch was written.
var ErrReapplyRefused = errors.New("ledger: re-apply refused")

// emptyPayloadHash is the payload_hash of an empty payload (it travels as no payload_ct in JSON).
var emptyPayloadHash = sha256Prefixed([]byte{})

// Reapply appends events this ledger wrote before it was restored from an older backup, as another node
// kept them: seq, event_id, ts, prev_hash and hash stay as they are. In one transaction each event must be
// the next link of this chain (seq = head+1, prev_hash = head hash), carry this ledger's node id, not be
// imported, have a payload that matches payload_hash (or a blob_ref) and a hash that recomputes. All or
// nothing: on any refusal (ErrReapplyRefused) no event is written and Head does not move.
func (w *Writer) Reapply(ctx context.Context, events []Event) error {
	if len(events) == 0 {
		return nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return errors.New("ledger: writer is closed")
	}

	seq, hash := w.headSeq, w.headHash
	evs := make([]Event, len(events))
	indexed := make([]indexedEvent, len(events))
	for i, ev := range events {
		if ev.BlobRef == "" && ev.Payload == nil && ev.PayloadHash == emptyPayloadHash {
			ev.Payload = []byte{} // an empty payload loses its payload_ct on the wire
		}
		if reason := reapplyProblem(ev, w.nodeID, seq, hash); reason != "" {
			return fmt.Errorf("%w: %s; nothing was written", ErrReapplyRefused, reason)
		}
		at, err := time.Parse(time.RFC3339Nano, ev.TS)
		if err != nil {
			return fmt.Errorf("%w: seq %d: ts %q is not a time; nothing was written", ErrReapplyRefused, ev.Seq, ev.TS)
		}
		evs[i] = ev
		indexed[i] = indexedEvent{seq: ev.Seq, tsNs: at.UnixNano(), kind: ev.Kind, principal: ev.Principal,
			agentID: ev.AgentID, sessionID: ev.SessionID}
		seq, hash = ev.Seq, ev.Hash
	}

	tx, err := w.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("ledger: re-apply: begin tx: %w", err)
	}
	defer func() {
		if tx != nil {
			_ = tx.Rollback()
		}
	}()
	for _, ev := range evs {
		var payloadCT any
		if ev.BlobRef == "" {
			payloadCT = ev.Payload
		}
		if _, err := tx.ExecContext(ctx, insertEventSQL, ev.Seq, ev.EventID, ev.NodeID, ev.TS,
			toNullString(ev.AgentID), toNullString(ev.SessionID), toNullString(ev.TurnID), ev.Kind, ev.Principal,
			ev.Sensitivity, toNullString(ev.KeyID), payloadCT, toNullString(ev.BlobRef), ev.PayloadHash, ev.PrevHash,
			ev.Hash, 0); err != nil {
			return fmt.Errorf("%w: insert seq %d: %v; nothing was written", ErrReapplyRefused, ev.Seq, err)
		}
	}
	if seq <= math.MaxInt32 {
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", seq)); err != nil {
			return fmt.Errorf("ledger: re-apply: update head pragma: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("ledger: re-apply: commit: %w", err)
	}
	tx = nil

	prevSeq, prevHash := w.headSeq, w.headHash
	w.headSeq, w.headHash = seq, hash
	w.appendIndexLocked(indexed, prevSeq, prevHash)
	return nil
}

// reapplyProblem says, in plain words, why ev cannot be the next event of the ledger of node whose head is
// (seq, hash); "" when it can.
func reapplyProblem(ev Event, node string, seq int64, hash string) string {
	switch {
	case ev.Seq != seq+1:
		return fmt.Sprintf("seq %d does not follow this ledger's last seq %d", ev.Seq, seq)
	case ev.PrevHash != hash:
		return fmt.Sprintf("seq %d does not follow this ledger's seq %d (its prev_hash is not that event's hash)", ev.Seq, seq)
	case ev.NodeID != node:
		return fmt.Sprintf("seq %d has node_id %q, this ledger is %q", ev.Seq, ev.NodeID, node)
	case ev.Imported != 0:
		return fmt.Sprintf("seq %d is an imported event, not one this ledger wrote", ev.Seq)
	case ev.Kind == "" || !validSensitivity(ev.Sensitivity) || !validHashFormat(ev.Hash):
		return fmt.Sprintf("seq %d has no kind, a bad sensitivity or a bad hash", ev.Seq)
	case ev.Sensitivity == SensitivitySecret && ev.Payload == nil && ev.BlobRef == "" && hashProblem(ev) == "":
		// OPEN 1 (bk1d card default): re-apply without payload only if Verify still holds; it does not.
		return fmt.Sprintf("seq %d is a secret event: its payload never left this machine, so the Overlord holds only "+
			"its header. Its hash checks, but a row without its payload fails this ledger's own check "+
			"(Verify: both payload_ct and blob_ref are null)", ev.Seq)
	}
	if reason := rowProblem(ev); reason != "" {
		return fmt.Sprintf("seq %d was changed: %s", ev.Seq, reason)
	}
	return ""
}

// ImportedOriginal returns up to limit (<= 0: all) imported events of origin (a sender's fleet id) with
// seq >= fromSeq in seq order, as that sender's ledger wrote them: node_id is its ledger node id and imported
// is 0, so their hash recomputes and the sender can Reapply them. A withheld secret event has no payload.
func (w *Writer) ImportedOriginal(origin string, fromSeq int64, limit int) ([]Event, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return nil, errors.New("ledger: writer is closed")
	}
	if origin == "" {
		return nil, errors.New("ledger: imported original: origin node id is empty")
	}
	if limit <= 0 {
		limit = -1
	}
	rows, err := w.db.Query(`SELECT seq, event_id, ledger_node_id, ts, agent_id, session_id, turn_id, kind, principal,
sensitivity, key_id, payload_ct, blob_ref, payload_hash, prev_hash, hash, 0 FROM imported_events
WHERE node_id = ? AND seq >= ? ORDER BY seq LIMIT ?`, origin, fromSeq, limit)
	if err != nil {
		return nil, fmt.Errorf("ledger: imported original: %w", err)
	}
	defer rows.Close()
	return scanEventRows(rows)
}
