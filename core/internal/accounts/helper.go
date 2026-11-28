package accounts

// Admin-helper path (R33 card 4a, docs/spec/notes/r33-user-level-services.md Option B). When the optional helper
// `trellis-priv` is installed, a user-level core makes agent OS accounts and folder ACLs through it. The helper only
// creates/deletes `trellis-a-*` accounts and applies ACLs under the owner's Trellis state dir, so the core makes the
// home and workspace folders itself (as the owner) and then asks for the agent account to be granted access.
// Starting a process as the account (launch.as) is supervisor.WithRemote + priv.Client.LaunchAs.

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/priv"
)

// Ledger kinds for the audit of helper calls: one before the call, one with the answer.
const (
	KindPrivRequest = "priv.request"
	KindPrivAnswer  = "priv.answer"
)

// PrivHelper is the part of priv.Client that accounts uses. Tests pass a fake.
type PrivHelper interface {
	CreateAccount(ctx context.Context, name string) (priv.Response, error)
	DeleteAccount(ctx context.Context, name string) error
	ApplyACL(ctx context.Context, path, account, rights string) error
}

type privPayload struct {
	Op      string `json:"op"`
	Name    string `json:"name,omitempty"`
	Path    string `json:"path,omitempty"`
	Account string `json:"account,omitempty"`
	Rights  string `json:"rights,omitempty"`
	OK      *bool  `json:"ok,omitempty"`
	Error   string `json:"error,omitempty"`
	By      string `json:"by"`
}

// UsesHelper reports whether account work goes through the admin helper.
func (m *Manager) UsesHelper() bool { return !m.cfg.SameUser && m.cfg.Helper != nil }

// helperCall runs fn between a priv.request and a priv.answer ledger event. A request that cannot be recorded is not sent.
func (m *Manager) helperCall(ctx context.Context, agentID string, p privPayload, fn func() error) error {
	p.By = m.cfg.Principal
	if err := m.appendEvent(ctx, KindPrivRequest, agentID, p); err != nil {
		return fmt.Errorf("accounts: not calling the admin helper, request not recorded: %w", err)
	}
	callErr := fn()
	ok := callErr == nil
	p.OK = &ok
	if callErr != nil {
		p.Error = callErr.Error()
	}
	if err := m.appendEvent(context.WithoutCancel(ctx), KindPrivAnswer, agentID, p); err != nil {
		return errors.Join(callErr, err)
	}
	return callErr
}

func (m *Manager) helperACL(ctx context.Context, agentID, path, account, rights string) error {
	return m.helperCall(ctx, agentID, privPayload{Op: priv.OpACLApply, Path: path, Account: account, Rights: rights}, func() error {
		return m.cfg.Helper.ApplyACL(ctx, path, account, rights)
	})
}

func (m *Manager) createViaHelper(ctx context.Context, name string) (Agent, error) {
	osUser := OSUserName(name)
	home, ws := m.HomePath(name), m.WorkspacePath(name)
	if _, err := os.Stat(home); err == nil {
		return Agent{}, errs.New(errs.EConflict, fmt.Sprintf("accounts: agent %q already exists", name))
	}
	var resp priv.Response
	err := m.helperCall(ctx, name, privPayload{Op: priv.OpAccountCreate, Name: osUser}, func() error {
		var e error
		resp, e = m.cfg.Helper.CreateAccount(ctx, osUser)
		return e
	})
	if err != nil {
		return Agent{}, fmt.Errorf("accounts: create %s via the admin helper: %w", osUser, err)
	}
	rollback := func() {
		bg := context.WithoutCancel(ctx)
		_ = os.RemoveAll(home)
		_ = os.RemoveAll(ws)
		_ = m.helperCall(bg, name, privPayload{Op: priv.OpAccountDelete, Name: osUser}, func() error {
			return m.cfg.Helper.DeleteAccount(bg, osUser)
		})
	}
	for _, d := range []string{m.cfg.HomesDir, m.cfg.WorkspacesDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			rollback()
			return Agent{}, fmt.Errorf("accounts: create %s: %w", d, err)
		}
		// Traverse only: the agent account may step through the parent, not list it.
		if err := m.helperACL(ctx, name, d, osUser, priv.RightRead); err != nil {
			rollback()
			return Agent{}, err
		}
	}
	for _, d := range []string{home, ws} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			rollback()
			return Agent{}, fmt.Errorf("accounts: create %s: %w", d, err)
		}
		if err := m.helperACL(ctx, name, d, osUser, priv.RightWrite); err != nil {
			rollback()
			return Agent{}, err
		}
	}
	return Agent{Name: name, OSUser: osUser, UID: resp.UID, GID: resp.GID, Home: home, Workspace: ws}, nil
}

func (m *Manager) listViaHelper(ctx context.Context) ([]Agent, error) {
	ents, err := os.ReadDir(m.cfg.HomesDir)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("accounts: list %s: %w", m.cfg.HomesDir, err)
	}
	var out []Agent
	for _, e := range ents {
		if !e.IsDir() || ValidateName(e.Name()) != nil {
			continue
		}
		out = append(out, m.helperAgent(e.Name()))
	}
	return out, nil
}

func (m *Manager) helperAgent(name string) Agent {
	ag := Agent{Name: name, OSUser: OSUserName(name), Home: m.HomePath(name), Workspace: m.WorkspacePath(name)}
	if u, err := user.Lookup(ag.OSUser); err == nil {
		ag.UID, _ = strconv.Atoi(u.Uid)
		ag.GID, _ = strconv.Atoi(u.Gid)
	}
	return ag
}

func (m *Manager) removeViaHelper(ctx context.Context, name string, archive bool) (Agent, string, bool, error) {
	ag := m.helperAgent(name)
	if _, err := os.Stat(ag.Home); err != nil {
		return ag, "", false, errs.New(errs.ENotFound, fmt.Sprintf("accounts: agent %q not found", name))
	}
	var archivePath string
	if archive {
		p, err := archiveHomeDir(ag.Home, m.cfg.ArchiveDir, name, m.cfg.Now().UTC())
		if err != nil {
			return ag, "", false, err
		}
		archivePath = p
	}
	err := m.helperCall(ctx, name, privPayload{Op: priv.OpAccountDelete, Name: ag.OSUser}, func() error {
		return m.cfg.Helper.DeleteAccount(ctx, ag.OSUser)
	})
	if err != nil {
		if archivePath != "" {
			_ = os.Remove(archivePath)
		}
		return Agent{}, "", false, fmt.Errorf("accounts: delete %s via the admin helper: %w", ag.OSUser, err)
	}
	var errList []error
	for _, d := range []string{ag.Home, ag.Workspace} {
		if e := os.RemoveAll(d); e != nil {
			errList = append(errList, fmt.Errorf("accounts: remove %q: %w", filepath.Clean(d), e))
		}
	}
	return ag, archivePath, true, errors.Join(errList...)
}
