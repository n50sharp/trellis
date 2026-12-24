// Package registry is the overlord's node registry in <state>/registry.db (architecture K13 and the
// core/registry.db row of the store table, docs/spec/03-architecture.md; design 3.3 registry.nodes,
// docs/spec/05-design.md). It keeps manual registration (`trellisd node add`) and NATS admission (decision 3),
// and the join protocol (spec 007 decisions 2, 3, 6, 9) adds pending|quarantined states, scopes, invites, join
// nonces and key history in user_version 2.
package registry

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/vault"
)

// DBFile is the registry database file name inside the core state dir.
const DBFile = "registry.db"

// Node states (design decision 1): only active is admitted to NATS.
const (
	StatePending     = "pending"
	StateActive      = "active"
	StateQuarantined = "quarantined"
	StateRevoked     = "revoked"
)

// Invite states returned by ConsumeInvite (Cedar node.join resource attribute invite).
const (
	InviteValid   = "valid"
	InviteExpired = "expired"
	InviteUsed    = "used"
	InviteUnknown = "unknown"
)

// DefaultScopes are the scopes of a new node (design decision 6).
var DefaultScopes = []string{"view", "pause_kill"}

var validScopes = map[string]bool{"view": true, "pause_kill": true, "work": true}

const schemaVersion = 3

const nodesDDL = `CREATE TABLE nodes (
  node_id TEXT PRIMARY KEY, tailnet_node_key TEXT NOT NULL UNIQUE, node_pub TEXT NOT NULL,
  host TEXT NOT NULL, os TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','active','quarantined','revoked')),
  added_at TEXT NOT NULL, last_seen TEXT NOT NULL DEFAULT '',
  scopes TEXT NOT NULL DEFAULT '["view","pause_kill"]',
  joined_at TEXT NOT NULL DEFAULT '', duplicate_of TEXT NOT NULL DEFAULT '',
  state_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX nodes_host ON nodes (host);
CREATE TABLE IF NOT EXISTS node_keys (
  node_id TEXT NOT NULL, pub TEXT NOT NULL, added_at TEXT NOT NULL,
  retired_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (node_id, pub)
);
CREATE INDEX IF NOT EXISTS node_keys_pub ON node_keys (pub);
CREATE TABLE IF NOT EXISTS invites (
  token_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  used_by TEXT NOT NULL DEFAULT '', used_at TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS join_nonces (nonce TEXT PRIMARY KEY, seen_at TEXT NOT NULL);`

// migrate brings db to schemaVersion; an older nodes table is rebuilt because its state CHECK changes.
func migrate(db *sql.DB) error {
	var v, old int
	if err := db.QueryRow(`PRAGMA user_version`).Scan(&v); err != nil || v >= schemaVersion {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if v == 2 { // user_version 3 only adds invites.label
		for _, q := range []string{`ALTER TABLE invites ADD COLUMN label TEXT NOT NULL DEFAULT ''`, fmt.Sprintf(`PRAGMA user_version = %d`, schemaVersion)} {
			if _, err := tx.Exec(q); err != nil {
				return err
			}
		}
		return tx.Commit()
	}
	if err := tx.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'nodes'`).Scan(&old); err != nil {
		return err
	}
	var stmts []string
	if old > 0 {
		stmts = append(stmts, `ALTER TABLE nodes RENAME TO nodes_v1`)
	}
	stmts = append(stmts, nodesDDL)
	if old > 0 {
		cols := `node_id, tailnet_node_key, node_pub, host, os, state, added_at, last_seen`
		stmts = append(stmts, `INSERT INTO nodes (`+cols+`) SELECT `+cols+` FROM nodes_v1`,
			`INSERT INTO node_keys (node_id, pub, added_at) SELECT node_id, node_pub, added_at FROM nodes_v1`,
			`DROP TABLE nodes_v1`)
	}
	for _, q := range append(stmts, fmt.Sprintf(`PRAGMA user_version = %d`, schemaVersion)) {
		if _, err := tx.Exec(q); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// Node is one registered minion. NodePub is the hex Ed25519 node key; LastSeen is zero until first Touch.
type Node struct {
	NodeID         string    `json:"node_id"`
	TailnetNodeKey string    `json:"tailnet_node_key"`
	NodePub        string    `json:"node_pub"`
	Host           string    `json:"host"`
	OS             string    `json:"os"`
	State          string    `json:"state"`
	AddedAt        time.Time `json:"added_at"`
	LastSeen       time.Time `json:"last_seen"`
	Scopes         []string  `json:"scopes,omitempty"`       // view|pause_kill|work granted to the node
	StateReason    string    `json:"state_reason,omitempty"` // why the row is in its state, e.g. revoked by whom
	DuplicateOf    string    `json:"duplicate_of,omitempty"` // node id of an older row with the same WhoIs host
}

// Registry is the node registry. Now may be replaced for tests.
type Registry struct {
	db  *sql.DB
	Now func() time.Time
}

// Open opens (creating if needed) <stateDir>/registry.db in the vault-prepared state dir.
func Open(stateDir string) (*Registry, error) {
	if strings.TrimSpace(stateDir) == "" {
		return nil, errs.New(errs.E_BAD_REQUEST, "registry: state dir must not be empty")
	}
	if _, err := vault.Open(stateDir); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.Join(stateDir, DBFile))
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: open sqlite: %v", err))
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;`); err != nil {
		db.Close()
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: set pragmas: %v", err))
	}
	if err := migrate(db); err != nil {
		db.Close()
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: init schema: %v", err))
	}
	return &Registry{db: db, Now: time.Now}, nil
}

