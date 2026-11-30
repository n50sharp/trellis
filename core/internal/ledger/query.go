// Query engine and rebuildable filter index for the core ledger.
//
// Specification references:
//   - docs/spec/01-prd.md story E22-S02 (audit view and export, filter by actor, type, time)
//   - docs/spec/03-architecture.md ADR-004 (append-only ledger, rebuildable indexes)
//   - docs/spec/05-design.md section 1 (caps, RFC 3339 UTC time) and section 2.2 (ledger.query)
package ledger

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// DefaultMaxQueryLimit is the default and maximum page size for Writer.Query
// (docs/spec/05-design.md section 1: "limit at most 500").
const DefaultMaxQueryLimit = 500

// QueryFilter selects ledger events in ascending seq order.
// Since and Until are inclusive bounds compared against event timestamps parsed as RFC 3339 / RFC 3339Nano.
type QueryFilter struct {
	Actor     string     // matches events.principal
	Types     []string   // matches events.kind (any of)
	AgentID   string     // matches events.agent_id
	SessionID string     // matches events.session_id
	Since     *time.Time // inclusive lower bound on event timestamp
	Until     *time.Time // inclusive upper bound on event timestamp
	AfterSeq  int64      // return events with seq > AfterSeq
	Limit     int        // max events per page (<= 0 or > DefaultMaxQueryLimit defaults to DefaultMaxQueryLimit)
	EventIDs  []string   // optional exact event_id match

	// AgentIDs and PrincipalOrAgent support normalized agent identity matching
	// in API handlers while keeping index-backed queries.
	AgentIDs         []string
	PrincipalOrAgent []string
}

// QueryResult holds one page of events ordered ascending by seq.
type QueryResult struct {
	Events       []Event
	NextAfterSeq int64
	HasMore      bool
}

// QueryPlan describes the SQLite query plan used for a QueryFilter (for testing index use).
type QueryPlan struct {
	UsesIndex bool
	Details   []string
}

type indexedEvent struct {
	seq       int64
	tsNs      int64
	kind      string
	principal string
	agentID   string
	sessionID string
}

const indexSchemaDDL = `
CREATE TABLE IF NOT EXISTS index_meta (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  node_id   TEXT NOT NULL,
  head_seq  INTEGER NOT NULL,
  head_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS event_index (
  seq        INTEGER PRIMARY KEY,
  ts_ns      INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  principal  TEXT NOT NULL,
  agent_id   TEXT NOT NULL,
  session_id TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_event_kind_seq       ON event_index (kind, seq);
CREATE INDEX IF NOT EXISTS idx_event_principal_seq  ON event_index (principal, seq);
CREATE INDEX IF NOT EXISTS idx_event_ts_seq         ON event_index (ts_ns, seq);
CREATE INDEX IF NOT EXISTS idx_event_agent_seq      ON event_index (agent_id, seq);
CREATE INDEX IF NOT EXISTS idx_event_session_seq    ON event_index (session_id, seq);
CREATE INDEX IF NOT EXISTS idx_event_kind_princ_seq ON event_index (kind, principal, seq);
`

func indexPathFor(ledgerPath string) string {
	if ledgerPath == "" || ledgerPath == ":memory:" || strings.HasPrefix(ledgerPath, "file::memory:") {
		return ":memory:"
	}
	return filepath.Clean(ledgerPath) + ".index.db"
}

// IndexPath returns the filesystem path of the sidecar audit filter index.
func (w *Writer) IndexPath() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.idxPath
}

func (w *Writer) closeIndexLocked() error {
	if w.idxDB == nil {
		return nil
	}
	err := w.idxDB.Close()
	w.idxDB = nil
	return err
}

