package realm

// Role file and explicit role change (spec 006 scenario 4, story E11-S01).

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
)

// Role is the fleet role of a core.
type Role string

const (
	RoleOverlord Role = "overlord"
	RoleMinion   Role = "minion"
)

// RoleFile is the role file name inside <state>/realm.
const RoleFile = "role"

// Valid reports whether r is a known role.
func (r Role) Valid() bool { return r == RoleOverlord || r == RoleMinion }

// LoadRole reads the role from <state>/realm/role: E_NOT_FOUND when no role was set yet, E_INTERNAL when
// the file is unreadable or holds an unknown role.
func LoadRole(stateDir string) (Role, error) {
	dir, err := realmDir(stateDir)
	if err != nil {
		return "", err
	}
	s, err := readTrim(filepath.Join(dir, RoleFile))
	if isNotExist(err) {
		return "", errs.New(errs.ENotFound, "realm: no role set (run trellisd role set)")
	}
	if err != nil {
		return "", errs.New(errs.EInternal, fmt.Sprintf("realm: read role: %v", err))
	}
	r := Role(s)
	if !r.Valid() {
		return "", errs.New(errs.EInternal, fmt.Sprintf("realm: role file holds unknown role %q", s))
	}
	return r, nil
}

// SetRole stores role. The first set (no role yet) is allowed and audited; setting the current role again is
// a no-op; changing an existing role is refused with E_CONFLICT unless explicit is true (trellisd role set).
// Every stored change appends role_change {from, to, by, reason} with principal by.
func SetRole(ctx context.Context, stateDir string, role Role, by, reason string, explicit bool, l Appender) error {
	if !role.Valid() {
		return errs.New(errs.EBadRequest, fmt.Sprintf("realm: unknown role %q (want overlord or minion)", role))
	}
	if strings.TrimSpace(by) == "" {
		return errs.New(errs.EBadRequest, "realm: role change needs a principal (by)")
	}
	cur, err := LoadRole(stateDir)
	var from Role
	switch {
	case err == nil:
		from = cur
	case errCodeOf(err) == errs.ENotFound:
		from = ""
	default:
		return err
	}
	if from == role {
		return nil
	}
	if from != "" && !explicit {
		return errs.New(errs.EConflict, fmt.Sprintf("realm: role is %s; changing it to %s needs an explicit role set", from, role))
	}
	dir, err := prepareDir(stateDir)
	if err != nil {
		return err
	}
	ev, err := newEvent(events.KindRoleChange, by, map[string]any{
		"from": string(from), "to": string(role), "by": by, "reason": reason,
	})
	if err != nil {
		return err
	}
	if err := writeAtomic(filepath.Join(dir, RoleFile), []byte(string(role)+"\n")); err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("realm: write role: %v", err))
	}
	return appendEvent(ctx, l, ev)
}

func errCodeOf(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}