// Close closes the database.
func (r *Registry) Close() error { return r.db.Close() }

func (r *Registry) now() time.Time { return r.Now().UTC() }

var idEncoding = base32.StdEncoding.WithPadding(base32.NoPadding)

// NewNodeID returns "n_" + 26 lower-case base32 characters of 128 random bits.
func NewNodeID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic("registry: crypto/rand failed: " + err.Error())
	}
	return "n_" + strings.ToLower(idEncoding.EncodeToString(b))
}

func checkPub(pub string) (string, error) {
	if b, err := hex.DecodeString(pub); err != nil || len(b) != ed25519.PublicKeySize {
		return "", errs.New(errs.E_BAD_REQUEST, "registry: node pubkey must be a hex Ed25519 public key")
	}
	return strings.ToLower(pub), nil
}

// Add registers a minion by its tailnet node key and hex Ed25519 node public key, state active with
// DefaultScopes (`trellisd node add`). An existing tailnet node key is refused with E_CONFLICT.
func (r *Registry) Add(ctx context.Context, tailnetNodeKey, nodePub, host, osName string) (Node, error) {
	return r.insert(ctx, JoinRow{NodeID: NewNodeID(), TailnetNodeKey: tailnetNodeKey, NodePub: nodePub, Host: host, OS: osName, State: StateActive}, false)
}

// JoinRow describes a node created by the join service.
type JoinRow struct {
	NodeID, TailnetNodeKey, NodePub, Host, OS, State, StateReason, DuplicateOf string
}

// AddJoined inserts a joined node with joined_at set and DefaultScopes; E_CONFLICT on a known tailnet key.
func (r *Registry) AddJoined(ctx context.Context, j JoinRow) (Node, error) {
	return r.insert(ctx, j, true)
}