func openIndexDB(idxPath string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", idxPath)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = NORMAL;
		PRAGMA temp_store = MEMORY;
		PRAGMA busy_timeout = 5000;
	`); err != nil {
		_ = db.Close()
		return nil, err
	}
	if _, err := db.Exec(indexSchemaDDL); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func (w *Writer) appendIndexLocked(rows []indexedEvent, prevSeq int64, prevHash string) {
	if len(rows) == 0 || w.idxPath == "" {
		return
	}
	if w.idxPath != ":memory:" {
		if _, err := os.Stat(w.idxPath); err != nil {
			_ = w.closeIndexLocked()
			if prevSeq > 0 {
				return
			}
		}
	}
	if w.idxDB == nil {
		if prevSeq > 0 {
			// Existing ledger without an open index; Query will rebuild cleanly.
			return
		}
		db, err := openIndexDB(w.idxPath)
		if err != nil {
			return
		}
		w.idxDB = db
	}

	var metaNode, metaHash string
	var metaSeq int64
	err := w.idxDB.QueryRow(`SELECT node_id, head_seq, head_hash FROM index_meta WHERE id = 1`).Scan(&metaNode, &metaSeq, &metaHash)
	if errors.Is(err, sql.ErrNoRows) {
		if prevSeq != 0 {
			return
		}
	} else if err != nil || metaNode != w.nodeID || metaSeq != prevSeq || metaHash != prevHash {
		return
	}

	tx, err := w.idxDB.Begin()
	if err != nil {
		return
	}
	stmt, err := tx.Prepare(`INSERT OR REPLACE INTO event_index (seq, ts_ns, kind, principal, agent_id, session_id) VALUES (?, ?, ?, ?, ?, ?)`)
	if err != nil {
		_ = tx.Rollback()
		return
	}
	for _, r := range rows {
		if _, err := stmt.Exec(r.seq, r.tsNs, r.kind, r.principal, r.agentID, r.sessionID); err != nil {
			_ = stmt.Close()
			_ = tx.Rollback()
			return
		}
	}
	_ = stmt.Close()
	if _, err := tx.Exec(`
		INSERT INTO index_meta (id, node_id, head_seq, head_hash) VALUES (1, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET node_id=excluded.node_id, head_seq=excluded.head_seq, head_hash=excluded.head_hash
	`, w.nodeID, w.headSeq, w.headHash); err != nil {
		_ = tx.Rollback()
		return
	}
	_ = tx.Commit()
}

// ensureIndexLocked guarantees w.idxDB exists and matches the current ledger state,
// rebuilding or catching up from events if missing, stale, or corrupt.
func (w *Writer) ensureIndexLocked(ctx context.Context) error {
	if w.idxPath != ":memory:" {
		if _, err := os.Stat(w.idxPath); err != nil {
			if os.IsNotExist(err) {
				_ = w.closeIndexLocked()
			} else {
				return fmt.Errorf("ledger: stat index: %w", err)
			}
		}
	}
	if w.idxDB == nil {
		db, err := openIndexDB(w.idxPath)
		if err != nil {
			if resetErr := w.resetIndexFileLocked(); resetErr != nil {
				return resetErr
			}
			return w.rebuildIndexFromLocked(ctx, 0, true)
		}
		w.idxDB = db
	}

	needsFull, fromSeq, err := w.checkIndexSyncLocked()
	if err != nil {
		if resetErr := w.resetIndexFileLocked(); resetErr != nil {
			return resetErr
		}
		return w.rebuildIndexFromLocked(ctx, 0, true)
	}
	if !needsFull && fromSeq == w.headSeq {
		return nil
	}
	if err := w.rebuildIndexFromLocked(ctx, fromSeq, needsFull); err != nil {
		if resetErr := w.resetIndexFileLocked(); resetErr != nil {
			return resetErr
		}
		return w.rebuildIndexFromLocked(ctx, 0, true)
	}
	return nil
}

func (w *Writer) resetIndexFileLocked() error {
	_ = w.closeIndexLocked()
	if w.idxPath != ":memory:" {
		_ = os.Remove(w.idxPath)
		_ = os.Remove(w.idxPath + "-wal")
		_ = os.Remove(w.idxPath + "-shm")
	}
	db, err := openIndexDB(w.idxPath)
	if err != nil {
		return fmt.Errorf("ledger: recreate index: %w", err)
	}
	w.idxDB = db
	return nil
}

func (w *Writer) checkIndexSyncLocked() (needsFull bool, fromSeq int64, err error) {
	var maxIdxSeq int64
	if err := w.idxDB.QueryRow(`SELECT COALESCE(MAX(seq), 0) FROM event_index`).Scan(&maxIdxSeq); err != nil {
		return true, 0, err
	}

	var metaNode, metaHash string
	var metaSeq int64
	err = w.idxDB.QueryRow(`SELECT node_id, head_seq, head_hash FROM index_meta WHERE id = 1`).Scan(&metaNode, &metaSeq, &metaHash)
	if errors.Is(err, sql.ErrNoRows) {
		if w.headSeq == 0 && maxIdxSeq == 0 {
			return false, 0, nil
		}
		return true, 0, nil
	}
	if err != nil {
		return true, 0, err
	}

	if metaNode != w.nodeID || maxIdxSeq != metaSeq || metaSeq > w.headSeq {
		return true, 0, nil
	}
	if metaSeq == w.headSeq {
		if metaHash != w.headHash {
			return true, 0, nil
		}
		return false, w.headSeq, nil
	}
	// metaSeq < w.headSeq: verify the hash at metaSeq still matches events.
	if metaSeq == 0 {
		if metaHash != GenesisHash(w.nodeID) {
			return true, 0, nil
		}
		return false, 0, nil
	}
	var ledgerHash string
	if err := w.db.QueryRow(`SELECT hash FROM events WHERE seq = ?`, metaSeq).Scan(&ledgerHash); err != nil || ledgerHash != metaHash {
		return true, 0, nil
	}
	return false, metaSeq, nil
}

func (w *Writer) rebuildIndexFromLocked(ctx context.Context, afterSeq int64, clearFirst bool) error {
	tx, err := w.idxDB.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("ledger: begin index rebuild: %w", err)
	}
	defer func() {
		if tx != nil {
			_ = tx.Rollback()
		}
	}()

	if clearFirst {
		if _, err := tx.ExecContext(ctx, `DELETE FROM event_index; DELETE FROM index_meta;`); err != nil {
			return fmt.Errorf("ledger: clear index: %w", err)
		}
		afterSeq = 0
	}

	rows, err := w.db.QueryContext(ctx, `
		SELECT seq, ts, kind, principal, agent_id, session_id
		FROM events
		WHERE seq > ?
		ORDER BY seq ASC
	`, afterSeq)
	if err != nil {
		return fmt.Errorf("ledger: scan events for index: %w", err)
	}
	defer rows.Close()

	stmt, err := tx.PrepareContext(ctx, `INSERT OR REPLACE INTO event_index (seq, ts_ns, kind, principal, agent_id, session_id) VALUES (?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return fmt.Errorf("ledger: prepare index insert: %w", err)
	}
	defer stmt.Close()

	for rows.Next() {
		var (
			seq       int64
			ts        string
			kind      string
			principal string
			agentID   sql.NullString
			sessionID sql.NullString
		)
		if err := rows.Scan(&seq, &ts, &kind, &principal, &agentID, &sessionID); err != nil {
			return fmt.Errorf("ledger: scan event for index: %w", err)
		}
		tsNs, err := parseEventTSNano(ts)
		if err != nil {
			return fmt.Errorf("ledger: parse ts at seq %d: %w", seq, err)
		}
		if _, err := stmt.ExecContext(ctx, seq, tsNs, kind, principal, agentID.String, sessionID.String); err != nil {
			return fmt.Errorf("ledger: insert index seq %d: %w", seq, err)
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("ledger: index rows: %w", err)
	}
	_ = rows.Close()
	_ = stmt.Close()

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO index_meta (id, node_id, head_seq, head_hash) VALUES (1, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET node_id=excluded.node_id, head_seq=excluded.head_seq, head_hash=excluded.head_hash
	`, w.nodeID, w.headSeq, w.headHash); err != nil {
		return fmt.Errorf("ledger: update index meta: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("ledger: commit index rebuild: %w", err)
	}
	tx = nil
	return nil
}

func parseEventTSNano(ts string) (int64, error) {
	t, err := time.Parse(time.RFC3339Nano, ts)
	if err != nil {
		t, err = time.Parse(time.RFC3339, ts)
		if err != nil {
			return 0, err
		}
	}
	return t.UnixNano(), nil
}

func normalizeQueryFilter(f QueryFilter) (QueryFilter, error) {
	if f.Since != nil && f.Until != nil && f.Since.After(*f.Until) {
		return f, errors.New("ledger: since must not be after until")
	}
	if f.AfterSeq < 0 {
		f.AfterSeq = 0
	}
	if f.Limit <= 0 || f.Limit > DefaultMaxQueryLimit {
		f.Limit = DefaultMaxQueryLimit
	}
	return f, nil
}

func buildIndexWhere(f QueryFilter) (string, string, []any) {
	var clauses []string
	var args []any

	if f.AfterSeq > 0 {
		clauses = append(clauses, "seq > ?")
		args = append(args, f.AfterSeq)
	}
	if f.Actor != "" {
		clauses = append(clauses, "principal = ?")
		args = append(args, f.Actor)
	}
	if len(f.Types) == 1 {
		clauses = append(clauses, "kind = ?")
		args = append(args, f.Types[0])
	} else if len(f.Types) > 1 {
		clauses = append(clauses, "kind IN ("+placeholders(len(f.Types))+")")
		for _, k := range f.Types {
			args = append(args, k)
		}
	}
	if f.AgentID != "" {
		clauses = append(clauses, "agent_id = ?")
		args = append(args, f.AgentID)
	} else if len(f.AgentIDs) == 1 {
		clauses = append(clauses, "agent_id = ?")
		args = append(args, f.AgentIDs[0])
	} else if len(f.AgentIDs) > 1 {
		clauses = append(clauses, "agent_id IN ("+placeholders(len(f.AgentIDs))+")")
		for _, id := range f.AgentIDs {
			args = append(args, id)
		}
	}
	if len(f.PrincipalOrAgent) > 0 {
		ph := placeholders(len(f.PrincipalOrAgent))
		clauses = append(clauses, "(agent_id IN ("+ph+") OR principal IN ("+ph+"))")
		for _, id := range f.PrincipalOrAgent {
			args = append(args, id)
		}
		for _, id := range f.PrincipalOrAgent {
			args = append(args, id)
		}
	}
	if f.SessionID != "" {
		clauses = append(clauses, "session_id = ?")
		args = append(args, f.SessionID)
	}
	if f.Since != nil {
		clauses = append(clauses, "ts_ns >= ?")
		args = append(args, f.Since.UnixNano())
	}
	if f.Until != nil {
		clauses = append(clauses, "ts_ns <= ?")
		args = append(args, f.Until.UnixNano())
	}

	indexedBy := ""
	hasEqFilter := f.Actor != "" || len(f.Types) > 0 || f.AgentID != "" || len(f.AgentIDs) > 0 || len(f.PrincipalOrAgent) > 0 || f.SessionID != ""
	if !hasEqFilter && (f.Since != nil || f.Until != nil) {
		indexedBy = "INDEXED BY idx_event_ts_seq"
	}

	if len(clauses) == 0 {
		return "", indexedBy, nil
	}
	return "WHERE " + strings.Join(clauses, " AND "), indexedBy, args
}

func placeholders(n int) string {
	if n <= 0 {
		return ""
	}
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
}

// Query returns events matching f in ascending seq order, paged by AfterSeq + Limit.
func (w *Writer) Query(ctx context.Context, f QueryFilter) (QueryResult, error) {
	nf, err := normalizeQueryFilter(f)
	if err != nil {
		return QueryResult{}, err
	}

	w.mu.Lock()
	defer w.mu.Unlock()

	if w.db == nil {
		return QueryResult{}, errors.New("ledger: writer is closed")
	}
	if len(nf.EventIDs) > 0 {
		return w.queryByEventIDsLocked(ctx, nf)
	}

	if err := w.ensureIndexLocked(ctx); err != nil {
		return QueryResult{}, err
	}

	whereSQL, indexedBy, args := buildIndexWhere(nf)
	querySQL := fmt.Sprintf("SELECT seq FROM event_index %s %s ORDER BY seq ASC LIMIT ?", indexedBy, whereSQL)
	args = append(args, nf.Limit+1)

	rows, err := w.idxDB.QueryContext(ctx, querySQL, args...)
	if err != nil {
		return QueryResult{}, fmt.Errorf("ledger: query index: %w", err)
	}
	defer rows.Close()

	seqs := make([]int64, 0, nf.Limit+1)
	for rows.Next() {
		var seq int64
		if err := rows.Scan(&seq); err != nil {
			return QueryResult{}, fmt.Errorf("ledger: scan index seq: %w", err)
		}
		seqs = append(seqs, seq)
	}
	if err := rows.Err(); err != nil {
		return QueryResult{}, fmt.Errorf("ledger: index rows: %w", err)
	}
	_ = rows.Close()

	hasMore := len(seqs) > nf.Limit
	if hasMore {
		seqs = seqs[:nf.Limit]
	}
	if len(seqs) == 0 {
		return QueryResult{Events: []Event{}}, nil
	}

	evs, err := w.fetchEventsBySeqLocked(ctx, seqs)
	if err != nil {
		return QueryResult{}, err
	}
	var nextSeq int64
	if len(evs) > 0 {
		nextSeq = evs[len(evs)-1].Seq
	}
	return QueryResult{
		Events:       evs,
		NextAfterSeq: nextSeq,
		HasMore:      hasMore,
	}, nil
}

// ExplainQueryPlan reports SQLite's query plan on the audit filter index for f.
func (w *Writer) ExplainQueryPlan(ctx context.Context, f QueryFilter) (QueryPlan, error) {
	nf, err := normalizeQueryFilter(f)
	if err != nil {
		return QueryPlan{}, err
	}

	w.mu.Lock()
	defer w.mu.Unlock()

	if w.db == nil {
		return QueryPlan{}, errors.New("ledger: writer is closed")
	}
	if err := w.ensureIndexLocked(ctx); err != nil {
		return QueryPlan{}, err
	}

	whereSQL, indexedBy, args := buildIndexWhere(nf)
	querySQL := fmt.Sprintf("EXPLAIN QUERY PLAN SELECT seq FROM event_index %s %s ORDER BY seq ASC LIMIT ?", indexedBy, whereSQL)
	args = append(args, nf.Limit+1)

	rows, err := w.idxDB.QueryContext(ctx, querySQL, args...)
	if err != nil {
		return QueryPlan{}, fmt.Errorf("ledger: explain query plan: %w", err)
	}
	defer rows.Close()

	var plan QueryPlan
	usesIdx := false
	fullScan := false
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			return QueryPlan{}, fmt.Errorf("ledger: scan explain plan: %w", err)
		}
		plan.Details = append(plan.Details, detail)
		if strings.Contains(detail, "USING ") {
			usesIdx = true
		}
		if strings.HasPrefix(detail, "SCAN event_index") && !strings.Contains(detail, "USING ") {
			fullScan = true
		}
	}
	if err := rows.Err(); err != nil {
		return QueryPlan{}, err
	}
	plan.UsesIndex = usesIdx && !fullScan
	return plan, nil
}

func (w *Writer) fetchEventsBySeqLocked(ctx context.Context, seqs []int64) ([]Event, error) {
	if len(seqs) == 0 {
		return []Event{}, nil
	}
	args := make([]any, len(seqs))
	for i, s := range seqs {
		args[i] = s
	}
	query := fmt.Sprintf(`
		SELECT seq, event_id, node_id, ts, agent_id, session_id, turn_id,
		       kind, principal, sensitivity, key_id, payload_ct, blob_ref,
		       payload_hash, prev_hash, hash, imported
		FROM events
		WHERE seq IN (%s)
		ORDER BY seq ASC
	`, placeholders(len(seqs)))
	rows, err := w.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("ledger: fetch events by seq: %w", err)
	}
	defer rows.Close()
	return scanEventRows(rows)
}

func (w *Writer) queryByEventIDsLocked(ctx context.Context, f QueryFilter) (QueryResult, error) {
	args := make([]any, 0, len(f.EventIDs)+1)
	for _, id := range f.EventIDs {
		args = append(args, id)
	}
	query := fmt.Sprintf(`
		SELECT seq, event_id, node_id, ts, agent_id, session_id, turn_id,
		       kind, principal, sensitivity, key_id, payload_ct, blob_ref,
		       payload_hash, prev_hash, hash, imported
		FROM events
		WHERE event_id IN (%s)
		ORDER BY seq ASC
	`, placeholders(len(f.EventIDs)))
	rows, err := w.db.QueryContext(ctx, query, args...)
	if err != nil {
		return QueryResult{}, fmt.Errorf("ledger: query event_ids: %w", err)
	}
	defer rows.Close()

	candidates, err := scanEventRows(rows)
	if err != nil {
		return QueryResult{}, err
	}

	out := make([]Event, 0, min(len(candidates), f.Limit))
	hasMore := false
	for _, ev := range candidates {
		if !eventMatchesFilter(ev, f) {
			continue
		}
		if len(out) == f.Limit {
			hasMore = true
			break
		}
		out = append(out, ev)
	}
	var nextSeq int64
	if len(out) > 0 {
		nextSeq = out[len(out)-1].Seq
	}
	return QueryResult{
		Events:       out,
		NextAfterSeq: nextSeq,
		HasMore:      hasMore,
	}, nil
}

func eventMatchesFilter(ev Event, f QueryFilter) bool {
	if f.AfterSeq > 0 && ev.Seq <= f.AfterSeq {
		return false
	}
	if f.Actor != "" && ev.Principal != f.Actor {
		return false
	}
	if len(f.Types) > 0 && !slices.Contains(f.Types, ev.Kind) {
		return false
	}
	if f.AgentID != "" && ev.AgentID != f.AgentID {
		return false
	}
	if len(f.AgentIDs) > 0 && !slices.Contains(f.AgentIDs, ev.AgentID) {
		return false
	}
	if len(f.PrincipalOrAgent) > 0 && !slices.Contains(f.PrincipalOrAgent, ev.AgentID) && !slices.Contains(f.PrincipalOrAgent, ev.Principal) {
		return false
	}
	if f.SessionID != "" && ev.SessionID != f.SessionID {
		return false
	}
	if f.Since != nil || f.Until != nil {
		tsNs, err := parseEventTSNano(ev.TS)
		if err != nil {
			return false
		}
		if f.Since != nil && tsNs < f.Since.UnixNano() {
			return false
		}
		if f.Until != nil && tsNs > f.Until.UnixNano() {
			return false
		}
	}
	return true
}

func scanEventRows(rows *sql.Rows) ([]Event, error) {
	var out []Event
	for rows.Next() {
		var (
			ev        Event
			agentID   sql.NullString
			sessionID sql.NullString
			turnID    sql.NullString
			keyID     sql.NullString
			payloadCT []byte
			blobRef   sql.NullString
		)
		if err := rows.Scan(
			&ev.Seq,
			&ev.EventID,
			&ev.NodeID,
			&ev.TS,
			&agentID,
			&sessionID,
			&turnID,
			&ev.Kind,
			&ev.Principal,
			&ev.Sensitivity,
			&keyID,
			&payloadCT,
			&blobRef,
			&ev.PayloadHash,
			&ev.PrevHash,
			&ev.Hash,
			&ev.Imported,
		); err != nil {
			return nil, fmt.Errorf("ledger: scan event: %w", err)
		}
		ev.AgentID = agentID.String
		ev.SessionID = sessionID.String
		ev.TurnID = turnID.String
		ev.KeyID = keyID.String
		if !blobRef.Valid {
			ev.Payload = payloadCT
		} else {
			ev.BlobRef = blobRef.String
		}
		out = append(out, ev)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("ledger: read rows: %w", err)
	}
	return out, nil
}

// IndexedRead is one chunk of ReadIndexed: the events matching the filter in
// ascending seq order, and whether more matching events follow in the index.
type IndexedRead struct {
	Events  []Event
	HasMore bool
}

// ReadIndexed returns up to limit events with seq >= fromSeq that match f, found through the
// sidecar filter index instead of scanning every row (R82 finding 9, docs/v0111-plan.md).
// f uses the same fields as Query (Types, AgentIDs, SessionID, ...). Unlike Query it never
// rebuilds or catches up the index: ok is false when there is no index, when its head is not
// the ledger head, or when f has no equality field to look up, and the caller then scans
// pages with Read. The index lookup and the row fetch share one lock hold, so a result is
// always consistent with the head it was checked against.
func (w *Writer) ReadIndexed(ctx context.Context, f QueryFilter, fromSeq int64, limit int) (res IndexedRead, ok bool, err error) {
	nf, err := normalizeQueryFilter(f)
	if err != nil {
		return IndexedRead{}, false, err
	}
	if len(nf.Types) == 0 && nf.AgentID == "" && len(nf.AgentIDs) == 0 && nf.SessionID == "" {
		return IndexedRead{}, false, nil
	}
	if limit <= 0 || limit > DefaultMaxQueryLimit {
		limit = DefaultMaxQueryLimit
	}
	if fromSeq < 1 {
		fromSeq = 1
	}
	nf.AfterSeq = fromSeq - 1

	w.mu.Lock()
	defer w.mu.Unlock()
	if w.db == nil {
		return IndexedRead{}, false, errors.New("ledger: writer is closed")
	}
	if !w.indexInSyncLocked() {
		return IndexedRead{}, false, nil
	}

	whereSQL, indexedBy, args := buildIndexWhere(nf)
	querySQL := fmt.Sprintf("SELECT seq FROM event_index %s %s ORDER BY seq ASC LIMIT ?", indexedBy, whereSQL)
	args = append(args, limit+1)
	rows, err := w.idxDB.QueryContext(ctx, querySQL, args...)
	if err != nil {
		// A broken index is not a failed read: the page scan still answers.
		return IndexedRead{}, false, nil
	}
	defer rows.Close()
	seqs := make([]int64, 0, limit+1)
	for rows.Next() {
		var seq int64
		if err := rows.Scan(&seq); err != nil {
			return IndexedRead{}, false, nil
		}
		seqs = append(seqs, seq)
	}
	if err := rows.Err(); err != nil {
		return IndexedRead{}, false, nil
	}
	_ = rows.Close()

	hasMore := len(seqs) > limit
	if hasMore {
		seqs = seqs[:limit]
	}
	if len(seqs) == 0 {
		return IndexedRead{Events: []Event{}}, true, nil
	}
	evs, err := w.fetchEventsBySeqLocked(ctx, seqs)
	if err != nil {
		return IndexedRead{}, false, err
	}
	if len(evs) != len(seqs) {
		// The index names a row the ledger does not have: do not trust it.
		return IndexedRead{}, false, nil
	}
	return IndexedRead{Events: evs, HasMore: hasMore}, true, nil
}

// indexInSyncLocked reports whether the sidecar index exists and its head is exactly the
// ledger head. It opens an existing index file that this process has not opened yet (cheap,
// so appends keep it current) but never rebuilds or catches up.
func (w *Writer) indexInSyncLocked() bool {
	if w.idxPath == "" {
		return false
	}
	if w.idxDB == nil {
		if w.idxPath == ":memory:" {
			return false
		}
		if _, err := os.Stat(w.idxPath); err != nil {
			return false
		}
		db, err := openIndexDB(w.idxPath)
		if err != nil {
			return false
		}
		w.idxDB = db
	}
	var metaNode, metaHash string
	var metaSeq int64
	err := w.idxDB.QueryRow(`SELECT node_id, head_seq, head_hash FROM index_meta WHERE id = 1`).Scan(&metaNode, &metaSeq, &metaHash)
	if err != nil {
		return false
	}
	return metaNode == w.nodeID && metaSeq == w.headSeq && metaHash == w.headHash
}
