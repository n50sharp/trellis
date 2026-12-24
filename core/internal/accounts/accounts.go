// Package accounts manages per-agent non-admin OS accounts, private homes,
// and workspaces as specified in docs/spec/01-prd.md (E05-S01, E05-S02, E05-S03,
// E05-S08), docs/spec/03-architecture.md (sections 3.3, 3.4, 5.1 K1), and
// docs/spec/05-design.md (sections 3.1, 3.2, 6.3).
package accounts

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/winname"
)

const (
	// OSUserPrefix is prepended to agent names to form OS user names (architecture 3.3, 3.4).
	OSUserPrefix = "trellis-a-"

	// Ledger event kinds emitted for agent lifecycle actions (schema/v1/events.json).
	KindAgentCreated = "agent.created"
	KindAgentRemoved = "agent.removed"

	archiveTSFormat = "20060102T150405Z"
)

var namePattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,23}$`)

// ForbiddenGroups lists privileged OS groups an agent user must never belong to (E05-S02).
var ForbiddenGroups = []string{"sudo", "adm", "docker", "lxd", "wheel", "admin"}

var forbiddenGroupSet = func() map[string]struct{} {
	m := make(map[string]struct{}, len(ForbiddenGroups))
	for _, g := range ForbiddenGroups {
		m[g] = struct{}{}
	}
	return m
}()

// Config configures paths and ledger auditing for Manager.
type Config struct {
	HomesDir      string
	WorkspacesDir string
	ArchiveDir    string
	StateDir      string
	Ledger        *ledger.Writer
	Principal     string
	// SameUser: create no OS account; agents run as the user running core.
	SameUser bool
	// Helper: the optional admin helper `trellis-priv`. When set and SameUser is false, accounts and
	// ACLs go through it instead of useradd/net user in this process. Nil means core must be privileged itself.
	Helper PrivHelper
	Now    func() time.Time
}

// DefaultConfig returns the standard host paths for the current OS (architecture 3.3, 3.4).
func DefaultConfig() Config {
	return Config{
		HomesDir:      defaultHomesDir,
		WorkspacesDir: defaultWorkspacesDir,
		ArchiveDir:    defaultArchiveDir,
		StateDir:      defaultStateDir,
		Principal:     "admin",
		Now:           time.Now,
	}
}

// Agent describes a provisioned agent account, home, and workspace.
type Agent struct {
	Name      string `json:"name"`
	OSUser    string `json:"os_user"`
	UID       int    `json:"uid"`
	GID       int    `json:"gid"`
	Home      string `json:"home"`
	Workspace string `json:"workspace"`
}

// OutsidePathEntry represents one row of testdata/outside_paths.json (E05-S02, E05-S03).
type OutsidePathEntry struct {
	Linux   string `json:"linux"`
	Windows string `json:"windows"`
	Why     string `json:"why"`
}

// Manager creates, lists, and removes per-agent OS accounts and workspaces.
type Manager struct {
	cfg Config
}

// NewManager constructs a Manager with defaults applied for omitted config fields.
func NewManager(cfg Config) (*Manager, error) {
	def := DefaultConfig()
	if strings.TrimSpace(cfg.HomesDir) == "" {
		cfg.HomesDir = def.HomesDir
	} else {
		cfg.HomesDir = filepath.Clean(cfg.HomesDir)
	}
	if strings.TrimSpace(cfg.WorkspacesDir) == "" {
		cfg.WorkspacesDir = def.WorkspacesDir
	} else {
		cfg.WorkspacesDir = filepath.Clean(cfg.WorkspacesDir)
	}
	if strings.TrimSpace(cfg.ArchiveDir) == "" {
		cfg.ArchiveDir = def.ArchiveDir
	} else {
		cfg.ArchiveDir = filepath.Clean(cfg.ArchiveDir)
	}
	if strings.TrimSpace(cfg.StateDir) == "" {
		cfg.StateDir = def.StateDir
	} else {
		cfg.StateDir = filepath.Clean(cfg.StateDir)
	}
	if strings.TrimSpace(cfg.Principal) == "" {
		cfg.Principal = def.Principal
	}
	if cfg.Now == nil {
		cfg.Now = def.Now
	}
	return &Manager{cfg: cfg}, nil
}

// ValidateName enforces the agent slug rule ^[a-z][a-z0-9-]{0,23}$.
func ValidateName(name string) error {
	if !namePattern.MatchString(name) {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("accounts: invalid agent name %q (must match ^[a-z][a-z0-9-]{0,23}$)", name))
	}
	return nil
}

// OSUserName returns the OS username for an agent slug.
// On Windows a name too long for the 20-character local user limit gets a short, stable user name (windowsUserName).
func OSUserName(name string) string {
	return osUserName(name)
}

// winUserMax is the Windows local user name limit (SAM account name).
const winUserMax = 20

// windowsUserName is prefix+name when that fits the Windows limit; otherwise the prefix, the first letters of the
// name, "-" and 5 hex digits of the name's sha1 (20 characters). "overlord-assist" is 25 with the prefix, so core
// could never create that account on Windows and Agent Chat silently ran on the main agent.
func windowsUserName(name string) string {
	u := OSUserPrefix + name
	if len(u) <= winUserMax {
		return u
	}
	sum := sha1.Sum([]byte(name))
	keep := winUserMax - len(OSUserPrefix) - 6
	return OSUserPrefix + name[:keep] + "-" + hex.EncodeToString(sum[:])[:5]
}

// HomePath returns the configured home directory path for name.
func (m *Manager) HomePath(name string) string {
	return filepath.Join(m.cfg.HomesDir, name)
}

// WorkspacePath returns the configured workspace directory path for name.
func (m *Manager) WorkspacePath(name string) string {
	return filepath.Join(m.cfg.WorkspacesDir, name)
}

// ArchivePath returns the archive tarball path for name at UTC timestamp ts.
func (m *Manager) ArchivePath(name string, ts time.Time) string {
	return filepath.Join(m.cfg.ArchiveDir, fmt.Sprintf("%s-%s.tar.gz", name, ts.UTC().Format(archiveTSFormat)))
}

// CredPath returns the DPAPI credential file path for name (used on Windows).
func (m *Manager) CredPath(name string) string {
	return filepath.Join(m.cfg.StateDir, "agents", name+".cred")
}

// Credential returns the DPAPI-protected service logon password for name on Windows.
// On Linux it returns E_UNAVAILABLE.
func (m *Manager) Credential(name string) (string, error) {
	if err := ValidateName(name); err != nil {
		return "", err
	}
	if m.cfg.SameUser {
		return "", errs.New(errs.E_UNAVAILABLE, "accounts: same-user mode has no agent credential")
	}
	if m.cfg.Helper != nil {
		return "", nil // the helper logs the account on itself (launch.as); no stored password
	}
	return m.credentialOS(name)
}

// agentDirSDDL returns the Windows SDDL string for an agent home or workspace:
// protected DACL granting full control only to SYSTEM and the agent SID, nothing inherited.
func agentDirSDDL(agentSID string) string {
	return fmt.Sprintf("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;%s)", agentSID)
}

// parentDirSDDL returns the Windows SDDL string for shared parent directories
// (agents\, ws\): protected DACL granting full control to SYSTEM and Administrators
// and non-inheriting read/traverse only to Authenticated Users.
func parentDirSDDL() string {
	return "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;;FRFX;;;AU)"
}

// credDirSDDL returns the Windows SDDL string for the core state and credential directories.
func credDirSDDL() string {
	return "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
}

// credFileSDDL returns the Windows SDDL string for an agent's DPAPI credential file.
func credFileSDDL() string {
	return "D:P(A;;FA;;;SY)(A;;FA;;;BA)"
}

// ParseGroups parses space/newline-separated group names as output by `id -nG`.
func ParseGroups(output string) []string {
	return strings.Fields(output)
}

// CheckForbiddenGroups returns E_FORBIDDEN if any group in groups is privileged.
func CheckForbiddenGroups(groups []string) error {
	for _, g := range groups {
		if _, bad := forbiddenGroupSet[g]; bad {
			return errs.New(errs.E_FORBIDDEN, fmt.Sprintf("accounts: agent user belongs to forbidden group %q", g))
		}
	}
	return nil
}

// LoadOutsidePaths loads the shared 21-path boundary test table from path.
func LoadOutsidePaths(path string) ([]OutsidePathEntry, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("accounts: read outside paths %q: %w", path, err)
	}
	var entries []OutsidePathEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		return nil, fmt.Errorf("accounts: parse outside paths %q: %w", path, err)
	}
	return entries, nil
}

// Create provisions the non-admin OS user, home, and workspace for name and appends
// an agent.created ledger event when a ledger writer is configured.
func (m *Manager) Create(ctx context.Context, name string) (Agent, error) {
	if err := ValidateName(name); err != nil {
		return Agent{}, err
	}
	if winname.Reserved(name) {
		return Agent{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("%q cannot be used as a name: Windows keeps it for itself. Choose another.", name))
	}
	if err := ctx.Err(); err != nil {
		return Agent{}, err
	}
	var ag Agent
	var err error
	switch {
	case m.cfg.SameUser:
		ag, err = m.createSameUser(name)
	case m.cfg.Helper != nil:
		ag, err = m.createViaHelper(ctx, name)
	default:
		ag, err = m.createOS(ctx, name)
	}
	if err != nil {
		return Agent{}, err
	}
	if err := m.recordCreated(ctx, ag); err != nil {
		// Roll back OS user, home, workspace, and cred file so a retry does not hit E_CONFLICT.
		var rbErr error
		switch {
		case m.cfg.SameUser:
			_, _, _, rbErr = m.removeSameUser(name, false)
		case m.cfg.Helper != nil:
			_, _, _, rbErr = m.removeViaHelper(context.WithoutCancel(ctx), name, false)
		default:
			_, _, _, rbErr = m.removeOS(context.WithoutCancel(ctx), name, false)
		}
		if rbErr != nil {
			return Agent{}, fmt.Errorf("%w (rollback failed: %v)", err, rbErr)
		}
		return Agent{}, err
	}
	return ag, nil
}

// List returns all Trellis agent accounts configured under this Manager's paths.
func (m *Manager) List(ctx context.Context) ([]Agent, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if m.cfg.SameUser {
		return m.listSameUser()
	}
	if m.cfg.Helper != nil {
		return m.listViaHelper(ctx)
	}
	return m.listOS(ctx)
}

// Remove deletes the OS user and removes its home and workspace, archiving the home
// to <ArchiveDir>/<name>-<ts>.tar.gz unless archive is false, and appends an
// agent.removed ledger event when a ledger writer is configured.
func (m *Manager) Remove(ctx context.Context, name string, archive bool) (string, error) {
	if err := ValidateName(name); err != nil {
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	var ag Agent
	var archivePath string
	var removed bool
	var err error
	switch {
	case m.cfg.SameUser:
		ag, archivePath, removed, err = m.removeSameUser(name, archive)
	case m.cfg.Helper != nil:
		ag, archivePath, removed, err = m.removeViaHelper(ctx, name, archive)
	default:
		ag, archivePath, removed, err = m.removeOS(ctx, name, archive)
	}
	if !removed {
		return "", err
	}
	// Record agent.removed whenever the OS user was deleted, even if directory/file cleanup partly failed.
	recErr := m.recordRemoved(ctx, ag, archive, archivePath)
	if err != nil {
		if recErr != nil {
			return archivePath, errors.Join(err, recErr)
		}
		return archivePath, err
	}
	if recErr != nil {
		return archivePath, recErr
	}
	return archivePath, nil
}

type agentCreatedPayload struct {
	Agent     string `json:"agent"`
	OSUser    string `json:"os_user"`
	UID       int    `json:"uid"`
	GID       int    `json:"gid"`
	Home      string `json:"home"`
	Workspace string `json:"workspace"`
	By        string `json:"by"`
}

type agentRemovedPayload struct {
	Agent       string `json:"agent"`
	OSUser      string `json:"os_user"`
	Home        string `json:"home"`
	Workspace   string `json:"workspace"`
	Archived    bool   `json:"archived"`
	ArchivePath string `json:"archive_path,omitempty"`
	By          string `json:"by"`
}

func (m *Manager) recordCreated(ctx context.Context, ag Agent) error {
	return m.appendEvent(ctx, KindAgentCreated, ag.Name, agentCreatedPayload{
		Agent:     ag.Name,
		OSUser:    ag.OSUser,
		UID:       ag.UID,
		GID:       ag.GID,
		Home:      ag.Home,
		Workspace: ag.Workspace,
		By:        m.cfg.Principal,
	})
}

func (m *Manager) recordRemoved(ctx context.Context, ag Agent, archived bool, archivePath string) error {
	return m.appendEvent(ctx, KindAgentRemoved, ag.Name, agentRemovedPayload{
		Agent:       ag.Name,
		OSUser:      ag.OSUser,
		Home:        ag.Home,
		Workspace:   ag.Workspace,
		Archived:    archived,
		ArchivePath: archivePath,
		By:          m.cfg.Principal,
	})
}

func (m *Manager) appendEvent(ctx context.Context, kind, agentID string, payload any) error {
	if m.cfg.Ledger == nil {
		return nil
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("accounts: marshal %s payload: %w", kind, err)
	}
	canon, err := jcs.Transform(raw)
	if err != nil {
		return fmt.Errorf("accounts: canonicalize %s payload: %w", kind, err)
	}
	_, err = m.cfg.Ledger.Append(ctx, []ledger.Event{{
		Kind:        kind,
		Principal:   m.cfg.Principal,
		Sensitivity: ledger.SensitivityInternal,
		AgentID:     agentID,
		Payload:     canon,
	}})
	if err != nil {
		return fmt.Errorf("accounts: append %s event: %w", kind, err)
	}
	return nil
}

// parsePasswdAgents extracts trellis-a-<name> entries matching homesDir from /etc/passwd text.
func parsePasswdAgents(r io.Reader, homesDir, workspacesDir string) ([]Agent, error) {
	var agents []Agent
	sc := bufio.NewScanner(r)
	cleanHomes := filepath.Clean(homesDir)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, ":")
		if len(fields) < 7 {
			continue
		}
		user := fields[0]
		if !strings.HasPrefix(user, OSUserPrefix) {
			continue
		}
		name := strings.TrimPrefix(user, OSUserPrefix)
		if err := ValidateName(name); err != nil {
			continue
		}
		wantHome := filepath.Join(cleanHomes, name)
		if filepath.Clean(fields[5]) != wantHome {
			continue
		}
		uid, err := strconv.Atoi(fields[2])
		if err != nil {
			continue
		}
		gid, err := strconv.Atoi(fields[3])
		if err != nil {
			continue
		}
		agents = append(agents, Agent{
			Name:      name,
			OSUser:    user,
			UID:       uid,
			GID:       gid,
			Home:      wantHome,
			Workspace: filepath.Join(workspacesDir, name),
		})
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("accounts: scan passwd: %w", err)
	}
	sort.Slice(agents, func(i, j int) bool {
		return agents[i].Name < agents[j].Name
	})
	return agents, nil
}

// archiveHomeDir writes a gzipped tar archive of homeDir into archiveDir as
// <name>-<ts>.tar.gz (or <name>-<ts>-<n>.tar.gz on same-second collision).
func archiveHomeDir(homeDir, archiveDir, name string, ts time.Time) (string, error) {
	if err := os.MkdirAll(archiveDir, 0o755); err != nil {
		return "", fmt.Errorf("accounts: create archive dir %q: %w", archiveDir, err)
	}

	dstFile, dstPath, err := openUniqueArchiveFile(archiveDir, name, ts)
	if err != nil {
		return "", err
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = dstFile.Close()
			_ = os.Remove(dstPath)
		}
	}()

	gz := gzip.NewWriter(dstFile)
	tw := tar.NewWriter(gz)

	if err := writeDirToTar(tw, homeDir, name); err != nil {
		_ = tw.Close()
		_ = gz.Close()
		return "", err
	}
	if err := tw.Close(); err != nil {
		_ = gz.Close()
		return "", fmt.Errorf("accounts: close tar writer: %w", err)
	}
	if err := gz.Close(); err != nil {
		return "", fmt.Errorf("accounts: close gzip writer: %w", err)
	}
	if err := dstFile.Close(); err != nil {
		return "", fmt.Errorf("accounts: close archive file: %w", err)
	}
	cleanup = false
	return dstPath, nil
}

func openUniqueArchiveFile(archiveDir, name string, ts time.Time) (*os.File, string, error) {
	stamp := ts.UTC().Format(archiveTSFormat)
	for i := 0; i < 1000; i++ {
		filename := fmt.Sprintf("%s-%s.tar.gz", name, stamp)
		if i > 0 {
			filename = fmt.Sprintf("%s-%s-%d.tar.gz", name, stamp, i)
		}
		p := filepath.Join(archiveDir, filename)
		f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil {
			return f, p, nil
		}
		if !os.IsExist(err) {
			return nil, "", fmt.Errorf("accounts: create archive %q: %w", p, err)
		}
	}
	return nil, "", errs.New(errs.E_CONFLICT, "accounts: exhausted unique archive filenames")
}

func writeDirToTar(tw *tar.Writer, rootDir, prefix string) error {
	return writeDirToTarOS(tw, rootDir, prefix)
}