func (r *Registry) insert(ctx context.Context, j JoinRow, joined bool) (Node, error) {
	tailnetNodeKey, host, osName := strings.TrimSpace(j.TailnetNodeKey), strings.TrimSpace(j.Host), j.OS
	if j.State != StateActive && j.State != StateQuarantined && j.State != StatePending {
		return Node{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("registry: bad join state %q", j.State))
	}
	if tailnetNodeKey == "" {
		return Node{}, errs.New(errs.E_BAD_REQUEST, "registry: tailnet node key must not be empty")
	}
	pub, err := checkPub(j.NodePub)
	if err != nil {
		return Node{}, err
	}
	if osName != "linux" && osName != "windows" {
		return Node{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("registry: os %q not supported (linux or windows)", osName))
	}
	if j.NodeID == "" {
		j.NodeID = NewNodeID()
	}
	n := Node{
		NodeID: j.NodeID, TailnetNodeKey: tailnetNodeKey, NodePub: pub, Host: host, OS: osName, State: j.State,
		AddedAt: r.now(), Scopes: append([]string(nil), DefaultScopes...), StateReason: j.StateReason, DuplicateOf: j.DuplicateOf,
	}
	joinedAt := ""
	if joined {
		joinedAt = fmtTime(n.AddedAt)
	}
	err = r.tx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `INSERT INTO nodes (node_id, tailnet_node_key, node_pub, host, os, state, added_at,
			joined_at, duplicate_of, state_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tailnet_node_key) DO NOTHING`,
			n.NodeID, n.TailnetNodeKey, n.NodePub, n.Host, n.OS, n.State, fmtTime(n.AddedAt), joinedAt, n.DuplicateOf, n.StateReason)
		if err != nil {
			return err
		}
		if c, _ := res.RowsAffected(); c == 0 {
			return errs.New(errs.E_CONFLICT, "registry: tailnet node key already registered")
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO node_keys (node_id, pub, added_at) VALUES (?, ?, ?)`, n.NodeID, n.NodePub, fmtTime(n.AddedAt))
		return err
	})
	if err != nil {
		return Node{}, err
	}
	return n, nil
}

func (r *Registry) tx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err == nil {
		if err = fn(tx); err == nil {
			err = tx.Commit()
		} else {
			tx.Rollback()
		}
	}
	var e *errs.Error
	if err != nil && !errors.As(err, &e) {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: %v", err))
	}
	return err
}

// SetState sets the state and state_reason of node id.
func (r *Registry) SetState(ctx context.Context, id, state, reason string) error {
	switch state {
	case StatePending, StateActive, StateQuarantined, StateRevoked:
	default:
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("registry: bad state %q", state))
	}
	return r.update(ctx, `UPDATE nodes SET state = ?, state_reason = ? WHERE node_id = ?`, state, reason, id)
}

// SetScopes replaces the scopes of node id; each must be view, pause_kill or work.
func (r *Registry) SetScopes(ctx context.Context, id string, scopes []string) error {
	for _, s := range scopes {
		if !validScopes[s] {
			return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("registry: unknown scope %q", s))
		}
	}
	if scopes == nil {
		scopes = []string{}
	}
	b, _ := json.Marshal(scopes)
	return r.update(ctx, `UPDATE nodes SET scopes = ? WHERE node_id = ?`, string(b), id)
}

// ByHost returns every node whose WhoIs host equals host, in insertion order.
func (r *Registry) ByHost(ctx context.Context, host string) ([]Node, error) {
	return r.many(ctx, selectCols+` WHERE host = ? ORDER BY rowid`, host)
}

// RotateKey makes newPub the node key of id; the old key stays valid for grace (design decision 8).
func (r *Registry) RotateKey(ctx context.Context, id, newPub string, grace time.Duration) error {
	pub, err := checkPub(newPub)
	if err != nil {
		return err
	}
	now := r.now()
	return r.tx(ctx, func(tx *sql.Tx) error {
		var old string
		if err := tx.QueryRowContext(ctx, `SELECT node_pub FROM nodes WHERE node_id = ?`, id).Scan(&old); errors.Is(err, sql.ErrNoRows) {
			return errs.New(errs.E_NOT_FOUND, "registry: no such node")
		} else if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE node_keys SET retired_at = ? WHERE node_id = ? AND pub = ?`, fmtTime(now.Add(grace)), id, old); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO node_keys (node_id, pub, added_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET retired_at = ''`, id, pub, fmtTime(now)); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE nodes SET node_pub = ? WHERE node_id = ?`, pub, id)
		return err
	})
}

// ActiveKeys returns the hex node keys of id still valid now, the current key first.
func (r *Registry) ActiveKeys(ctx context.Context, id string) ([]string, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT pub FROM node_keys WHERE node_id = ? AND (retired_at = '' OR retired_at > ?)
		ORDER BY retired_at = '' DESC, added_at DESC`, id, fmtTime(r.now()))
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: keys: %v", err))
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: keys: %v", err))
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// KeyRevoked reports whether hex node key pub belongs to a revoked node.
func (r *Registry) KeyRevoked(ctx context.Context, pub string) (bool, error) {
	var n int
	err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM node_keys k JOIN nodes n ON n.node_id = k.node_id
		WHERE k.pub = ? AND n.state = 'revoked'`, strings.ToLower(pub)).Scan(&n)
	if err != nil {
		return false, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: key revoked: %v", err))
	}
	return n > 0, nil
}

