// Spec 013 (E23-S02, design decision 5): restore from a backup directory with an epoch bump (trellisd restore).
// v1.3.2 bk1a (docs/v1.3.2/bk0-backup-all-machines.md 'Restore order on one machine'): role-aware, vault, aux files,
// and only the dirs it is given.
// v1.5.0 ax5 (docs/v1.5.0/ax0-installed-folder-and-installer.md 4.6): a backup made before 1.5.0 still restores.
package backup

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/vault"
)

// RestoreConfig is what Restore needs. Lock (optional) takes the serve lock and fails while serve holds it. AuxConfig,
// AuxState, CoreConfig and Homes are the Dirs a restore writes; empty takes this machine's default (Dirs.resolve).
type RestoreConfig struct {
	Dir, StateDir, KeyFile                 string
	AuxConfig, AuxState, CoreConfig, Homes string
	BumpEpoch                              bool
	Lock                                   func() (io.Closer, error)
}

// RestoreResult is the restored role and, on an overlord, the epoch pair.
type RestoreResult struct {
	BackupID  string
	Role      realm.Role
	EpochFrom int64
	EpochTo   int64
}

// Restore writes the backup back into StateDir and the given dirs, in the order of bk0 'Restore order on one machine':
// verify, open everything sealed with the owner key before any write (a wrong key writes nothing), then core, realm
// by role, vault, aux files; an overlord then bumps its epoch past every epoch it holds and appends restore_done.
func Restore(cfg RestoreConfig) (RestoreResult, error) {
	var res RestoreResult
	if err := Verify(cfg.Dir); err != nil {
		return res, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	var m Manifest
	if err := json.Unmarshal(mustRead(filepath.Join(cfg.Dir, "manifest.json")), &m); err != nil {
		return res, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	role := m.role()
	overlord := role == realm.RoleOverlord
	switch {
	case !role.Valid():
		return res, errs.New(errs.E_BAD_REQUEST, "backup manifest names unknown role "+m.Role)
	case overlord && m.RealmKey == nil:
		return res, errs.New(errs.E_BAD_REQUEST, "overlord backup has no realm key")
	case overlord && !cfg.BumpEpoch:
		return res, errs.New(errs.E_BAD_REQUEST, "restore needs --bump-epoch: a restored overlord must not act with the epoch the old one may still use")
	}
	pem, err := os.ReadFile(cfg.KeyFile)
	if err != nil {
		return res, errs.New(errs.E_BAD_REQUEST, "owner key: "+err.Error())
	}
	priv, err := ParsePrivate(pem)
	if err != nil {
		return res, errs.New(errs.E_BAD_REQUEST, "owner key: "+err.Error())
	}
	open := func(s *Sealed) ([]byte, error) { // a wrong owner key fails here, before anything is written
		sealed, err := os.ReadFile(filepath.Join(cfg.Dir, filepath.FromSlash(s.File)))
		if err != nil {
			return nil, err
		}
		plain, err := Open(priv, sealed)
		if err != nil {
			return nil, errs.New(errs.E_BAD_REQUEST, "owner key does not open this backup")
		}
		return plain, nil
	}
	var realmKey []byte
	if overlord {
		if realmKey, err = open(m.RealmKey); err != nil {
			return res, err
		}
	}
	var dump vaultDump
	if m.Vault != nil {
		plain, err := open(m.Vault)
		if err != nil {
			return res, err
		}
		err = json.Unmarshal(plain, &dump)
		clear(plain)
		if err != nil {
			return res, errs.New(errs.E_BAD_REQUEST, "backup vault: "+err.Error())
		}
		defer func() {
			for _, s := range dump.Secrets {
				clear(s.Value)
			}
		}()
	} else if !overlord {
		return res, errs.New(errs.E_BAD_REQUEST, "minion backup has no sealed vault: nothing proves the owner key")
	}
	// The lock comes after the key check (that only reads) and before the first write.
	if cfg.Lock != nil {
		l, err := cfg.Lock()
		if err != nil {
			return res, err
		}
		defer l.Close()
	}
	st := cfg.StateDir
	d := Dirs{AuxConfig: cfg.AuxConfig, AuxState: cfg.AuxState, CoreConfig: cfg.CoreConfig, Homes: cfg.Homes}.resolve(st)
	rd := filepath.Join(st, realm.Dir)
	// A minion never lowers the highest epoch it has seen: keep this machine's when it is pinned to the same realm.
	var seen int64
	if ps, err := realm.OpenPinStore(st); err == nil && ps.Pin().RealmID == m.RealmID {
		seen = ps.Highest()
	}
	for _, p := range []string{filepath.Join(st, "blobs"), filepath.Join(st, "policy"), rd, d.AuxConfig} {
		if err := os.RemoveAll(p); err != nil {
			return res, err
		}
	}
	for _, db := range []string{"ledger.db", "registry.db"} {
		for _, sfx := range []string{"", "-wal", "-shm"} {
			_ = os.Remove(filepath.Join(st, db+sfx))
		}
	}
	if m.Vault != nil {
		for _, f := range []string{vault.FileName, vault.KeyFile} {
			if err := os.Remove(filepath.Join(st, f)); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return res, err
			}
		}
	}
	ents, _ := os.ReadDir(d.AuxState)
	for _, e := range ents {
		if isAuxDB(e.Name()) {
			_ = os.Remove(filepath.Join(d.AuxState, e.Name()))
		}
	}
	core := filepath.Join(cfg.Dir, "core")
	for _, db := range []string{"ledger.db", "registry.db"} {
		if _, e := os.Stat(filepath.Join(core, db)); e == nil {
			if err := copyFile(filepath.Join(core, db), filepath.Join(st, db)); err != nil {
				return res, err
			}
		}
	}
	files := []string{realm.RealmIDFile, realm.EpochFile}
	if !overlord {
		files = []string{realm.PinFile, realm.HighestFile}
	}
	for _, f := range files {
		if err := copyFile(filepath.Join(core, "realm", f), filepath.Join(rd, f)); err != nil {
			return res, err
		}
	}
	if overlord {
		if err := os.WriteFile(filepath.Join(rd, realm.RealmKeyFile), realmKey, 0o600); err != nil {
			return res, err
		}
		clear(realmKey)
	}
	// The realm dir was wiped above, so the role file goes back from the manifest: without it an overlord starts as an
	// unpinned minion, and a minion must never come back as a second overlord (bk0 Evidence 10).
	if err := os.WriteFile(filepath.Join(rd, realm.RoleFile), []byte(string(role)+"\n"), 0o600); err != nil {
		return res, err
	}
	if !overlord {
		ps, err := realm.OpenPinStore(st)
		if err != nil {
			return res, err
		}
		if _, err := ps.Observe(seen); err != nil {
			return res, err
		}
	}
	// held is name when the backup has it, else the name a backup made before 1.5.0 used.
	held := func(name, old string) string {
		if _, err := os.Stat(filepath.Join(cfg.Dir, filepath.FromSlash(name))); err != nil {
			return old
		}
		return name
	}
	trees := [][2]string{{"core/blobs", filepath.Join(st, "blobs")}, {"policy", filepath.Join(st, "policy")},
		{held(bkAuxConfig, "aux/config"), d.AuxConfig}, {held(bkAuxState, "aux/state"), d.AuxState}}
	for _, f := range coreConfigFiles {
		trees = append(trees, [2]string{bkCoreConfig + "/" + f, filepath.Join(d.CoreConfig, f)})
	}
	agents, _ := os.ReadDir(filepath.Join(cfg.Dir, bkAgents))
	for _, a := range agents {
		for _, part := range agentParts {
			src := filepath.Join(cfg.Dir, bkAgents, a.Name(), part)
			if _, err := os.Stat(src); err != nil {
				continue
			}
			dst := filepath.Join(d.Homes, a.Name(), part)
			if err := os.RemoveAll(dst); err != nil {
				return res, err
			}
			trees = append(trees, [2]string{bkAgents + "/" + a.Name() + "/" + part, dst})
		}
	}
	for _, t := range trees {
		src := filepath.Join(cfg.Dir, filepath.FromSlash(t[0]))
		fi, err := os.Stat(src)
		switch {
		case err != nil:
		case fi.Mode().IsRegular():
			err = copyFile(src, t[1])
		default:
			err = copyTree(src, t[1], nil)
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return res, err
		}
	}
	if len(dump.Secrets) > 0 {
		v, err := vault.Open(st) // a new data key, wrapped for this machine (DPAPI or a 0600 file)
		if err != nil {
			return res, err
		}
		for _, s := range dump.Secrets {
			if err := v.Put(s.Scope, s.Name, s.Value, "core:restore", s.Agents...); err != nil {
				return res, fmt.Errorf("vault: restore %s/%s: %w", s.Scope, s.Name, err)
			}
		}
	}
	res.BackupID, res.Role = m.BackupID, role
	if !overlord {
		// No event on a minion: its next ledger event must follow the head the overlord already has (bk1c syncs it).
		return res, nil
	}
	id, err := realm.LoadIdentity(st)
	if err != nil {
		return res, err
	}
	res.EpochFrom = max(m.Epoch, id.Epoch(), ledgerEpoch(filepath.Join(st, "ledger.db")))
	// Bump uses max(current, disk)+1; lift the file first when the ledger knew a higher epoch.
	for id.Epoch() < res.EpochFrom {
		if _, err := id.Bump(); err != nil {
			return res, err
		}
	}
	if res.EpochTo, err = id.Bump(); err != nil {
		return res, err
	}
	canon, err := envelope.Canonical(map[string]any{"backup_id": m.BackupID, "epoch_from": res.EpochFrom, "epoch_to": res.EpochTo, "by": "owner"})
	if err != nil {
		return res, err
	}
	w, err := openLedger(filepath.Join(st, "ledger.db"))
	if err != nil {
		return res, err
	}
	defer w.Close()
	_, err = w.Append(context.Background(), []ledger.Event{{Kind: "restore_done", Principal: "core:restore", Sensitivity: ledger.SensitivityInternal, Payload: canon}})
	return res, err
}

// auxStateDir is where aux keeps its projection databases (schema/v1/aux-api.json); env TRELLIS_AUX_STATE overrides.
func auxStateDir(goos, stateDir string) string {
	if d := strings.TrimSpace(os.Getenv("TRELLIS_AUX_STATE")); d != "" {
		return d
	}
	if goos == "windows" {
		return windowsDefault("auxstate", filepath.Join("aux", "state"))
	}
	return linuxPlaces(stateDir).State
}

// ledgerEpoch is the highest epoch named by a realm_* event in the ledger (0 when none).
func ledgerEpoch(path string) (hi int64) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return 0
	}
	defer db.Close()
	rows, err := db.Query(`SELECT payload_ct FROM events WHERE kind LIKE 'realm_%' OR kind = 'restore_done'`)
	if err != nil {
		return 0
	}
	defer rows.Close()
	for rows.Next() {
		var p []byte
		var v struct {
			Epoch   int64 `json:"epoch"`
			EpochTo int64 `json:"epoch_to"`
		}
		if rows.Scan(&p) == nil && json.Unmarshal(p, &v) == nil {
			hi = max(hi, v.Epoch, v.EpochTo)
		}
	}
	return hi
}
