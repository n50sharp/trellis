// Spec 013 (E23-S01, design decision 5): overlord backup. backup.run writes one trellis-backup-<stamp>/ dir
// (tasks.md 'Backup format'), re-checks it, prunes old ones and appends one backup_run event.
package backup

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/version"

	_ "modernc.org/sqlite"
)

// RunParams are the backup.run parameters.
type RunParams struct {
	Target string `json:"target,omitempty"`
	Keep   int    `json:"keep,omitempty"`
}

// RunResult is the backup.run answer.
type RunResult struct {
	BackupID  string `json:"backup_id"`
	OK        bool   `json:"ok"`
	Dir       string `json:"dir"`
	Files     int    `json:"files"`
	Bytes     int64  `json:"bytes"`
	Integrity string `json:"integrity"`
	Error     string `json:"error,omitempty"`
}

// StatusResult is the backup.status answer; Last is the last backup_run payload or nil.
type StatusResult struct {
	Last   map[string]any `json:"last"`
	Target string         `json:"target"`
	KeyFP  *string        `json:"key_fp"`
}

// OpenOwnLedger lets Run open its own ledger writer when Ledger is nil. Only the in-process CLI
// (no serve running) sets it; under serve a second writer would corrupt the live head.
var OpenOwnLedger bool

// Ledger is what serve hands over so backup_run joins the serve ledger writer (a second writer would fork
// the hash chain). Nil: Run opens <state>/ledger.db itself (CLI in-process, serve stopped).
var Ledger interface {
	Append(ctx context.Context, events []ledger.Event) ([]ledger.Receipt, error)
}

var now = time.Now

const (
	prefix   = "trellis-backup-"
	NoKeyMsg = "no owner backup key: run trellisd backup init-key --out <file> and keep that file off this machine"
)

func auxConfigDir() string {
	if d := strings.TrimSpace(os.Getenv("TRELLIS_AUX_CONFIG")); d != "" {
		return d
	}
	if runtime.GOOS == "windows" {
		pd := os.Getenv("ProgramData")
		if pd == "" {
			pd = `C:\ProgramData`
		}
		return filepath.Join(pd, "Trellis", "config", "aux")
	}
	return "/etc/trellis/aux"
}

// Target resolves the backup target: the request, else <state parent>/backup.json "target", else <state parent>/backup.
func Target(stateDir, req string) string {
	if req != "" {
		return req
	}
	parent := filepath.Dir(filepath.Clean(stateDir))
	var c struct {
		Target string `json:"target"`
	}
	if b, err := os.ReadFile(filepath.Join(parent, "backup.json")); err == nil && json.Unmarshal(b, &c) == nil && c.Target != "" {
		return c.Target
	}
	return filepath.Join(parent, "backup")
}

func ownerPubPath(stateDir string) string { return filepath.Join(stateDir, "backup", "owner.pub") }

// InitKey writes the owner private key to out (0600) and the public key to <state>/backup/owner.pub.
func InitKey(stateDir, out string, force bool) (fp string, err error) {
	pubPath := ownerPubPath(stateDir)
	if _, e := os.Stat(pubPath); e == nil && !force {
		return "", errs.New(errs.E_CONFLICT, "owner key exists: pass --force to replace it")
	}
	priv, pub, err := GenerateOwnerKey()
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(out, priv, 0o600); err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(pubPath), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(pubPath, pub, 0o644); err != nil {
		return "", err
	}
	k, _ := ParsePublic(pub)
	return Fingerprint(k), nil
}

// Run writes one backup; the integrity re-check follows and decides Integrity.
func Run(stateDir string, p RunParams) (RunResult, error) {
	start := now()
	pubPEM, err := os.ReadFile(ownerPubPath(stateDir))
	if err != nil {
		return RunResult{}, errs.New(errs.E_BAD_REQUEST, NoKeyMsg)
	}
	if _, err := ParsePublic(pubPEM); err != nil {
		return RunResult{}, errs.New(errs.E_BAD_REQUEST, NoKeyMsg)
	}
	if p.Keep <= 0 {
		p.Keep = 7
	}
	target := Target(stateDir, p.Target)
	id := prefix + start.UTC().Format("20060102T150405Z")
	dir := filepath.Join(target, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return RunResult{}, errs.New(errs.E_INTERNAL, err.Error())
	}
	res := RunResult{BackupID: id, Dir: dir, Integrity: "failed"}
	m, err := write(stateDir, dir, id, start)
	if err == nil {
		res.Files = len(m.Files)
		for _, f := range m.Files {
			res.Bytes += f.Size
		}
		if err = Verify(dir); err == nil {
			res.Integrity, res.OK = "ok", true
			prune(target, p.Keep)
		}
	}
	if err != nil {
		res.Error = err.Error()
	}
	pl := map[string]any{"backup_id": id, "ok": res.OK, "target": target, "files": res.Files, "bytes": res.Bytes,
		"duration_ms": time.Since(start).Milliseconds(), "integrity": res.Integrity, "by": "core"}
	if res.Error != "" {
		pl["error"] = res.Error
	}
	if aerr := appendRun(stateDir, pl); aerr != nil && err == nil {
		return res, aerr
	}
	if b, e := json.Marshal(pl); e == nil {
		_ = os.WriteFile(filepath.Join(stateDir, "backup", "last.json"), b, 0o644)
	}
	return res, nil
}

func appendRun(stateDir string, pl map[string]any) error {
	canon, err := envelope.Canonical(pl)
	if err != nil {
		return err
	}
	ev := ledger.Event{Kind: "backup_run", Principal: "core:backup", Sensitivity: ledger.SensitivityInternal, Payload: canon}
	l := Ledger
	if l == nil {
		if !OpenOwnLedger {
			return nil // serve owns the writer; a second one would fork its cached head
		}
		w, err := openLedger(filepath.Join(stateDir, "ledger.db"))
		if err != nil {
			return err
		}
		defer w.Close()
		l = w
	}
	_, err = l.Append(context.Background(), []ledger.Event{ev})
	return err
}

