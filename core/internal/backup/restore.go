// Spec 013 (E23-S02, design decision 5): restore from a backup directory with an epoch bump (trellisd restore).
package backup

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
)

// RestoreConfig is what Restore needs. Lock (optional) takes the serve lock and fails while serve holds it.
type RestoreConfig struct {
	Dir, StateDir, KeyFile, AuxState string
	BumpEpoch                        bool
	Lock                             func() (io.Closer, error)
}

// RestoreResult is the restored epoch pair.
type RestoreResult struct {
	BackupID  string
	EpochFrom int64
	EpochTo   int64
}

// Restore writes the backup back into StateDir and bumps the epoch past every epoch it holds.
func Restore(cfg RestoreConfig) (RestoreResult, error) {
	var res RestoreResult
	if !cfg.BumpEpoch {
		return res, errs.New(errs.E_BAD_REQUEST, "restore needs --bump-epoch: a restored overlord must not act with the epoch the old one may still use")
	}
	if cfg.Lock != nil {
		l, err := cfg.Lock()
		if err != nil {
			return res, err
		}
		defer l.Close()
	}
	if err := Verify(cfg.Dir); err != nil {
		return res, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	var m Manifest
	if err := json.Unmarshal(mustRead(filepath.Join(cfg.Dir, "manifest.json")), &m); err != nil {
		return res, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	pem, err := os.ReadFile(cfg.KeyFile)
	if err != nil {
		return res, errs.New(errs.E_BAD_REQUEST, "owner key: "+err.Error())
	}
	priv, err := ParsePrivate(pem)
	if err != nil {
		return res, errs.New(errs.E_BAD_REQUEST, "owner key: "+err.Error())
	}
	sealed, err := os.ReadFile(filepath.Join(cfg.Dir, filepath.FromSlash(m.RealmKey.File)))
	if err != nil {
		return res, err
	}
	realmKey, err := Open(priv, sealed) // wrong owner key fails here, before anything is written
	if err != nil {
		return res, errs.New(errs.E_BAD_REQUEST, "owner key does not open this backup")
	}
	st := cfg.StateDir
	rd := filepath.Join(st, realm.Dir)
	for _, d := range []string{filepath.Join(st, "blobs"), filepath.Join(st, "policy"), rd, auxConfigDir()} {
		if err := os.RemoveAll(d); err != nil {
			return res, err
		}
	}
	for _, db := range []string{"ledger.db", "registry.db"} {
		for _, sfx := range []string{"", "-wal", "-shm"} {
			_ = os.Remove(filepath.Join(st, db+sfx))
		}
	}
	as := cfg.AuxState
	if as == "" {
		as = auxStateDir()
	}
	ents, _ := os.ReadDir(as)
	for _, e := range ents {
		if strings.Contains(e.Name(), ".db") {
			_ = os.Remove(filepath.Join(as, e.Name()))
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
	for _, f := range []string{realm.RealmIDFile, realm.EpochFile} {
		if err := copyFile(filepath.Join(core, "realm", f), filepath.Join(rd, f)); err != nil {
			return res, err
		}
	}
	if err := os.WriteFile(filepath.Join(rd, realm.RealmKeyFile), realmKey, 0o600); err != nil {
		return res, err
	}
	// The realm dir was wiped above and a backup only exists for an overlord, so the role file goes back with it;
	// without it the restored node starts as an unpinned minion and the realm never comes up.
	if err := os.WriteFile(filepath.Join(rd, realm.RoleFile), []byte(string(realm.RoleOverlord)+"\n"), 0o600); err != nil {
		return res, err
	}
	for _, t := range [][2]string{{"core/blobs", filepath.Join(st, "blobs")}, {"policy", filepath.Join(st, "policy")}, {"aux/config", auxConfigDir()}} {
		if err := copyTree(filepath.Join(cfg.Dir, filepath.FromSlash(t[0])), t[1]); err != nil {
			return res, err
		}
	}
	id, err := realm.LoadIdentity(st)
	if err != nil {
		return res, err
	}
	res.BackupID = m.BackupID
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
func auxStateDir() string {
	if d := strings.TrimSpace(os.Getenv("TRELLIS_AUX_STATE")); d != "" {
		return d
	}
	if runtime.GOOS == "windows" {
		pd := os.Getenv("ProgramData")
		if pd == "" {
			pd = `C:\ProgramData`
		}
		return filepath.Join(pd, "Trellis", "aux", "state")
	}
	return "/var/lib/trellis/aux/state"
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