// MintInvite stores a single-use invite valid for ttl and returns its plain token once (design decision 3).
func (r *Registry) MintInvite(ctx context.Context, ttl time.Duration) (string, error) {
	return r.MintInviteLabeled(ctx, ttl, "")
}

// MintInviteLabeled is MintInvite with an owner label stored next to the invite.
func (r *Registry) MintInviteLabeled(ctx context.Context, ttl time.Duration, label string) (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", errs.New(errs.E_INTERNAL, "registry: crypto/rand failed")
	}
	tok, now := base64.RawURLEncoding.EncodeToString(b), r.now()
	if _, err := r.db.ExecContext(ctx, `INSERT INTO invites (token_hash, created_at, expires_at, label) VALUES (?, ?, ?, ?)`,
		tokenHash(tok), fmtTime(now), fmtTime(now.Add(ttl)), label); err != nil {
		return "", errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: mint invite: %v", err))
	}
	return tok, nil
}

// InviteInfo is one invite as listed to the owner; never the token or its hash.
type InviteInfo struct {
	Label     string
	State     string // valid | used | expired
	CreatedAt string
	ExpiresAt string
	UsedBy    string
}

// Invites lists every invite, newest first.
func (r *Registry) Invites(ctx context.Context) ([]InviteInfo, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT label, created_at, expires_at, used_by FROM invites ORDER BY created_at DESC, rowid DESC`)
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: list invites: %v", err))
	}
	defer rows.Close()
	now, out := fmtTime(r.now()), []InviteInfo{}
	for rows.Next() {
		var i InviteInfo
		if err := rows.Scan(&i.Label, &i.CreatedAt, &i.ExpiresAt, &i.UsedBy); err != nil {
			return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: list invites: %v", err))
		}
		switch i.State = "valid"; {
		case i.UsedBy != "":
			i.State = "used"
		case i.ExpiresAt <= now:
			i.State = "expired"
		}
		out = append(out, i)
	}
	return out, rows.Err()
}

func tokenHash(tok string) string { h := sha256.Sum256([]byte(tok)); return hex.EncodeToString(h[:]) }

// InviteState says what ConsumeInvite would answer for token now; it writes nothing.
func (r *Registry) InviteState(ctx context.Context, token string) (string, error) {
	var usedBy, expires string
	switch err := r.db.QueryRowContext(ctx, `SELECT used_by, expires_at FROM invites WHERE token_hash = ?`, tokenHash(token)).Scan(&usedBy, &expires); {
	case errors.Is(err, sql.ErrNoRows):
		return InviteUnknown, nil
	case err != nil:
		return "", errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: invite state: %v", err))
	case usedBy != "":
		return InviteUsed, nil
	case expires <= fmtTime(r.now()):
		return InviteExpired, nil
	}
	return InviteValid, nil
}

// ConsumeInvite uses invite token for nodeID atomically once, returning valid|expired|used|unknown.
func (r *Registry) ConsumeInvite(ctx context.Context, token, nodeID string) (string, error) {
	now := fmtTime(r.now())
	res, err := r.db.ExecContext(ctx, `UPDATE invites SET used_by = ?, used_at = ? WHERE token_hash = ? AND used_by = '' AND expires_at > ?`, nodeID, now, tokenHash(token), now)
	if err != nil {
		return "", errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: consume invite: %v", err))
	}
	if c, _ := res.RowsAffected(); c == 1 {
		return InviteValid, nil
	}
	st, err := r.InviteState(ctx, token)
	if st == InviteValid { // nothing was used up, so the clock went back since: never say valid
		st = InviteExpired
	}
	return st, err
}

// SeenNonce records nonce and reports whether it was already seen within window; older rows are pruned.
func (r *Registry) SeenNonce(ctx context.Context, nonce string, window time.Duration) (bool, error) {
	now := r.now()
	var seen bool
	err := r.tx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM join_nonces WHERE seen_at <= ?`, fmtTime(now.Add(-window))); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO join_nonces (nonce, seen_at) VALUES (?, ?) ON CONFLICT DO NOTHING`, nonce, fmtTime(now))
		if err == nil {
			c, _ := res.RowsAffected()
			seen = c == 0
		}
		return err
	})
	return seen, err
}

const selectCols = `SELECT node_id, tailnet_node_key, node_pub, host, os, state, added_at, last_seen, scopes, duplicate_of, state_reason FROM nodes`

// Get returns the node with tailnet node key key; E_NOT_FOUND when none.
func (r *Registry) Get(ctx context.Context, key string) (Node, error) {
	return r.one(ctx, selectCols+` WHERE tailnet_node_key = ?`, key)
}

// GetByID returns the node with id nodeID; E_NOT_FOUND when none.
func (r *Registry) GetByID(ctx context.Context, nodeID string) (Node, error) {
	return r.one(ctx, selectCols+` WHERE node_id = ?`, nodeID)
}

// Active reports whether key belongs to a node in state active (NATS admission check).
func (r *Registry) Active(ctx context.Context, key string) (bool, error) {
	n, err := r.Get(ctx, key)
	if err != nil {
		var e *errs.Error
		if errors.As(err, &e) && e.Code == errs.E_NOT_FOUND {
			return false, nil
		}
		return false, err
	}
	return n.State == StateActive, nil
}

// List returns every node in insertion order.
func (r *Registry) List(ctx context.Context) ([]Node, error) {
	return r.many(ctx, selectCols+` ORDER BY rowid`)
}

func (r *Registry) many(ctx context.Context, q string, args ...any) ([]Node, error) {
	rows, err := r.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: list nodes: %v", err))
	}
	defer rows.Close()
	var out []Node
	for rows.Next() {
		n, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: list nodes: %v", err))
	}
	return out, nil
}

// Revoke marks node nodeID revoked; E_NOT_FOUND when unknown. Revoking twice is a no-op.
func (r *Registry) Revoke(ctx context.Context, nodeID string) error {
	return r.update(ctx, `UPDATE nodes SET state = 'revoked' WHERE node_id = ?`, nodeID)
}

// Touch sets last_seen of node nodeID to at; E_NOT_FOUND when unknown.
func (r *Registry) Touch(ctx context.Context, nodeID string, at time.Time) error {
	return r.update(ctx, `UPDATE nodes SET last_seen = ? WHERE node_id = ?`, fmtTime(at.UTC()), nodeID)
}

func (r *Registry) update(ctx context.Context, q string, args ...any) error {
	res, err := r.db.ExecContext(ctx, q, args...)
	if err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: update node: %v", err))
	}
	if c, _ := res.RowsAffected(); c == 0 {
		return errs.New(errs.E_NOT_FOUND, "registry: no such node")
	}
	return nil
}

func (r *Registry) one(ctx context.Context, q string, arg string) (Node, error) {
	n, err := scan(r.db.QueryRowContext(ctx, q, arg))
	if errors.Is(err, sql.ErrNoRows) {
		return Node{}, errs.New(errs.E_NOT_FOUND, "registry: no such node")
	}
	return n, err
}

type scanner interface{ Scan(dest ...any) error }

func scan(s scanner) (Node, error) {
	var n Node
	var added, seen, scopes string
	if err := s.Scan(&n.NodeID, &n.TailnetNodeKey, &n.NodePub, &n.Host, &n.OS, &n.State, &added, &seen, &scopes, &n.DuplicateOf, &n.StateReason); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Node{}, err
		}
		return Node{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: read node: %v", err))
	}
	if err := json.Unmarshal([]byte(scopes), &n.Scopes); err != nil {
		return Node{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: bad scopes %q", scopes))
	}
	var err error
	if n.AddedAt, err = parseTime(added); err != nil {
		return Node{}, err
	}
	if n.LastSeen, err = parseTime(seen); err != nil {
		return Node{}, err
	}
	return n, nil
}

// fmtTime is fixed width so stored times compare as strings (expiry, grace, nonce window).
func fmtTime(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000000Z") }

func parseTime(s string) (time.Time, error) {
	if s == "" {
		return time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("registry: bad timestamp %q", s))
	}
	return t, nil
}
