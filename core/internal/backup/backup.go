// Spec 013 (E23-S01, design decision 5): backup. backup.run writes one trellis-backup-<stamp>/ dir
// (tasks.md 'Backup format'), re-checks it, prunes old ones and appends one backup_run event.
// v1.3.2 bk1a (docs/v1.3.2/bk0-backup-all-machines.md option A, Evidence 9-11): the same run on both roles (an
// overlord saves its realm key, a minion its pin and highest epoch), plus the vault sealed to the owner key, core
// config, aux config and state files, and the agents' skills and notes; `backup set-key` gives every machine the one
// fleet owner key.
// v1.5.0 ax5 (docs/v1.5.0/ax0-installed-folder-and-installer.md E3, E9, 4.6; ax13-linux-folders.md L8, 5.2): a backup
// holds the agent folders under auxiliary/, and the default folders are the ones an installed machine uses.
package backup

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/vault"
	"trellis.dev/core/internal/version"

	_ "modernc.org/sqlite"
)

// RunParams are the backup.run parameters.
type RunParams struct {
	Target string `json:"target,omitempty"`
	Keep   int    `json:"keep,omitempty"`
	// The dirs outside the state dir (see Dirs). Never taken from an RPC: serve backs up its own machine's dirs.
	Dirs Dirs `json:"-"`
}

// Dirs are the directories outside the state dir that a backup reads and a restore writes back. An empty field takes
// this machine's default (resolve).
type Dirs struct {
	AuxConfig  string // aux config: agents/*.toml, models.toml, auxiliary.toml. Default env TRELLIS_AUX_CONFIG, else the install's.
	AuxState   string // aux state: learned skills and state files. Its databases are replayed from the ledger, never saved. Default env TRELLIS_AUX_STATE.
	CoreConfig string // the dir of core.toml, egress.toml and owner-keys.json. Default the dir of budget.DefaultConfigPath().
	Homes      string // agent homes: <agent>/skills and <agent>/notes are saved. Default accounts.DefaultConfig().HomesDir.
}

// resolve fills the empty fields. stateDir is the core state dir: on Linux the aux folders are found from it.
func (d Dirs) resolve(stateDir string) Dirs {
	if d.AuxConfig == "" {
		d.AuxConfig = auxConfigDir(runtime.GOOS, stateDir)
	}
	if d.AuxState == "" {
		d.AuxState = auxStateDir(runtime.GOOS, stateDir)
	}
	if d.CoreConfig == "" {
		d.CoreConfig = defaultCoreConfig()
	}
	if d.Homes == "" {
		d.Homes = defaultHomes()
	}
	return d
}

// The install's core config dir, agent homes and Linux aux folders; package tests point them at temp dirs (TestMain).
var (
	linuxPlaces       = release.SystemPlaces
	defaultCoreConfig = func() string { return filepath.Dir(budget.DefaultConfigPath()) }
	defaultHomes      = func() string { return accounts.DefaultConfig().HomesDir }
)

// Where each part sits inside a backup dir.
const (
	bkAuxConfig  = "auxiliary/config"
	bkAuxState   = "auxiliary/state"
	bkCoreConfig = "core/config"
	bkAgents     = "agents"
	bkVault      = "core/vault.enc"
	bkRealmKey   = "core/realm.key.enc"
)

// coreConfigFiles are the hand-set core config files (bk0 table); their .bak copies are left out.
var coreConfigFiles = []string{"core.toml", "egress.toml", "owner-keys.json"}

// agentParts are the parts of an agent home a backup saves (card bk1a: skills and notes; browser profiles are left
// out, owner decision O4).
var agentParts = []string{"skills", "notes"}

// isAuxDB names the aux databases (node.db, mission.db, fleet.db and their -wal/-shm): replayed from the ledger on start,
// so a backup leaves them out and a restore deletes them.
func isAuxDB(name string) bool { return strings.Contains(name, ".db") }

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

func auxConfigDir(goos, stateDir string) string {
	if d := strings.TrimSpace(os.Getenv("TRELLIS_AUX_CONFIG")); d != "" {
		return d
	}
	return DefaultAuxConfig(goos, stateDir)
}

// DefaultAuxConfig is the aux config folder when no flag and no variable names one. stateDir "" is the system install.
func DefaultAuxConfig(goos, stateDir string) string {
	if goos == "windows" {
		return windowsDefault("auxconf", filepath.Join("config", "aux"))
	}
	return linuxPlaces(stateDir).Settings
}

