package accounts

// Same-user mode (R33 card 2, docs/spec/notes/r33-user-level-services.md, Option B): when core runs as a normal
// user, or the owner switched isolation off, no OS account is created. An agent's home is a subfolder of the
// user's Trellis state and it runs as that same user. The ledger records which mode was chosen at start.

import (
	"context"
	"fmt"
	"os"
	"os/user"
	"sort"
	"strings"

	"trellis.dev/core/internal/errs"
)

// Mode says how agents are separated from the user running core.
type Mode string

const (
	// ModeIsolated: one OS account per agent (root/LocalSystem, or the privileged helper).
	ModeIsolated Mode = "isolated"
	// ModeSameUser: agents run as the user that runs core; no OS account is made.
	ModeSameUser Mode = "same-user"

	// KindIsolationMode is the ledger kind that records the mode chosen at start.
	KindIsolationMode = "isolation.mode"
)

// DetectMode picks the mode: isolated only when core is privileged (root/LocalSystem) or the privileged helper is
// present, and the owner has not switched isolation off.
func DetectMode(helperPresent, isolationOff bool) Mode {
	return detectMode(runningPrivileged(), helperPresent, isolationOff)
}

func detectMode(privileged, helperPresent, isolationOff bool) Mode {
	if isolationOff || !(privileged || helperPresent) {
		return ModeSameUser
	}
	return ModeIsolated
}

// Mode reports the mode this Manager works in.
func (m *Manager) Mode() Mode {
	if m.cfg.SameUser {
		return ModeSameUser
	}
	return ModeIsolated
}

type isolationModePayload struct {
	Mode   Mode   `json:"mode"`
	Reason string `json:"reason"`
	OSUser string `json:"os_user"`
	By     string `json:"by"`
}

// RecordMode appends an isolation.mode ledger event (no-op without a ledger writer).
func (m *Manager) RecordMode(ctx context.Context, reason string) error {
	return m.appendEvent(ctx, KindIsolationMode, "", isolationModePayload{
		Mode: m.Mode(), Reason: reason, OSUser: currentUserName(), By: m.cfg.Principal,
	})
}

func currentUserName() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		return u.Username
	}
	return "unknown"
}

func (m *Manager) sameUserAgent(name string) Agent {
	return Agent{
		Name:      name,
		OSUser:    currentUserName(),
		UID:       os.Getuid(),
		GID:       os.Getgid(),
		Home:      m.HomePath(name),
		Workspace: m.WorkspacePath(name),
	}
}

func (m *Manager) createSameUser(name string) (Agent, error) {
	ag := m.sameUserAgent(name)
	if _, err := os.Stat(ag.Home); err == nil {
		return Agent{}, errs.New(errs.EConflict, fmt.Sprintf("accounts: agent %q already exists", name))
	}
	for _, d := range []string{ag.Home, ag.Workspace} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return Agent{}, fmt.Errorf("accounts: create %s: %w", d, err)
		}
	}
	return ag, nil
}

func (m *Manager) listSameUser() ([]Agent, error) {
	ents, err := os.ReadDir(m.cfg.HomesDir)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("accounts: list %s: %w", m.cfg.HomesDir, err)
	}
	var out []Agent
	for _, e := range ents {
		if e.IsDir() && ValidateName(e.Name()) == nil && !strings.HasPrefix(e.Name(), ".") {
			out = append(out, m.sameUserAgent(e.Name()))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (m *Manager) removeSameUser(name string, archive bool) (Agent, string, bool, error) {
	ag := m.sameUserAgent(name)
	if _, err := os.Stat(ag.Home); err != nil {
		return ag, "", false, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("accounts: agent %q not found", name))
	}
	var archivePath string
	if archive {
		p, err := archiveHomeDir(ag.Home, m.cfg.ArchiveDir, name, m.cfg.Now())
		if err != nil {
			return ag, "", false, err
		}
		archivePath = p
	}
	if err := os.RemoveAll(ag.Home); err != nil {
		return ag, archivePath, true, err
	}
	if err := os.RemoveAll(ag.Workspace); err != nil {
		return ag, archivePath, true, err
	}
	return ag, archivePath, true, nil
}
