// Package realm holds the realm authority state of a Trellis core (K12): the node role, the overlord's realm
// identity (realm id, realm key, epoch), the minion's pin with the highest epoch seen, the epoch and realm
// fence, the second-overlord state machine and the two-signer detector.
//
// Implements spec 006 scenarios 4, 5 and 6 and design decisions 2 and 8 (specs/006-m2-the-fleet/spec.md),
// architecture K12 and the failure row "Two overlords, same realm" (docs/spec/03-architecture.md), stories
// E11-S01..E11-S04 (docs/spec/01-prd.md).
//
// All state lives in <state>/realm/. The state dir is prepared by vault.Open (owner-only on Unix, protected
// DACL on Windows); key files are created exclusively with mode 0600 and mutable files are replaced
// atomically (write temp, sync, rename).
package realm

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/vault"
)

// Dir is the realm subdirectory of the core state dir.
const Dir = "realm"

// Principal is the ledger principal of events the realm authority appends on its own behalf.
const Principal = "core:realm"

// Appender appends events to the core ledger; *ledger.Writer satisfies it.
type Appender interface {
	Append(ctx context.Context, events []ledger.Event) ([]ledger.Receipt, error)
}

// prepareDir makes sure <state>/realm exists inside a vault-prepared state dir and returns its path.
func prepareDir(stateDir string) (string, error) {
	if strings.TrimSpace(stateDir) == "" {
		return "", errs.New(errs.EBadRequest, "realm: state dir must not be empty")
	}
	if _, err := vault.Open(stateDir); err != nil {
		return "", err
	}
	dir := filepath.Join(stateDir, Dir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", errs.New(errs.EInternal, fmt.Sprintf("realm: create state dir: %v", err))
	}
	return dir, nil
}

// realmDir returns <state>/realm without creating anything.
func realmDir(stateDir string) (string, error) {
	if strings.TrimSpace(stateDir) == "" {
		return "", errs.New(errs.EBadRequest, "realm: state dir must not be empty")
	}
	return filepath.Join(stateDir, Dir), nil
}

// createExclusive writes data to a new file with mode 0600, failing with os.ErrExist if it exists
// (the pattern of core/internal/broker/grant.go).
func createExclusive(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	return f.Close()
}

// writeAtomic replaces path with data: write a temp file in the same dir, sync, rename over the target.
func writeAtomic(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

// readTrim reads a small state file and trims trailing whitespace.
func readTrim(path string) (string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(b)), nil
}

func isNotExist(err error) bool { return errors.Is(err, os.ErrNotExist) }

// newEvent builds a ledger event with a JCS-canonical JSON payload.
func newEvent(kind, principal string, payload map[string]any) (ledger.Event, error) {
	canon, err := envelope.Canonical(payload)
	if err != nil {
		return ledger.Event{}, errs.New(errs.EInternal, fmt.Sprintf("realm: encode %s: %v", kind, err))
	}
	return ledger.Event{Kind: kind, Principal: principal, Sensitivity: ledger.SensitivityInternal, Payload: canon}, nil
}

// appendEvent appends one event; a nil appender is a programming error.
func appendEvent(ctx context.Context, l Appender, ev ledger.Event) error {
	if l == nil {
		return errs.New(errs.EInternal, "realm: no ledger to append "+ev.Kind)
	}
	if _, err := l.Append(ctx, []ledger.Event{ev}); err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("realm: ledger append %s: %v", ev.Kind, err))
	}
	return nil
}