// windowsDefault is <ProgramData>\Trellis\<name>, the folder the starter passes (docs/install/windows-agent-part.ps1),
// or the default of before 1.5.0 when that one exists and the new one does not.
func windowsDefault(name, old string) string {
	root := filepath.Join(cmp.Or(strings.TrimSpace(os.Getenv("ProgramData")), `C:\ProgramData`), "Trellis")
	dir, was := filepath.Join(root, name), filepath.Join(root, old)
	if _, err := os.Stat(dir); err != nil {
		if _, err := os.Stat(was); err == nil {
			return was
		}
	}
	return dir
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

// SetKey installs the fleet owner public key (the owner.pub of the machine where `backup init-key` ran) as this
// machine's backup key, so every machine seals to the one owner key. The same key again is a no-op; another key
// needs force.
func SetKey(stateDir, pubFile string, force bool) (fp string, err error) {
	pem, err := os.ReadFile(pubFile)
	if err != nil {
		return "", errs.New(errs.E_BAD_REQUEST, "owner public key: "+err.Error())
	}
	k, err := ParsePublic(pem)
	if err != nil {
		return "", errs.New(errs.E_BAD_REQUEST, "owner public key: "+err.Error())
	}
	fp = Fingerprint(k)
	pubPath := ownerPubPath(stateDir)
	if old, e := ParsePublic(mustRead(pubPath)); e == nil && !force && Fingerprint(old) != fp {
		return "", errs.New(errs.E_CONFLICT, "this machine already seals to owner key "+Fingerprint(old)+": pass --force to replace it")
	}
	if err := os.MkdirAll(filepath.Dir(pubPath), 0o755); err != nil {
		return "", err
	}
	return fp, os.WriteFile(pubPath, pem, 0o644)
}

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
	m, err := write(stateDir, dir, id, start, p.Dirs.resolve(stateDir))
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
	if m != nil {
		pl["role"] = m.Role
	}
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

func write(stateDir, dir, id string, at time.Time, d Dirs) (*Manifest, error) {
	ownerPub, _ := ParsePublic(mustRead(ownerPubPath(stateDir)))
	role, err := nodeRole(stateDir)
	if err != nil {
		return nil, err
	}
	m := &Manifest{V: 1, BackupID: id, Role: string(role), CreatedAt: at.UTC().Format(time.RFC3339), CoreVersion: version.Version}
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
	rd, bd := filepath.Join(stateDir, realm.Dir), filepath.Join(dir, "core", "realm")
	seal := func(rel string, plain []byte) (*Sealed, error) {
		sealed, err := Seal(ownerPub, plain)
		clear(plain)
		if err != nil {
			return nil, err
		}
		if err := os.MkdirAll(filepath.Join(dir, "core"), 0o755); err != nil {
			return nil, err
		}
		if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(rel)), sealed, 0o600); err != nil {
			return nil, err
		}
		return &Sealed{Alg: sealAlg, KeyFP: Fingerprint(ownerPub), File: rel}, nil
	}
	if role == realm.RoleOverlord {
		for _, f := range []string{realm.RealmIDFile, realm.EpochFile} {
			if err := copyFile(filepath.Join(rd, f), filepath.Join(bd, f)); err != nil {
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
		if m.RealmKey, err = seal(bkRealmKey, key); err != nil {
			return nil, err
		}
	} else { // minion: the pin and the highest epoch seen; it has no realm key (bk0 Evidence 10)
		ps, err := realm.OpenPinStore(stateDir)
		if err != nil {
			return nil, err
		}
		m.RealmID, m.Epoch = ps.Pin().RealmID, ps.Highest()
		if err := copyFile(filepath.Join(rd, realm.PinFile), filepath.Join(bd, realm.PinFile)); err != nil {
			return nil, err
		}
		if err := os.WriteFile(filepath.Join(bd, realm.HighestFile), []byte(strconv.FormatInt(m.Epoch, 10)+"\n"), 0o644); err != nil {
			return nil, err
		}
	}
	secrets, err := readVault(stateDir)
	if err != nil {
		return nil, err
	}
	plain, err := json.Marshal(vaultDump{V: 1, Secrets: secrets})
	for _, s := range secrets {
		clear(s.Value)
	}
	if err != nil {
		return nil, err
	}
	if m.Vault, err = seal(bkVault, plain); err != nil {
		return nil, err
	}
	for _, t := range [][2]string{{filepath.Join(stateDir, "blobs"), "core/blobs"}, {filepath.Join(stateDir, "policy"), "policy"}, {d.AuxConfig, bkAuxConfig}} {
		if err := copyTree(t[0], filepath.Join(dir, filepath.FromSlash(t[1])), nil); err != nil {
			return nil, err
		}
	}
	if err := copyTree(d.AuxState, filepath.Join(dir, filepath.FromSlash(bkAuxState)), isAuxDB); err != nil {
		return nil, err
	}
	for _, f := range coreConfigFiles {
		if err := copyFile(filepath.Join(d.CoreConfig, f), filepath.Join(dir, filepath.FromSlash(bkCoreConfig), f)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
	}
	agents, _ := os.ReadDir(d.Homes)
	for _, a := range agents {
		if !a.IsDir() {
			continue
		}
		for _, part := range agentParts {
			if err := copyTree(filepath.Join(d.Homes, a.Name(), part), filepath.Join(dir, bkAgents, a.Name(), part), nil); err != nil {
				return nil, err
			}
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

// nodeRole is the realm role of this machine. A machine with no role file is an overlord when it holds a realm
// identity (backups before roles existed) and a minion when it holds a pin.
func nodeRole(stateDir string) (realm.Role, error) {
	role, err := realm.LoadRole(stateDir)
	var ee *errs.Error
	if err == nil || !errors.As(err, &ee) || ee.Code != errs.E_NOT_FOUND {
		return role, err
	}
	rd := filepath.Join(stateDir, realm.Dir)
	if _, err := os.Stat(filepath.Join(rd, realm.RealmIDFile)); err == nil {
		return realm.RoleOverlord, nil
	}
	if _, err := os.Stat(filepath.Join(rd, realm.PinFile)); err == nil {
		return realm.RoleMinion, nil
	}
	return "", errs.New(errs.E_BAD_REQUEST, "this machine has no realm yet (no role, realm id or pin): nothing to back up")
}

// vaultSecret is one live vault secret as the sealed core/vault.enc holds it.
type vaultSecret struct {
	Scope  string   `json:"scope"`
	Name   string   `json:"name"`
	Agents []string `json:"agents,omitempty"`
	Value  []byte   `json:"value"`
}

type vaultDump struct {
	V       int           `json:"v"`
	Secrets []vaultSecret `json:"secrets"`
}

// readVault reads every live secret through the vault package's own API (no new export from it: the data key is
// wrapped by DPAPI or a 0600 file that only the vault unwraps). It opens a scratch copy of vault.json and vault.key,
// so reading does not mark the live secrets used. No vault.key: no secrets.
func readVault(stateDir string) ([]vaultSecret, error) {
	if _, err := os.Stat(filepath.Join(stateDir, vault.KeyFile)); errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	tmp, err := os.MkdirTemp(filepath.Dir(ownerPubPath(stateDir)), "vault-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmp)
	for _, f := range []string{vault.KeyFile, vault.FileName} {
		b, err := os.ReadFile(filepath.Join(stateDir, f))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		err = os.WriteFile(filepath.Join(tmp, f), b, 0o600)
		clear(b)
		if err != nil {
			return nil, err
		}
	}
	v, err := vault.Open(tmp)
	if err != nil {
		return nil, fmt.Errorf("vault: %w", err)
	}
	var out []vaultSecret
	for _, m := range v.List("") {
		if m.Revoked != nil {
			continue
		}
		user := "core:backup" // a node secret open to every caller
		switch {
		case m.Scope != vault.ScopeNode:
			user = m.Scope
		case len(m.Agents) > 0:
			user = "agent:" + m.Agents[0]
		}
		val, err := v.Use(m.Scope, m.Name, user, "backup", "")
		if err != nil {
			return nil, fmt.Errorf("vault: read %s/%s: %w", m.Scope, m.Name, err)
		}
		out = append(out, vaultSecret{Scope: m.Scope, Name: m.Name, Agents: m.Agents, Value: val})
	}
	return out, nil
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

// copyTree copies the regular files of a directory, leaving out those whose name skip (when not nil) names; a missing
// source is an empty tree.
func copyTree(src, dst string, skip func(name string) bool) error {
	if _, err := os.Stat(src); err != nil {
		return nil
	}
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !d.Type().IsRegular() || (skip != nil && skip(d.Name())) {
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
