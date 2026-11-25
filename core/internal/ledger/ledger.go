// Package ledger implements the core hash-chained, append-only SQLite ledger.
//
// Specification references:
//   - docs/spec/05-design.md section 3.1 (Core: ledger.db schema and hash rule)
//   - docs/spec/05-design.md section 3.2 (Event kinds)
//   - docs/spec/05-design.md section 6.3 (Core Go internal/ledger interface)
//   - docs/spec/01-prd.md story E08-S01 (hash-chained append-only ledger)
//   - docs/spec/03-architecture.md ADR-004, section 8.5, section 10
package ledger

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"
	_ "modernc.org/sqlite"
)

// Sensitivity levels allowed for ledger events (docs/spec/05-design.md section 3.1).
const (
	SensitivityPublic   = "public"
	SensitivityInternal = "internal"
	SensitivitySecret   = "secret"
)

const schemaDDL = `
CREATE TABLE IF NOT EXISTS events (
  seq           INTEGER PRIMARY KEY,           -- monotonic per node
  event_id      TEXT NOT NULL UNIQUE,          -- UUIDv7
  node_id       TEXT NOT NULL,
  ts            TEXT NOT NULL,
  agent_id      TEXT,                          -- NULL for node/core events
  session_id    TEXT,
  turn_id       TEXT,
  kind          TEXT NOT NULL,                 -- section 3.2
  principal     TEXT NOT NULL,                 -- who appended (section 2.1)
  sensitivity   TEXT NOT NULL CHECK (sensitivity IN ('public','internal','secret')),
  key_id        TEXT,                          -- session data key; NULL = plaintext public
  payload_ct    BLOB,                          -- encrypted JCS payload, NULL if blob_ref
  blob_ref      TEXT,                          -- sha256:... for large payloads
  payload_hash  TEXT NOT NULL,                 -- sha256 of payload_ct or blob bytes
  prev_hash     TEXT NOT NULL,
  hash          TEXT NOT NULL,                 -- sha256(prev_hash || JCS(header) || payload_hash)
  imported      INTEGER NOT NULL DEFAULT 0     -- E34-S03
);
CREATE TABLE IF NOT EXISTS session_keys (key_id TEXT PRIMARY KEY, wrapped BLOB, erased_at TEXT);
CREATE TABLE IF NOT EXISTS blobs (sha256 TEXT PRIMARY KEY, size INTEGER, mime TEXT, created_at TEXT, owner TEXT);
CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY, msg_id TEXT UNIQUE, stream TEXT, subject TEXT,
                     envelope BLOB, created_at TEXT, attempts INTEGER DEFAULT 0, expires_at TEXT);
CREATE TABLE IF NOT EXISTS launches (launch_id TEXT PRIMARY KEY, principal TEXT, os_user TEXT, pid INTEGER,
                       kind TEXT, manifest_hash TEXT, started_at TEXT, ended_at TEXT, exit_code INTEGER);
CREATE TABLE IF NOT EXISTS repl_cursor (stream TEXT PRIMARY KEY, last_acked_seq INTEGER);
CREATE TABLE IF NOT EXISTS imported_events (
  node_id TEXT NOT NULL, seq INTEGER NOT NULL, event_id TEXT NOT NULL UNIQUE, ts TEXT NOT NULL, agent_id TEXT,
  session_id TEXT, turn_id TEXT, kind TEXT NOT NULL, principal TEXT NOT NULL, sensitivity TEXT NOT NULL,
  key_id TEXT, payload_ct BLOB, blob_ref TEXT, payload_hash TEXT NOT NULL, prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL, ledger_node_id TEXT NOT NULL DEFAULT '', PRIMARY KEY (node_id, seq)
);
`

const insertEventSQL = `
INSERT INTO events (
  seq, event_id, node_id, ts, agent_id, session_id, turn_id,
  kind, principal, sensitivity, key_id, payload_ct, blob_ref,
  payload_hash, prev_hash, hash, imported
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`

