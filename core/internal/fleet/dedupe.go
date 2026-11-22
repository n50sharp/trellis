package fleet

// Receiver dedupe (specs/006-m2-the-fleet design decision 4, docs/spec/03-architecture.md
// section 8.4): handled msg_ids are kept 24 h in <state>/fleet.db so a redelivery after the
// JetStream duplicate window is still acked and skipped.

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

// DBName is the fleet state database file inside the core state dir.
const DBName = "fleet.db"

// DedupeRetention is how long a handled msg_id is remembered.
const DedupeRetention = 24 * time.Hour

const fleetDDL = `
CREATE TABLE IF NOT EXISTS fleet_seen (
	msg_id  TEXT PRIMARY KEY,
	seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fleet_seen_at ON fleet_seen(seen_at);
CREATE TABLE IF NOT EXISTS fleet_outbox (
	seq      INTEGER PRIMARY KEY AUTOINCREMENT,
	subject  TEXT NOT NULL,
	msg_id   TEXT NOT NULL,
	envelope BLOB NOT NULL
);
`

// openDB opens <stateDir>/fleet.db with the ledger's durability settings.
func openDB(stateDir string) (*sql.DB, error) {
	if stateDir == "" {
		return nil, errors.New("fleet: state dir must not be empty")
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return nil, fmt.Errorf("fleet: state dir: %w", err)
	}
	db, err := sql.Open("sqlite", filepath.Join(stateDir, DBName))
	if err != nil {
		return nil, fmt.Errorf("fleet: open %s: %w", DBName, err)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = FULL;
		PRAGMA busy_timeout = 5000;
	`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("fleet: pragmas: %w", err)
	}
	if _, err := db.Exec(fleetDDL); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("fleet: schema: %w", err)
	}
	return db, nil
}

// Dedupe is the receiver's table of handled msg_ids. It implements Deduper.
type Dedupe struct {
	db  *sql.DB
	now func() time.Time
}

// OpenDedupe opens the dedupe table in <stateDir>/fleet.db and prunes entries older than
// DedupeRetention. now nil means time.Now.
func OpenDedupe(stateDir string, now func() time.Time) (*Dedupe, error) {
	db, err := openDB(stateDir)
	if err != nil {
		return nil, err
	}
	if now == nil {
		now = time.Now
	}
	d := &Dedupe{db: db, now: now}
	if _, err := d.Prune(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return d, nil
}

func (d *Dedupe) cutoff() int64 { return d.now().Add(-DedupeRetention).UnixMilli() }

// Seen reports whether msgID was handled within the retention window.
func (d *Dedupe) Seen(msgID string) (bool, error) {
	var one int
	err := d.db.QueryRow(`SELECT 1 FROM fleet_seen WHERE msg_id = ? AND seen_at >= ?`, msgID, d.cutoff()).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("fleet: dedupe lookup: %w", err)
	}
	return true, nil
}

// Mark records msgID as handled now (a later Mark keeps the first time).
func (d *Dedupe) Mark(msgID string) error {
	if msgID == "" {
		return errors.New("fleet: dedupe: empty msg_id")
	}
	if _, err := d.db.Exec(`INSERT OR IGNORE INTO fleet_seen(msg_id, seen_at) VALUES (?, ?)`, msgID, d.now().UnixMilli()); err != nil {
		return fmt.Errorf("fleet: dedupe mark: %w", err)
	}
	return nil
}

// Prune deletes entries older than DedupeRetention and returns how many it removed.
func (d *Dedupe) Prune() (int64, error) {
	res, err := d.db.Exec(`DELETE FROM fleet_seen WHERE seen_at < ?`, d.cutoff())
	if err != nil {
		return 0, fmt.Errorf("fleet: dedupe prune: %w", err)
	}
	return res.RowsAffected()
}

// Len returns the number of remembered msg_ids.
func (d *Dedupe) Len() (int, error) {
	var n int
	err := d.db.QueryRow(`SELECT COUNT(*) FROM fleet_seen`).Scan(&n)
	return n, err
}

// Close closes the database.
func (d *Dedupe) Close() error { return d.db.Close() }
