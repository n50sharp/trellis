// Package registry is the overlord's node registry in <state>/registry.db (architecture K13 and the
// core/registry.db row of the store table, docs/spec/03-architecture.md; design 3.3 registry.nodes,
// docs/spec/05-design.md). Sprint 6 keeps the minimal nodes table needed for manual registration
// (`trellisd node add <tailnet-node-key> <node-pubkey>`, spec 006 design decision 2) and for NATS
// admission by tailnet identity (design decision 3); join, scopes and revocations come in sprint 7.
package registry

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"database/sql"
	"encoding/base32"
	"encoding/hex"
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

// Node states.
const (
	StateActive  = "active"
	StateRevoked = "revoked"
)

const schemaDDL = `
CREATE TABLE IF NOT EXISTS nodes (
  node_id          TEXT PRIMARY KEY,
  tailnet_node_key TEXT NOT NULL UNIQUE,
  node_pub         TEXT NOT NULL,
  host             TEXT NOT NULL,
  os               TEXT NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('active','revoked')),
  added_at         TEXT NOT NULL,
  last_seen        TEXT NOT NULL DEFAULT ''
);`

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
	Scopes         []string  `json:"scopes,omitempty"`       // spec 007: view|pause_kill|work granted to the node (T074)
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
		return nil, errs.New(errs.EBadRequest, "registry: state dir must not be empty")
	}
	if _, err := vault.Open(stateDir); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.Join(stateDir, DBFile))
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("registry: open sqlite: %v", err))
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = FULL;
		PRAGMA busy_timeout = 5000;
	`); err != nil {
		db.Close()
		return nil, errs.New(errs.EInternal, fmt.Sprintf("registry: set pragmas: %v", err))
	}
	if _, err := db.Exec(schemaDDL); err != nil {
		db.Close()
		return nil, errs.New(errs.EInternal, fmt.Sprintf("registry: init schema: %v", err))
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

// Add registers a minion by its tailnet node key and hex Ed25519 node public key, state active. A tailnet
// node key already present (active or revoked) is refused with E_CONFLICT.
func (r *Registry) Add(ctx context.Context, tailnetNodeKey, nodePub, host, osName string) (Node, error) {
	tailnetNodeKey, host = strings.TrimSpace(tailnetNodeKey), strings.TrimSpace(host)
	if tailnetNodeKey == "" {
		return Node{}, errs.New(errs.EBadRequest, "registry: tailnet node key must not be empty")
	}
	if b, err := hex.DecodeString(nodePub); err != nil || len(b) != ed25519.PublicKeySize {
		return Node{}, errs.New(errs.EBadRequest, "registry: node pubkey must be a hex Ed25519 public key")
	}
	if osName != "linux" && osName != "windows" {
		return Node{}, errs.New(errs.EBadRequest, fmt.Sprintf("registry: os %q not supported (linux or windows)", osName))
	}
	n := Node{
		NodeID: NewNodeID(), TailnetNodeKey: tailnetNodeKey, NodePub: strings.ToLower(nodePub),
		Host: host, OS: osName, State: StateActive, AddedAt: r.now(),
	}
	res, err := r.db.ExecContext(ctx, `INSERT INTO nodes (node_id, tailnet_node_key, node_pub, host, os, state, added_at)
		VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tailnet_node_key) DO NOTHING`,
		n.NodeID, n.TailnetNodeKey, n.NodePub, n.Host, n.OS, n.State, fmtTime(n.AddedAt))
	if err != nil {
		return Node{}, errs.New(errs.EInternal, fmt.Sprintf("registry: add node: %v", err))
	}
	if c, _ := res.RowsAffected(); c == 0 {
		return Node{}, errs.New(errs.EConflict, "registry: tailnet node key already registered")
	}
	return n, nil
}

const selectCols = `SELECT node_id, tailnet_node_key, node_pub, host, os, state, added_at, last_seen FROM nodes`

// Get returns the node with tailnet node key key; E_NOT_FOUND when none.
func (r *Registry) Get(ctx context.Context, key string) (Node, error) {
	return r.one(ctx, selectCols+` WHERE tailnet_node_key = ?`, key)
}

// GetByID returns the node with id nodeID; E_NOT_FOUND when none.
func (r *Registry) GetByID(ctx context.Context, nodeID string) (Node, error) {
	return r.one(ctx, selectCols+` WHERE node_id = ?`, nodeID)
}

// Active reports whether key belongs to a registered, non-revoked node (NATS admission check).
func (r *Registry) Active(ctx context.Context, key string) (bool, error) {
	n, err := r.Get(ctx, key)
	if err != nil {
		var e *errs.Error
		if errors.As(err, &e) && e.Code == errs.ENotFound {
			return false, nil
		}
		return false, err
	}
	return n.State == StateActive, nil
}

// List returns every node in insertion order.
func (r *Registry) List(ctx context.Context) ([]Node, error) {
	rows, err := r.db.QueryContext(ctx, selectCols+` ORDER BY rowid`)
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("registry: list nodes: %v", err))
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
		return nil, errs.New(errs.EInternal, fmt.Sprintf("registry: list nodes: %v", err))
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
		return errs.New(errs.EInternal, fmt.Sprintf("registry: update node: %v", err))
	}
	if c, _ := res.RowsAffected(); c == 0 {
		return errs.New(errs.ENotFound, "registry: no such node")
	}
	return nil
}

func (r *Registry) one(ctx context.Context, q string, arg string) (Node, error) {
	n, err := scan(r.db.QueryRowContext(ctx, q, arg))
	if errors.Is(err, sql.ErrNoRows) {
		return Node{}, errs.New(errs.ENotFound, "registry: no such node")
	}
	return n, err
}

type scanner interface{ Scan(dest ...any) error }

func scan(s scanner) (Node, error) {
	var n Node
	var added, seen string
	if err := s.Scan(&n.NodeID, &n.TailnetNodeKey, &n.NodePub, &n.Host, &n.OS, &n.State, &added, &seen); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Node{}, err
		}
		return Node{}, errs.New(errs.EInternal, fmt.Sprintf("registry: read node: %v", err))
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

func fmtTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

func parseTime(s string) (time.Time, error) {
	if s == "" {
		return time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, errs.New(errs.EInternal, fmt.Sprintf("registry: bad timestamp %q", s))
	}
	return t, nil
}