// Event represents a single ledger event row in ledger.db (docs/spec/05-design.md section 3.1).
type Event struct {
	Seq         int64  `json:"seq"`
	EventID     string `json:"event_id"`
	NodeID      string `json:"node_id"`
	TS          string `json:"ts"`
	AgentID     string `json:"agent_id,omitempty"`
	SessionID   string `json:"session_id,omitempty"`
	TurnID      string `json:"turn_id,omitempty"`
	Kind        string `json:"kind"`
	Principal   string `json:"principal"`
	Sensitivity string `json:"sensitivity"`
	KeyID       string `json:"key_id,omitempty"`
	Payload     []byte `json:"payload_ct,omitempty"`
	BlobRef     string `json:"blob_ref,omitempty"`
	PayloadHash string `json:"payload_hash"`
	PrevHash    string `json:"prev_hash"`
	Hash        string `json:"hash"`
	Imported    int    `json:"imported"`
}

// Receipt is returned for each event appended by Writer.Append (docs/spec/05-design.md section 2.2).
type Receipt struct {
	EventID  string `json:"event_id"`
	Seq      int64  `json:"seq"`
	TS       string `json:"ts"`
	PrevHash string `json:"prev_hash"`
	Hash     string `json:"hash"`
}

// VerifyError is the typed error returned by Writer.Verify when hash-chain verification fails.
type VerifyError struct {
	Seq    int64
	Reason string
}

func (e *VerifyError) Error() string {
	return fmt.Sprintf("ledger verify failed at seq %d: %s", e.Seq, e.Reason)
}

// headerJSON holds every column of events except payload_ct, blob_ref contents, and hash.
// Nullable SQL columns are represented as *string so SQL NULL and empty string remain distinct.
type headerJSON struct {
	Seq         int64   `json:"seq"`
	EventID     string  `json:"event_id"`
	NodeID      string  `json:"node_id"`
	TS          string  `json:"ts"`
	AgentID     *string `json:"agent_id"`
	SessionID   *string `json:"session_id"`
	TurnID      *string `json:"turn_id"`
	Kind        string  `json:"kind"`
	Principal   string  `json:"principal"`
	Sensitivity string  `json:"sensitivity"`
	KeyID       *string `json:"key_id"`
	BlobRef     *string `json:"blob_ref"`
	PayloadHash string  `json:"payload_hash"`
	PrevHash    string  `json:"prev_hash"`
	Imported    int     `json:"imported"`
}

// Writer is the sole read-write handle to ledger.db.
// It exposes only append, read, head, and verify operations (no update or delete).
type Writer struct {
	mu       sync.Mutex
	db       *sql.DB
	path     string
	idxPath  string
	idxDB    *sql.DB
	nodeID   string
	headSeq  int64
	headHash string
	uuidGen  uuidv7Gen
}

// GenesisHash returns the genesis prev_hash for a node ID: "sha256:" + hex(sha256(nodeID)).
func GenesisHash(nodeID string) string {
	return sha256Prefixed([]byte(nodeID))
}