func openLedger(path string) (*ledger.Writer, error) {
	node := nodeID(path)
	return ledger.Open(path, node)
}

func nodeID(dbPath string) string {
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return "node"
	}
	defer db.Close()
	var n string
	if db.QueryRow(`SELECT node_id FROM events ORDER BY seq LIMIT 1`).Scan(&n) != nil || n == "" {
		return "node"
	}
	return n
}

func write(stateDir, dir, id string, at time.Time) (*Manifest, error) {
	ownerPub, _ := ParsePublic(mustRead(ownerPubPath(stateDir)))
	m := &Manifest{V: 1, BackupID: id, CreatedAt: at.UTC().Format(time.RFC3339), CoreVersion: version.Version}
	for _, db := range []string{"ledger.db", "registry.db"} {
		src := filepath.Join(stateDir, db)
		if _, err := os.Stat(src); err != nil {
			continue
		}
		if db == "ledger.db" {
			m.NodeID = nodeID(src)
		}
		dst := filepath.Join(dir, "core", db)
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return nil, err
		}
		if err := vacuumInto(src, dst); err != nil {
			return nil, fmt.Errorf("copy %s: %w", db, err)
		}
	}
	rd := filepath.Join(stateDir, realm.Dir)
	for _, f := range []string{realm.RealmIDFile, realm.EpochFile} {
		if err := copyFile(filepath.Join(rd, f), filepath.Join(dir, "core", "realm", f)); err != nil {
			return nil, err
		}
	}
	id2, err := realm.LoadIdentity(stateDir)
	if err != nil {
		return nil, err
	}
	m.RealmID, m.Epoch = id2.RealmID(), id2.Epoch()
	key, err := os.ReadFile(filepath.Join(rd, realm.RealmKeyFile))
	if err != nil {
		return nil, err
	}
	sealed, err := Seal(ownerPub, key)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Join(dir, "core"), 0o755); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, "core", "realm.key.enc"), sealed, 0o600); err != nil {
		return nil, err
	}
	m.RealmKey = RealmKey{Alg: "x25519-hkdf-sha256-aes256gcm", KeyFP: Fingerprint(ownerPub), File: "core/realm.key.enc"}
	for _, t := range [][2]string{{filepath.Join(stateDir, "blobs"), "core/blobs"}, {filepath.Join(stateDir, "policy"), "policy"}, {auxConfigDir(), "aux/config"}} {
		if err := copyTree(t[0], filepath.Join(dir, filepath.FromSlash(t[1]))); err != nil {
			return nil, err
		}
	}
	err = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		sum, size, err := hashFile(p)
		m.Files = append(m.Files, ManifestFile{Path: filepath.ToSlash(rel), SHA256: sum, Size: size})
		return err
	})
	if err != nil {
		return nil, err
	}
	b, _ := json.MarshalIndent(m, "", "  ")
	return m, os.WriteFile(filepath.Join(dir, "manifest.json"), b, 0o644)
}

func mustRead(p string) []byte { b, _ := os.ReadFile(p); return b }

func vacuumInto(src, dst string) error {
	db, err := sql.Open("sqlite", src)
	if err != nil {
		return err
	}
	defer db.Close()
	_, err = db.Exec(`VACUUM INTO '` + strings.ReplaceAll(dst, "'", "''") + `'`)
	return err
}

func hashFile(p string) (string, int64, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), n, err
}

func copyFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// copyTree copies a directory; a missing source is an empty tree.
func copyTree(src, dst string) error {
	if _, err := os.Stat(src); err != nil {
		return nil
	}
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !d.Type().IsRegular() {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		return copyFile(p, filepath.Join(dst, rel))
	})
}

// Verify re-hashes every manifest file and runs PRAGMA integrity_check on the copied databases.
func Verify(dir string) error {
	b, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return err
	}
	var m Manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return err
	}
	for _, f := range m.Files {
		sum, size, err := hashFile(filepath.Join(dir, filepath.FromSlash(f.Path)))
		if err != nil || sum != f.SHA256 || size != f.Size {
			return fmt.Errorf("verify: %s does not match the manifest", f.Path)
		}
		if strings.HasSuffix(f.Path, ".db") {
			db, err := sql.Open("sqlite", filepath.Join(dir, filepath.FromSlash(f.Path)))
			if err != nil {
				return err
			}
			var r string
			err = db.QueryRow(`PRAGMA integrity_check`).Scan(&r)
			db.Close()
			if err != nil || r != "ok" {
				return fmt.Errorf("verify: %s integrity_check: %v %s", f.Path, err, r)
			}
		}
	}
	return nil
}

func prune(target string, keep int) {
	ents, _ := os.ReadDir(target)
	var names []string
	for _, e := range ents {
		if e.IsDir() && strings.HasPrefix(e.Name(), prefix) {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	for len(names) > keep {
		_ = os.RemoveAll(filepath.Join(target, names[0]))
		names = names[1:]
	}
}

// Status reports the last backup_run, the target and the owner key fingerprint.
func Status(stateDir string) (StatusResult, error) {
	r := StatusResult{Target: Target(stateDir, "")}
	if b, err := os.ReadFile(filepath.Join(stateDir, "backup", "last.json")); err == nil {
		_ = json.Unmarshal(b, &r.Last)
	}
	if pub, err := ParsePublic(mustRead(ownerPubPath(stateDir))); err == nil {
		fp := Fingerprint(pub)
		r.KeyFP = &fp
	}
	return r, nil
}
