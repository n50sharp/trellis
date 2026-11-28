// Package vault is the core secret store (docs/spec/03-architecture.md K6; docs/spec/05-design.md 2.2
// secret.list / secret.put / secret.rotate / secret.revoke and 3.2 secret.used / secret.changed;
// docs/spec/01-prd.md E19-S01, E19-S03).
//
// <StateDir>/vault.json holds AES-256-GCM ciphertexts (random 96-bit nonce per value, AAD
// "<scope>/<name>"); <StateDir>/vault.key holds the 32-byte data key (0600 on Linux in a 0700
// user- or root-owned dir; DPAPI user scope with user ACL for normal-user Windows runs, or DPAPI
// machine scope with a SYSTEM+Administrators ACL for elevated/system installs; R33 card 3). Writers
// take <StateDir>/vault.lock, re-read, and replace vault.json atomically, so `ctl secret` and a
// running `trellisd serve` never lose an update. Values never appear in errors, logs, List results
// or ledger events.
package vault

import (
	"bufio"
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

const (
	FileName  = "vault.json"
	KeyFile   = "vault.key"
	LockFile  = "vault.lock"
	ScopeNode = "node"
	// MaxValue caps one secret value (64 KiB).
	MaxValue = 64 << 10
	keySize  = 32
)

// KeyScope identifies whether the vault data key is wrapped for the OS user or the machine.
type KeyScope string

const (
	KeyScopeUser    KeyScope = "user"
	KeyScopeMachine KeyScope = "machine"
)

// ParseKeyScope validates a key scope string ("user" or "machine").
func ParseKeyScope(s string) (KeyScope, error) {
	switch KeyScope(strings.TrimSpace(s)) {
	case KeyScopeUser:
		return KeyScopeUser, nil
	case KeyScopeMachine:
		return KeyScopeMachine, nil
	default:
		return "", errs.New(errs.EBadRequest, fmt.Sprintf("vault: invalid key scope %q (want user or machine)", s))
	}
}

// MigrateResult describes the outcome of Migrate without ever exposing key material.
type MigrateResult struct {
	Changed    bool     `json:"changed"`
	FromScope  KeyScope `json:"from_scope,omitempty"`
	ToScope    KeyScope `json:"to_scope"`
	BackupPath string   `json:"backup_path,omitempty"`
}

var (
	protectKeyFn   = platformProtectKey
	unprotectKeyFn = platformUnprotectKey
	defaultScopeFn = defaultKeyScope
)

func protectKey(key []byte) ([]byte, error) {
	return protectKeyFn(key, defaultScopeFn())
}

func unprotectKey(blob []byte) ([]byte, error) {
	key, _, err := unprotectKeyFn(blob)
	return key, err
}

var nameRE = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{0,62}$`)

// Meta is what callers may see about a secret: never the value.
type Meta struct {
	Name     string     `json:"name"`
	Scope    string     `json:"scope"`
	Created  time.Time  `json:"created"`
	Rotated  *time.Time `json:"rotated"`
	LastUsed *time.Time `json:"last_used"`
	Revoked  *time.Time `json:"revoked"`
	Agents   []string   `json:"agents,omitempty"`
}

type record struct {
	Meta
	Nonce []byte `json:"nonce"`
	CT    []byte `json:"ct"`
}

// change is a secret.changed event not yet in the ledger (ctl ran while the core held it).
type change struct {
	Name  string `json:"name"`
	Scope string `json:"scope"`
	Op    string `json:"op"`
	By    string `json:"by"`
}

type state struct {
	Version int                `json:"version"`
	Secrets map[string]*record `json:"secrets"`
	Pending []change           `json:"pending,omitempty"`
}

// Vault is safe for concurrent use; several Vaults (processes) may share one state dir.
type Vault struct {
	// Ledger, when set, receives secret.used on Use and secret.changed on Flush (and after
	// Put/Rotate/Revoke). Without it, changes wait in vault.json for the process that has it.
	Ledger *ledger.Writer
	Now    func() time.Time

	mu   sync.Mutex
	dir  string
	aead cipher.AEAD
	st   state
	fi   os.FileInfo // vault.json as last read or written; nil when absent
}

// Open loads (or on first use creates) the data key and the vault file in stateDir.
func Open(stateDir string) (*Vault, error) {
	if strings.TrimSpace(stateDir) == "" {
		return nil, errs.New(errs.EBadRequest, "vault: state dir must not be empty")
	}
	v := &Vault{dir: filepath.Clean(stateDir)}
	if err := ensureDir(v.dir); err != nil {
		return nil, err
	}
	unlock, err := lockFile(v.path(LockFile))
	if err != nil {
		return nil, err
	}
	defer unlock()
	key, err := v.loadKey()
	if err != nil {
		return nil, err
	}
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, errs.New(errs.EInternal, "vault: init cipher")
	}
	if v.aead, err = cipher.NewGCM(block); err != nil {
		return nil, errs.New(errs.EInternal, "vault: init cipher")
	}
	return v, v.load()
}

func (v *Vault) path(name string) string { return filepath.Join(v.dir, name) }

func (v *Vault) now() time.Time {
	if v.Now != nil {
		return v.Now().UTC()
	}
	return time.Now().UTC()
}

func (v *Vault) loadKey() ([]byte, error) {
	p := v.path(KeyFile)
	raw, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		key := make([]byte, keySize)
		if _, err := rand.Read(key); err != nil {
			return nil, errs.New(errs.EInternal, "vault: generate key")
		}
		blob, err := protectKeyFn(key, defaultScopeFn())
		if err == nil {
			err = writeAtomic(p, blob)
		}
		clear(blob)
		if err != nil {
			clear(key)
			return nil, errs.New(errs.EInternal, fmt.Sprintf("vault: write key file: %v", err))
		}
		return key, nil
	}
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("vault: read key file: %v", err))
	}
	if err := checkKeyFile(p); err != nil {
		return nil, err
	}
	key, _, err := unprotectKeyFn(raw)
	if err != nil || len(key) != keySize {
		clear(key)
		return nil, errs.New(errs.EInternal, "vault: key file "+p+" is invalid")
	}
	return key, nil
}

// Migrate re-wraps an existing vault.key for target scope ("user" or "machine"), keeping a backup
// of the previous wrapped key at <stateDir>/vault.key.bak and updating directory/file permissions.
// Safe to re-run: if vault.key is already wrapped for target, it only ensures permissions and does
// not rewrite vault.key or overwrite the backup. Never returns or logs key material.
func Migrate(stateDir string, target KeyScope) (MigrateResult, error) {
	if strings.TrimSpace(stateDir) == "" {
		return MigrateResult{}, errs.New(errs.EBadRequest, "vault: state dir must not be empty")
	}
	scope, err := ParseKeyScope(string(target))
	if err != nil {
		return MigrateResult{}, err
	}
	dir := filepath.Clean(stateDir)
	p := filepath.Join(dir, KeyFile)
	if _, err := os.Stat(p); errors.Is(err, os.ErrNotExist) {
		return MigrateResult{}, errs.New(errs.ENotFound, "vault: no key file "+p)
	}
	unlock, err := lockFile(filepath.Join(dir, LockFile))
	if err != nil {
		return MigrateResult{}, err
	}
	defer unlock()

	if err := checkKeyFile(p); err != nil {
		return MigrateResult{}, err
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return MigrateResult{}, errs.New(errs.ENotFound, "vault: no key file "+p)
		}
		return MigrateResult{}, errs.New(errs.EInternal, fmt.Sprintf("vault: read key file: %v", err))
	}
	key, curScope, err := unprotectKeyFn(raw)
	defer clear(key)
	if err != nil || len(key) != keySize {
		return MigrateResult{}, errs.New(errs.EInternal, "vault: key file "+p+" is invalid")
	}

	vaultJSON := filepath.Join(dir, FileName)
	if curScope == scope {
		if err := ensureScopePerms(dir, scope, p, vaultJSON); err != nil {
			return MigrateResult{}, err
		}
		return MigrateResult{Changed: false, FromScope: curScope, ToScope: scope}, nil
	}

	newBlob, err := protectKeyFn(key, scope)
	if err != nil {
		return MigrateResult{}, errs.New(errs.EInternal, fmt.Sprintf("vault: wrap key for %s: %v", scope, err))
	}
	defer clear(newBlob)

	if bytes.Equal(newBlob, raw) {
		if err := ensureScopePerms(dir, scope, p, vaultJSON); err != nil {
			return MigrateResult{}, err
		}
		return MigrateResult{Changed: false, FromScope: curScope, ToScope: scope}, nil
	}

	bakPath := filepath.Join(dir, KeyFile+".bak")
	if err := writeAtomicForScope(bakPath, raw, scope); err != nil {
		return MigrateResult{}, errs.New(errs.EInternal, fmt.Sprintf("vault: write key backup: %v", err))
	}
	if err := writeAtomicForScope(p, newBlob, scope); err != nil {
		return MigrateResult{}, errs.New(errs.EInternal, fmt.Sprintf("vault: write key file: %v", err))
	}
	if err := ensureScopePerms(dir, scope, p, vaultJSON); err != nil {
		return MigrateResult{}, err
	}
	return MigrateResult{
		Changed:    true,
		FromScope:  curScope,
		ToScope:    scope,
		BackupPath: bakPath,
	}, nil
}

// load re-reads vault.json; callers hold v.mu and the lock file.
func (v *Vault) load() error {
	f, err := os.Open(v.path(FileName))
	if errors.Is(err, os.ErrNotExist) {
		v.st, v.fi = state{Version: 1, Secrets: map[string]*record{}}, nil
		return nil
	}
	if err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("vault: open: %v", err))
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("vault: stat: %v", err))
	}
	var st state
	if err := json.NewDecoder(f).Decode(&st); err != nil || st.Version != 1 {
		return errs.New(errs.EInternal, "vault: "+FileName+" is corrupt or not version 1")
	}
	if st.Secrets == nil {
		st.Secrets = map[string]*record{}
	}
	v.st, v.fi = st, pin(fi)
	return nil
}

// pin loads the file identity now: on Windows os.SameFile reads it lazily by path, which after a
// replace would give the new file's identity.
func pin(fi os.FileInfo) os.FileInfo {
	os.SameFile(fi, fi)
	return fi
}

// refresh re-reads vault.json when it was replaced or its mtime or size changed (every write is a
// rename, so the file identity changes too; this covers coarse Windows mtimes); callers hold v.mu.
func (v *Vault) refresh() error {
	cur, err := os.Stat(v.path(FileName))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return errs.New(errs.EInternal, fmt.Sprintf("vault: stat: %v", err))
	}
	if (cur == nil && v.fi == nil) || (cur != nil && v.fi != nil && os.SameFile(cur, v.fi) &&
		cur.Size() == v.fi.Size() && cur.ModTime().Equal(v.fi.ModTime())) {
		return nil
	}
	unlock, err := lockFile(v.path(LockFile))
	if err != nil {
		return err
	}
	defer unlock()
	return v.load()
}

// mutate runs fn on a fresh copy of the file under the lock and saves the result.
func (v *Vault) mutate(fn func(st *state) error) error {
	unlock, err := lockFile(v.path(LockFile))
	if err != nil {
		return err
	}
	defer unlock()
	if err := v.load(); err != nil {
		return err
	}
	if err := fn(&v.st); err != nil {
		_ = v.load()
		return err
	}
	raw, err := json.MarshalIndent(v.st, "", "  ")
	if err != nil {
		return errs.New(errs.EInternal, "vault: encode")
	}
	p := v.path(FileName)
	if err := writeAtomic(p, append(raw, '\n')); err != nil {
		_ = v.load()
		return errs.New(errs.EInternal, fmt.Sprintf("vault: write: %v", err))
	}
	if fi, err := os.Stat(p); err == nil {
		v.fi = pin(fi)
	}
	return nil
}

func checkRef(scope, name string) error {
	if !nameRE.MatchString(name) {
		return errs.New(errs.EBadRequest, fmt.Sprintf("vault: invalid secret name %q (want %s)", name, nameRE))
	}
	if id, ok := strings.CutPrefix(scope, "agent:"); scope != ScopeNode && (!ok || !nameRE.MatchString(id)) {
		return errs.New(errs.EBadRequest, fmt.Sprintf("vault: invalid scope %q (want node or agent:<id>)", scope))
	}
	return nil
}

// Put stores a new secret; agents, when given, limit a node secret to those agent ids.
func (v *Vault) Put(scope, name string, value []byte, by string, agents ...string) error {
	return v.change(scope, name, value, by, "put", agents)
}

// Rotate replaces the value of an existing secret and sets rotated.
func (v *Vault) Rotate(scope, name string, value []byte, by string) error {
	return v.change(scope, name, value, by, "rotate", nil)
}

// Revoke drops the ciphertext and keeps the record with revoked set.
func (v *Vault) Revoke(scope, name, by string) error {
	return v.change(scope, name, nil, by, "revoke", nil)
}

func (v *Vault) change(scope, name string, value []byte, by, op string, agents []string) error {
	if err := checkRef(scope, name); err != nil {
		return err
	}
	for _, a := range agents {
		if !nameRE.MatchString(a) {
			return errs.New(errs.EBadRequest, fmt.Sprintf("vault: invalid agent id %q", a))
		}
	}
	if op != "revoke" && (len(value) == 0 || len(value) > MaxValue) {
		return errs.New(errs.EBadRequest, fmt.Sprintf("vault: value must be 1..%d bytes", MaxValue))
	}
	if strings.TrimSpace(by) == "" {
		by = "admin"
	}
	ref := scope + "/" + name
	v.mu.Lock()
	err := v.mutate(func(st *state) error {
		now := v.now()
		r := st.Secrets[ref]
		switch {
		case op == "put" && r != nil && r.Revoked == nil:
			return errs.New(errs.EConflict, "vault: secret "+ref+" exists; use rotate")
		case op == "put":
			r = &record{Meta: Meta{Name: name, Scope: scope, Created: now, Agents: slices.Clone(agents)}}
		case r == nil:
			return errs.New(errs.ENotFound, "vault: no secret "+ref)
		case op == "rotate":
			r.Rotated, r.Revoked = &now, nil
		default:
			r.Revoked, r.Nonce, r.CT = &now, nil, nil
		}
		if value != nil {
			r.Nonce = make([]byte, v.aead.NonceSize())
			if _, err := rand.Read(r.Nonce); err != nil {
				return errs.New(errs.EInternal, "vault: nonce")
			}
			r.CT = v.aead.Seal(nil, r.Nonce, value, []byte(ref))
		}
		st.Secrets[ref] = r
		st.Pending = append(st.Pending, change{Name: name, Scope: scope, Op: op, By: by})
		return nil
	})
	v.mu.Unlock()
	if err != nil {
		return err
	}
	return v.Flush(context.Background())
}

// Flush appends pending secret.changed events to the ledger and clears them (no-op without one).
func (v *Vault) Flush(ctx context.Context) error {
	if v.Ledger == nil {
		return nil
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	if err := v.refresh(); err != nil || len(v.st.Pending) == 0 {
		return err
	}
	return v.mutate(func(st *state) error {
		evs := make([]ledger.Event, 0, len(st.Pending))
		for _, c := range st.Pending {
			ev, err := event(events.KindSecretChanged, c.By, c)
			if err != nil {
				return err
			}
			evs = append(evs, ev)
		}
		if len(evs) > 0 {
			if _, err := v.Ledger.Append(ctx, evs); err != nil {
				return errs.New(errs.EUnavailable, fmt.Sprintf("vault: ledger append: %v", err))
			}
		}
		st.Pending = nil
		return nil
	})
}

// Allowed reports whether principal may use (and, as an agent, see) the secret m.
func Allowed(m Meta, principal string) bool {
	if m.Scope != ScopeNode {
		return principal == m.Scope
	}
	if len(m.Agents) == 0 {
		return true
	}
	id, ok := strings.CutPrefix(principal, "agent:")
	return ok && slices.Contains(m.Agents, id)
}

// Use decrypts a secret for an internal core caller (egress). It updates last_used and, with a
// ledger, appends secret.used (name, scope, principal, purpose, profile; never the value).
// The caller should clear the returned slice when done.
func (v *Vault) Use(scope, name, principal, purpose, profile string) ([]byte, error) {
	if err := checkRef(scope, name); err != nil {
		return nil, err
	}
	ref := scope + "/" + name
	var out []byte
	v.mu.Lock()
	err := v.mutate(func(st *state) error {
		r := st.Secrets[ref]
		switch {
		case r == nil:
			return errs.New(errs.ENotFound, "vault: no secret "+ref)
		case !Allowed(r.Meta, principal):
			return errs.New(errs.EForbidden, fmt.Sprintf("vault: %s may not use secret %s", principal, ref))
		case r.Revoked != nil:
			return errs.New(errs.EForbidden, "vault: secret "+ref+" is revoked")
		}
		pt, err := v.decrypt(ref, r)
		if err != nil {
			return err
		}
		now := v.now()
		r.LastUsed, out = &now, pt
		return nil
	})
	v.mu.Unlock()
	if err == nil && v.Ledger != nil {
		payload := map[string]string{"name": name, "scope": scope, "principal": principal, "purpose": purpose}
		if profile != "" {
			payload["profile"] = profile
		}
		var ev ledger.Event
		if ev, err = event(events.KindSecretUsed, principal, payload); err == nil {
			if _, aerr := v.Ledger.Append(context.Background(), []ledger.Event{ev}); aerr != nil {
				err = errs.New(errs.EUnavailable, fmt.Sprintf("vault: audit append: %v", aerr))
			}
		}
	}
	if err != nil {
		clear(out)
		return nil, err
	}
	return out, nil
}

func (v *Vault) decrypt(ref string, r *record) ([]byte, error) {
	if len(r.Nonce) == v.aead.NonceSize() {
		if pt, err := v.aead.Open(nil, r.Nonce, r.CT, []byte(ref)); err == nil {
			return pt, nil
		}
	}
	return nil, errs.New(errs.EInternal, "vault: secret "+ref+" failed to decrypt (wrong key or tampered record)")
}

// List returns metadata (never values) for scope, or for every scope when scope is "".
func (v *Vault) List(scope string) []Meta {
	v.mu.Lock()
	defer v.mu.Unlock()
	_ = v.refresh() // on a read error keep serving the last good view
	out := []Meta{}
	for _, r := range v.st.Secrets {
		if scope == "" || r.Scope == scope {
			m := r.Meta
			m.Agents = slices.Clone(m.Agents)
			out = append(out, m)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Scope+"/"+out[i].Name < out[j].Scope+"/"+out[j].Name
	})
	return out
}

// Values returns every live secret value, for the redaction filter (T023, E19-S04).
func (v *Vault) Values() [][]byte {
	v.mu.Lock()
	defer v.mu.Unlock()
	_ = v.refresh()
	var out [][]byte
	for ref, r := range v.st.Secrets {
		if r.Revoked == nil {
			if pt, err := v.decrypt(ref, r); err == nil {
				out = append(out, pt)
			}
		}
	}
	return out
}

func event(kind, principal string, payload any) (ledger.Event, error) {
	raw, err := json.Marshal(payload)
	if err == nil {
		raw, err = jcs.Transform(raw)
	}
	if err != nil {
		return ledger.Event{}, errs.New(errs.EInternal, "vault: encode event")
	}
	ev := ledger.Event{Kind: kind, Principal: principal, Sensitivity: ledger.SensitivityInternal, Payload: raw}
	if id, ok := strings.CutPrefix(principal, "agent:"); ok {
		ev.AgentID = id
	}
	return ev, nil
}

// ReadValue reads a secret value for `ctl secret put/rotate`. On a terminal, echo is off and one
// line is read; otherwise all input. One trailing newline (\n or \r\n) is stripped.
func ReadValue(in io.Reader, prompt io.Writer) ([]byte, error) {
	var buf []byte
	var err error
	if f, ok := in.(*os.File); ok {
		if restore, ok := noEcho(f); ok {
			fmt.Fprint(prompt, "secret value (input hidden): ")
			buf, err = bufio.NewReaderSize(f, MaxValue+2).ReadBytes('\n')
			restore()
			fmt.Fprintln(prompt)
			if errors.Is(err, io.EOF) {
				err = nil
			}
		}
	}
	if buf == nil && err == nil {
		buf, err = io.ReadAll(io.LimitReader(in, MaxValue+3))
	}
	if err != nil {
		clear(buf)
		return nil, errs.New(errs.EBadRequest, fmt.Sprintf("vault: read value: %v", err))
	}
	n := len(buf)
	if bytes.HasSuffix(buf, []byte("\r\n")) {
		n -= 2
	} else if n > 0 && buf[n-1] == '\n' {
		n--
	}
	if n == 0 || n > MaxValue {
		clear(buf)
		return nil, errs.New(errs.EBadRequest, fmt.Sprintf("vault: value must be 1..%d bytes on stdin", MaxValue))
	}
	return buf[:n], nil
}