func sha256Prefixed(data []byte) string {
	sum := sha256.Sum256(data)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func validHashFormat(h string) bool {
	if !strings.HasPrefix(h, "sha256:") {
		return false
	}
	hexPart := h[len("sha256:"):]
	if len(hexPart) != 64 {
		return false
	}
	for i := 0; i < len(hexPart); i++ {
		c := hexPart[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func validSensitivity(s string) bool {
	return s == SensitivityPublic || s == SensitivityInternal || s == SensitivitySecret
}

// Open opens or initializes ledger.db at path for nodeID in WAL mode with synchronous=FULL.
func Open(path, nodeID string) (*Writer, error) {
	if path == "" {
		return nil, errors.New("ledger: path must not be empty")
	}
	if nodeID == "" {
		return nil, errors.New("ledger: nodeID must not be empty")
	}

	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("ledger: open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)

	if _, err := db.Exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = FULL;
		PRAGMA busy_timeout = 5000;
	`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ledger: set pragmas: %w", err)
	}

	if _, err := db.Exec(schemaDDL); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ledger: init schema: %w", err)
	}
	if err := migrateImported(db); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ledger: migrate imported_events: %w", err)
	}

	w := &Writer{
		db:       db,
		path:     path,
		idxPath:  indexPathFor(path),
		nodeID:   nodeID,
		headSeq:  0,
		headHash: GenesisHash(nodeID),
	}

	var seq int64
	var hash string
	err = db.QueryRow(`SELECT seq, hash FROM events ORDER BY seq DESC LIMIT 1`).Scan(&seq, &hash)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		_ = db.Close()
		return nil, fmt.Errorf("ledger: load head: %w", err)
	}
	if err == nil {
		w.headSeq = seq
		w.headHash = hash
	}

	return w, nil
}

// Close closes the underlying SQLite database connection.
func (w *Writer) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	idxErr := w.closeIndexLocked()
	if w.db == nil {
		return idxErr
	}
	err := w.db.Close()
	w.db = nil
	if err != nil {
		return err
	}
	return idxErr
}

// Head returns the current highest sequence number and its hash (or 0 and genesis prev_hash when empty).
func (w *Writer) Head() (seq int64, hash string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.headSeq, w.headHash
}

// Append appends a batch of events in a single transaction with synchronous=FULL.
// It assigns seq, event_id (UUIDv7), ts (UTC RFC 3339 nano), prev_hash, and hash.
func (w *Writer) Append(ctx context.Context, events []Event) ([]Receipt, error) {
	if len(events) == 0 {
		return nil, nil
	}

	w.mu.Lock()
	defer w.mu.Unlock()

	if w.db == nil {
		return nil, errors.New("ledger: writer is closed")
	}

	tx, err := w.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("ledger: begin tx: %w", err)
	}
	defer func() {
		if tx != nil {
			_ = tx.Rollback()
		}
	}()

	stmt, err := tx.PrepareContext(ctx, insertEventSQL)
	if err != nil {
		return nil, fmt.Errorf("ledger: prepare insert: %w", err)
	}
	defer stmt.Close()

	prevHeadSeq := w.headSeq
	prevHeadHash := w.headHash
	nextSeq := w.headSeq
	prevHash := w.headHash
	receipts := make([]Receipt, len(events))
	indexed := make([]indexedEvent, len(events))

	for i := range events {
		ev := events[i]
		if ev.Kind == "" {
			return nil, fmt.Errorf("ledger: event[%d]: kind is required", i)
		}
		if !validSensitivity(ev.Sensitivity) {
			return nil, fmt.Errorf("ledger: event[%d]: invalid sensitivity %q (must be public|internal|secret)", i, ev.Sensitivity)
		}
		if ev.Imported != 0 && ev.Imported != 1 {
			return nil, fmt.Errorf("ledger: event[%d]: invalid imported value %d", i, ev.Imported)
		}

		nodeID := w.nodeID
		if ev.NodeID != "" {
			if ev.NodeID != w.nodeID && ev.Imported == 0 {
				return nil, fmt.Errorf("ledger: event[%d]: node_id %q does not match writer node_id %q", i, ev.NodeID, w.nodeID)
			}
			nodeID = ev.NodeID
		}

		var payloadCT any
		var blobRef sql.NullString
		var payloadHash string

		if ev.BlobRef != "" {
			if len(ev.Payload) > 0 {
				return nil, fmt.Errorf("ledger: event[%d]: cannot specify both payload and blob_ref", i)
			}
			if !validHashFormat(ev.BlobRef) {
				return nil, fmt.Errorf("ledger: event[%d]: invalid blob_ref %q", i, ev.BlobRef)
			}
			payloadHash = ev.PayloadHash
			if payloadHash == "" {
				return nil, fmt.Errorf("ledger: event[%d]: payload_hash is required with blob_ref", i)
			}
			if !validHashFormat(payloadHash) {
				return nil, fmt.Errorf("ledger: event[%d]: invalid payload_hash %q", i, payloadHash)
			}
			payloadCT = nil
			blobRef = sql.NullString{String: ev.BlobRef, Valid: true}
		} else {
			rawPayload := ev.Payload
			if rawPayload == nil {
				rawPayload = []byte{}
			}
			computedPayloadHash := sha256Prefixed(rawPayload)
			if ev.PayloadHash != "" && ev.PayloadHash != computedPayloadHash {
				return nil, fmt.Errorf("ledger: event[%d]: payload_hash mismatch: got %q, computed %q", i, ev.PayloadHash, computedPayloadHash)
			}
			payloadHash = computedPayloadHash
			payloadCT = rawPayload
		}

		nextSeq++
		eventID, err := w.uuidGen.Next()
		if err != nil {
			return nil, fmt.Errorf("ledger: generate uuidv7: %w", err)
		}
		nowUTC := time.Now().UTC()
		ts := nowUTC.Format(time.RFC3339Nano)

		agentID := toNullString(ev.AgentID)
		sessionID := toNullString(ev.SessionID)
		turnID := toNullString(ev.TurnID)
		keyID := toNullString(ev.KeyID)

		hdr := headerJSON{
			Seq:         nextSeq,
			EventID:     eventID,
			NodeID:      nodeID,
			TS:          ts,
			AgentID:     nullStringPtr(agentID),
			SessionID:   nullStringPtr(sessionID),
			TurnID:      nullStringPtr(turnID),
			Kind:        ev.Kind,
			Principal:   ev.Principal,
			Sensitivity: ev.Sensitivity,
			KeyID:       nullStringPtr(keyID),
			BlobRef:     nullStringPtr(blobRef),
			PayloadHash: payloadHash,
			PrevHash:    prevHash,
			Imported:    ev.Imported,
		}

		hash, err := computeEventHash(prevHash, hdr, payloadHash)
		if err != nil {
			return nil, fmt.Errorf("ledger: compute hash: %w", err)
		}

		if _, err := stmt.ExecContext(
			ctx,
			nextSeq,
			eventID,
			nodeID,
			ts,
			agentID,
			sessionID,
			turnID,
			ev.Kind,
			ev.Principal,
			ev.Sensitivity,
			keyID,
			payloadCT,
			blobRef,
			payloadHash,
			prevHash,
			hash,
			ev.Imported,
		); err != nil {
			return nil, fmt.Errorf("ledger: insert event[%d]: %w", i, err)
		}

		receipts[i] = Receipt{
			EventID:  eventID,
			Seq:      nextSeq,
			TS:       ts,
			PrevHash: prevHash,
			Hash:     hash,
		}
		indexed[i] = indexedEvent{
			seq:       nextSeq,
			tsNs:      nowUTC.UnixNano(),
			kind:      ev.Kind,
			principal: ev.Principal,
			agentID:   ev.AgentID,
			sessionID: ev.SessionID,
		}
		prevHash = hash
	}

	if nextSeq <= math.MaxInt32 {
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", nextSeq)); err != nil {
			return nil, fmt.Errorf("ledger: update head pragma: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("ledger: commit tx: %w", err)
	}
	tx = nil

	w.headSeq = nextSeq
	w.headHash = prevHash
	w.appendIndexLocked(indexed, prevHeadSeq, prevHeadHash)
	return receipts, nil
}

// Read returns up to limit events starting at sequence number fromSeq (ordered by seq ASC).
// If fromSeq <= 0, reading begins at seq 1. If limit <= 0, all matching events are returned.
func (w *Writer) Read(fromSeq int64, limit int) ([]Event, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	if w.db == nil {
		return nil, errors.New("ledger: writer is closed")
	}
	if fromSeq < 1 {
		fromSeq = 1
	}

	var (
		rows *sql.Rows
		err  error
	)
	if limit > 0 {
		rows, err = w.db.Query(`
			SELECT seq, event_id, node_id, ts, agent_id, session_id, turn_id,
			       kind, principal, sensitivity, key_id, payload_ct, blob_ref,
			       payload_hash, prev_hash, hash, imported
			FROM events
			WHERE seq >= ?
			ORDER BY seq ASC
			LIMIT ?
		`, fromSeq, limit)
	} else {
		rows, err = w.db.Query(`
			SELECT seq, event_id, node_id, ts, agent_id, session_id, turn_id,
			       kind, principal, sensitivity, key_id, payload_ct, blob_ref,
			       payload_hash, prev_hash, hash, imported
			FROM events
			WHERE seq >= ?
			ORDER BY seq ASC
		`, fromSeq)
	}
	if err != nil {
		return nil, fmt.Errorf("ledger: read query: %w", err)
	}
	defer rows.Close()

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

// Verify checks the integrity of the hash chain starting at fromSeq (or seq 1 if fromSeq <= 1).
// On the first tampered, missing, or inconsistent row, it returns a *VerifyError naming the bad seq.
func (w *Writer) Verify(fromSeq int64) error {
	w.mu.Lock()
	defer w.mu.Unlock()

	if w.db == nil {
		return errors.New("ledger: writer is closed")
	}

	var recordedHead int64
	_ = w.db.QueryRow(`PRAGMA user_version`).Scan(&recordedHead)
	expectedHead := w.headSeq
	if recordedHead > expectedHead {
		expectedHead = recordedHead
	}

	startSeq := int64(1)
	expectedPrevHash := GenesisHash(w.nodeID)

	if fromSeq > 1 {
		startSeq = fromSeq
		err := w.db.QueryRow(`SELECT hash FROM events WHERE seq = ?`, fromSeq-1).Scan(&expectedPrevHash)
		if errors.Is(err, sql.ErrNoRows) {
			var total int64
			if qErr := w.db.QueryRow(`SELECT COUNT(*) FROM events`).Scan(&total); qErr != nil {
				return fmt.Errorf("ledger: count events: %w", qErr)
			}
			if total == 0 && expectedHead == 0 {
				return nil
			}
			return &VerifyError{
				Seq:    fromSeq - 1,
				Reason: fmt.Sprintf("missing predecessor event at seq %d", fromSeq-1),
			}
		} else if err != nil {
			return fmt.Errorf("ledger: lookup predecessor seq %d: %w", fromSeq-1, err)
		}
	}

	rows, err := w.db.Query(`
		SELECT seq, event_id, node_id, ts, agent_id, session_id, turn_id,
		       kind, principal, sensitivity, key_id, payload_ct, blob_ref,
		       payload_hash, prev_hash, hash, imported
		FROM events
		WHERE seq >= ?
		ORDER BY seq ASC
	`, startSeq)
	if err != nil {
		return fmt.Errorf("ledger: verify query: %w", err)
	}
	defer rows.Close()

	expectedSeq := startSeq
	lastVerifiedSeq := startSeq - 1

	for rows.Next() {
		var (
			seq         int64
			eventID     string
			nodeID      string
			ts          string
			agentID     sql.NullString
			sessionID   sql.NullString
			turnID      sql.NullString
			kind        string
			principal   string
			sensitivity string
			keyID       sql.NullString
			payloadCT   []byte
			blobRef     sql.NullString
			payloadHash string
			prevHash    string
			hash        string
			imported    int
		)
		if err := rows.Scan(
			&seq,
			&eventID,
			&nodeID,
			&ts,
			&agentID,
			&sessionID,
			&turnID,
			&kind,
			&principal,
			&sensitivity,
			&keyID,
			&payloadCT,
			&blobRef,
			&payloadHash,
			&prevHash,
			&hash,
			&imported,
		); err != nil {
			return fmt.Errorf("ledger: verify scan: %w", err)
		}

		if seq != expectedSeq {
			return &VerifyError{
				Seq:    expectedSeq,
				Reason: fmt.Sprintf("sequence gap or tampered seq: expected %d, got %d", expectedSeq, seq),
			}
		}

		if prevHash != expectedPrevHash {
			return &VerifyError{
				Seq:    seq,
				Reason: fmt.Sprintf("prev_hash mismatch: expected %s, got %s", expectedPrevHash, prevHash),
			}
		}

		if blobRef.Valid {
			if payloadCT != nil {
				return &VerifyError{
					Seq:    seq,
					Reason: "both blob_ref and payload_ct are non-null",
				}
			}
			if !validHashFormat(blobRef.String) || !validHashFormat(payloadHash) {
				return &VerifyError{
					Seq:    seq,
					Reason: "invalid blob_ref or payload_hash format",
				}
			}
		} else {
			if payloadCT == nil {
				return &VerifyError{
					Seq:    seq,
					Reason: "both payload_ct and blob_ref are null",
				}
			}
			actualPayloadHash := sha256Prefixed(payloadCT)
			if actualPayloadHash != payloadHash {
				return &VerifyError{
					Seq:    seq,
					Reason: fmt.Sprintf("payload_hash mismatch for payload_ct: expected %s, got %s", payloadHash, actualPayloadHash),
				}
			}
		}

		hdr := headerJSON{
			Seq:         seq,
			EventID:     eventID,
			NodeID:      nodeID,
			TS:          ts,
			AgentID:     nullStringPtr(agentID),
			SessionID:   nullStringPtr(sessionID),
			TurnID:      nullStringPtr(turnID),
			Kind:        kind,
			Principal:   principal,
			Sensitivity: sensitivity,
			KeyID:       nullStringPtr(keyID),
			BlobRef:     nullStringPtr(blobRef),
			PayloadHash: payloadHash,
			PrevHash:    prevHash,
			Imported:    imported,
		}

		computedHash, err := computeEventHash(prevHash, hdr, payloadHash)
		if err != nil {
			return &VerifyError{
				Seq:    seq,
				Reason: fmt.Sprintf("canonicalize header: %v", err),
			}
		}
		if hash != computedHash {
			return &VerifyError{
				Seq:    seq,
				Reason: fmt.Sprintf("hash mismatch: stored %s, computed %s", hash, computedHash),
			}
		}

		expectedPrevHash = hash
		lastVerifiedSeq = seq
		expectedSeq++
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("ledger: verify rows: %w", err)
	}
	_ = rows.Close()

	// Check if any row was moved to seq < 1 via raw SQL UPDATE.
	var nonPositiveCount int64
	if err := w.db.QueryRow(`SELECT COUNT(*) FROM events WHERE seq < 1`).Scan(&nonPositiveCount); err != nil {
		return fmt.Errorf("ledger: check non-positive seq: %w", err)
	}
	if nonPositiveCount > 0 {
		return &VerifyError{
			Seq:    expectedSeq,
			Reason: fmt.Sprintf("found %d row(s) with seq < 1", nonPositiveCount),
		}
	}

	// Check if tail rows were deleted via raw SQL DELETE.
	if expectedHead > 0 && lastVerifiedSeq < expectedHead && startSeq <= expectedHead {
		return &VerifyError{
			Seq:    expectedSeq,
			Reason: fmt.Sprintf("truncated chain: expected head seq %d, last verified seq %d", expectedHead, lastVerifiedSeq),
		}
	}

	return nil
}

func computeEventHash(prevHash string, hdr headerJSON, payloadHash string) (string, error) {
	rawHdr, err := json.Marshal(hdr)
	if err != nil {
		return "", err
	}
	canonicalHdr, err := jcs.Transform(rawHdr)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	h.Write([]byte(prevHash))
	h.Write(canonicalHdr)
	h.Write([]byte(payloadHash))
	sum := h.Sum(nil)
	return "sha256:" + hex.EncodeToString(sum), nil
}

func toNullString(s string) sql.NullString {
	if s == "" {
		return sql.NullString{}
	}
	return sql.NullString{String: s, Valid: true}
}

func nullStringPtr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	s := ns.String
	return &s
}

// uuidv7Gen is a small local RFC 9562 UUIDv7 generator.
// Calls must be externally synchronized (Writer holds w.mu).
type uuidv7Gen struct {
	lastMs int64
	seq    uint16
}

func (g *uuidv7Gen) Next() (string, error) {
	var randBytes [10]byte
	if _, err := rand.Read(randBytes[:]); err != nil {
		return "", err
	}

	nowMs := time.Now().UnixMilli()
	if nowMs > g.lastMs {
		g.lastMs = nowMs
		// Seed 12-bit monotonic counter with an 11-bit random value so there is room to increment.
		g.seq = binary.BigEndian.Uint16(randBytes[0:2]) & 0x07ff
	} else {
		g.seq = (g.seq + 1) & 0x0fff
		if g.seq == 0 {
			// Counter wrapped within the same millisecond; advance logical millisecond.
			g.lastMs++
		}
	}

	var uuid [16]byte
	ts := uint64(g.lastMs)
	uuid[0] = byte(ts >> 40)
	uuid[1] = byte(ts >> 32)
	uuid[2] = byte(ts >> 24)
	uuid[3] = byte(ts >> 16)
	uuid[4] = byte(ts >> 8)
	uuid[5] = byte(ts)

	// Version 7 (0111) + 12-bit counter in rand_a.
	uuid[6] = 0x70 | byte((g.seq>>8)&0x0f)
	uuid[7] = byte(g.seq)

	// Variant 10xx + 62 bits of random data in rand_b.
	uuid[8] = 0x80 | (randBytes[2] & 0x3f)
	copy(uuid[9:16], randBytes[3:10])

	var buf [36]byte
	hex.Encode(buf[0:8], uuid[0:4])
	buf[8] = '-'
	hex.Encode(buf[9:13], uuid[4:6])
	buf[13] = '-'
	hex.Encode(buf[14:18], uuid[6:8])
	buf[18] = '-'
	hex.Encode(buf[19:23], uuid[8:10])
	buf[23] = '-'
	hex.Encode(buf[24:36], uuid[10:16])

	return string(buf[:]), nil
}
