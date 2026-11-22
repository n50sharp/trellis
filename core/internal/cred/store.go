package cred

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
)

// File names under <state>/fleetd. Files are created 0600 and never widened; on Windows the state dir DACL
// from vault.Open (SYSTEM and Administrators) protects them.
const (
	Dir      = "fleetd"
	KeyFile  = "node.key"
	CredFile = "cred.json"
	MetaFile = "key.json"
)

func path(state, name string) string { return filepath.Join(state, Dir, name) }

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

// writeFile writes p (0600) via tmp, fsync and rename.
func writeFile(p string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := syncWrite(tmp, data); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

func syncWrite(p string, data []byte) error {
	_ = os.Remove(p)
	f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}

// KeyCreated returns when the node key was created, from key.json (written on first use with the key's
// mtime). A key.json for another key (after a swap) is rewritten. E_NOT_FOUND when there is no node key.
func KeyCreated(state string) (time.Time, error) {
	b, err := os.ReadFile(path(state, KeyFile))
	if errors.Is(err, fs.ErrNotExist) {
		return time.Time{}, bad(errs.E_NOT_FOUND, "no node key")
	}
	seed, herr := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || herr != nil || len(seed) != ed25519.SeedSize {
		return time.Time{}, bad(errs.E_INTERNAL, "node.key is unreadable or corrupt")
	}
	pub := hex.EncodeToString(ed25519.NewKeyFromSeed(seed).Public().(ed25519.PublicKey))
	var m struct {
		Pub     string    `json:"pub"`
		Created time.Time `json:"created"`
	}
	if mb, err := os.ReadFile(path(state, MetaFile)); err == nil && json.Unmarshal(mb, &m) == nil && m.Pub == pub && !m.Created.IsZero() {
		return m.Created, nil
	}
	fi, err := os.Stat(path(state, KeyFile))
	if err != nil {
		return time.Time{}, err
	}
	m.Pub, m.Created = pub, fi.ModTime().UTC().Truncate(time.Second)
	mb, _ := json.Marshal(m)
	return m.Created, writeFile(path(state, MetaFile), mb)
}

// SaveCred writes cred.json (0600).
func SaveCred(state string, c Credential) error {
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return writeFile(path(state, CredFile), b)
}

// LoadCred reads cred.json; the caller verifies it (VerifyCred). E_NOT_FOUND when absent.
func LoadCred(state string) (Credential, error) {
	var c Credential
	b, err := os.ReadFile(path(state, CredFile))
	if errors.Is(err, fs.ErrNotExist) {
		return c, bad(errs.E_NOT_FOUND, "no credential")
	}
	if err == nil {
		err = json.Unmarshal(b, &c)
	}
	return c, err
}

// WriteKeyAtomic swaps in newKey: node.key.new (fsync), node.key renamed to node.key.old, node.key.new
// renamed to node.key. The old key stays until CommitKey (the overlord confirmed) or RollbackKey.
// E_CONFLICT while a previous swap is still uncommitted.
func WriteKeyAtomic(state string, newKey ed25519.PrivateKey) error {
	if len(newKey) != ed25519.PrivateKeySize {
		return bad(errs.E_BAD_REQUEST, "invalid private key")
	}
	if _, err := RecoverKey(state); err != nil {
		return err
	}
	kp := path(state, KeyFile)
	if exists(kp + ".old") {
		return bad(errs.E_CONFLICT, "a key rotation is pending")
	}
	if err := os.MkdirAll(filepath.Dir(kp), 0o700); err != nil {
		return err
	}
	if err := syncWrite(kp+".new", []byte(hex.EncodeToString(newKey.Seed()))); err != nil {
		return err
	}
	if err := os.Rename(kp, kp+".old"); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return errors.Join(err, os.Remove(kp+".new"))
	}
	if err := os.Rename(kp+".new", kp); err != nil {
		return errors.Join(err, RollbackKey(state))
	}
	syncDir(filepath.Dir(kp))
	return nil
}

// CommitKey drops node.key.old once the overlord has the new key.
func CommitKey(state string) error {
	if err := os.Remove(path(state, KeyFile) + ".old"); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// RollbackKey restores node.key.old as node.key and drops any node.key.new.
func RollbackKey(state string) error {
	kp := path(state, KeyFile)
	if exists(kp + ".old") {
		if err := os.Rename(kp+".old", kp); err != nil {
			return err
		}
	}
	if err := os.Remove(kp + ".new"); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	syncDir(filepath.Dir(kp))
	return nil
}

// RecoverKey repairs a swap cut short by a crash, so node.key is always one whole key: a leftover
// node.key.new is dropped (the overlord was never told). pending reports a swapped but uncommitted key
// (node.key.old present): the caller resends key.rotate, then commits, or rolls back.
func RecoverKey(state string) (pending bool, err error) {
	kp := path(state, KeyFile)
	if exists(kp + ".new") {
		if !exists(kp) && !exists(kp+".old") {
			err = os.Rename(kp+".new", kp)
		} else {
			err = RollbackKey(state)
		}
	}
	return err == nil && exists(kp+".old"), err
}

func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync() // best effort; not supported for directories on Windows
		_ = d.Close()
	}
}
