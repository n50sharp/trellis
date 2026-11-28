// Package proc implements the core.v1 methods proc.launch, proc.signal and proc.list
// for kind "agent" (specs/003-m1-agent-thinks T024; stories E05-S01, E27-S01, E18-S03).
//
// Specification references:
//   - docs/spec/05-design.md section 2.1 (endpoint per caller, caller identity checked
//     against the launch record) and section 2.2 rows proc.launch, proc.signal, proc.list
//   - docs/spec/03-architecture.md K1 (process supervisor) and K3 (sandbox)
//   - schema/v1/aux-api.json transport.agent_bus (T024b: the core brokers the bus over
//     the agent endpoint, internal/bus; launches carry no bus path)
//   - schema/v1/events.json proc.signaled
//
// Nothing but the pinned Node runtime running a script from the ACTIVE aux slot can be
// launched as an agent. Each agent gets its own core endpoint, opened on its first launch
// and closed when its last launch exits; a caller on it is "agent:<name>" only when its
// OS identity is the agent user and its pid is a running launch of that agent or a
// descendant of one.
package proc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

// KindAgent is the only proc.launch kind in M1.
const KindAgent = "agent"

// EventProcSignaled is appended for every successful proc.signal (schema/v1/events.json).
const EventProcSignaled = "proc.signaled"

// Core-set environment keys; a caller may not supply them.
const (
	EnvAgent      = "TRELLIS_AGENT"
	EnvCoreSocket = "TRELLIS_CORE_SOCKET"
	EnvWorkspace  = "TRELLIS_WORKSPACE"
	EnvLaunchID   = "TRELLIS_LAUNCH_ID" // set by the supervisor, which allocates the id
)

// maxListLimit caps one proc.list page (docs/spec/05-design.md section 1).
const maxListLimit = 500

var envKeyPattern = regexp.MustCompile(`^TRELLIS_[A-Z_]+$`)

// Launcher is the part of *supervisor.Launcher the service uses.
type Launcher interface {
	Launch(ctx context.Context, spec supervisor.Spec) (*supervisor.Launch, error)
	Lookup(pid int) (*supervisor.Launch, bool)
	Get(id string) (*supervisor.Launch, bool)
	Signal(id string, sig supervisor.Signal) error
	List() []*supervisor.Launch
	Watch(id string) (<-chan supervisor.ExitEvent, error)
}

// Accounts is the part of *accounts.Manager the service uses.
type Accounts interface {
	List(ctx context.Context) ([]accounts.Agent, error)
	HomePath(name string) string
	WorkspacePath(name string) string
	Credential(name string) (string, error)
}

// ServeFunc serves one per-agent endpoint until ctx ends or ln closes, resolving every
// caller with principal ((*api.Server).ServeWith).
type ServeFunc func(ctx context.Context, ln api.Listener, principal func(api.Peer) (string, error)) error

// ProcInfo is what the Linux pid-ancestry walk needs about one process.
type ProcInfo struct {
	PPID  int
	Start uint64 // monotonic start stamp (Linux: clock ticks since boot; Windows: FILETIME)
}

// Service implements proc.launch, proc.signal and proc.list.
type Service struct {
	Launcher Launcher
	Accounts Accounts
	Ledger   *ledger.Writer
	Serve    ServeFunc

	// NodeExe is the only executable an agent launch may run (argv[0]).
	NodeExe string
	// AuxRoot returns the directory of the ACTIVE aux slot; argv[1] must be a file in it.
	AuxRoot func() string
	// Gate refuses launches while the stop switch is set (E_STOPPED); the launcher's own
	// Gate checks again.
	Gate func() error

	// Linux sandbox (K3): the mechanism probed from sandbox.toml and the trellisd binary
	// used for `sandbox-exec` (empty: the running executable). ExtraReadOnly paths are
	// added to the view. Unused on Windows (ACLs, Job Object and WFP fence instead).
	Sandbox sandbox.Mechanism
	// SameUser (R33 card 2): agents run as the user running core. No account, no Credential/CreateProcessAsUser,
	// no chown of the agent socket; Linux launches unwrapped (and logs once) when no sandbox mechanism works.
	SameUser bool
	ACL      interface {
		ApplyACL(ctx context.Context, path, account, rights string) error
	} // admin helper: socket access when chown is refused
	noSandboxOnce sync.Once
	SelfExe       string
	ExtraReadOnly []string

	// CoreDir holds per-agent sockets (Linux, default /run/trellis/core).
	CoreDir string

	// PaneTunnel starts the per-pane CONNECT tunnel on loopback for kind pane (nil: the caller
	// passes proxy_port). bind names it with the launch id; stop runs when the pane exits.
	PaneTunnel func(agent, origin string) (port int, token string, bind func(paneID string), stop func(), err error)

	// Stdout and Stderr receive the agents' output (nil: discarded).
	Stdout io.Writer
	Stderr io.Writer
	// Ctx bounds every per-agent endpoint (nil: background).
	Ctx context.Context
	// Logf receives endpoint errors (nil: dropped).
	Logf func(format string, args ...any)

	// Test hooks: listen opens an agent endpoint; peerCheck replaces the per-OS pid
	// check (peerIsLaunchOS); procInfo reads one process (Linux ancestry walk);
	// jobMember tests Job Object membership (Windows, jobMemberOS).
	listen    func(ag accounts.Agent, endpoint string) (api.Listener, func(api.Peer) error, error)
	peerCheck func(pid int, principal string) bool
	procInfo  func(pid int) (ProcInfo, error)
	jobMember JobMemberFunc

	mu        sync.Mutex
	endpoints map[string]*endpoint
	meta      map[string]launchMeta
}

type launchMeta struct {
	agent    string
	endpoint string
}

type endpoint struct {
	agent  string
	path   string
	ln     api.Listener
	cancel context.CancelFunc
	done   chan struct{}
	refs   int
	// closing is set by the last release while the listener is still being closed;
	// acquire waits on done instead of reusing the dying endpoint.
	closing bool
}

// LaunchParams are the proc.launch params (docs/spec/05-design.md section 2.2).
type LaunchParams struct {
	Kind        string            `json:"kind"`
	OwnerAgent  string            `json:"owner_agent"`
	ManifestRef string            `json:"manifest_ref,omitempty"`
	Argv        []string          `json:"argv"`
	Env         map[string]string `json:"env,omitempty"`
	Caps        supervisor.Caps   `json:"caps,omitempty"`
	AppOrigin   string            `json:"app_origin,omitempty"` // kind pane (spec 008 O8c)
	Viewport    *Viewport         `json:"viewport,omitempty"`   // kind pane
	ProxyPort   int               `json:"proxy_port,omitempty"` // kind pane: the pane's CONNECT tunnel port
}

// LaunchResult is the proc.launch result.
type LaunchResult struct {
	LaunchID   string `json:"launch_id"`
	Endpoint   string `json:"endpoint"`
	PID        int    `json:"pid"`
	OSUser     string `json:"os_user"`
	ProxyToken string `json:"proxy_token,omitempty"` // kind pane: authenticates its CONNECT tunnel
}

// SignalParams are the proc.signal params.
type SignalParams struct {
	LaunchID string `json:"launch_id"`
	Signal   string `json:"signal"`
}

// SignalResult is the proc.signal result.
type SignalResult struct {
	OK bool `json:"ok"`
}

// ListFilter narrows proc.list.
type ListFilter struct {
	OwnerAgent string `json:"owner_agent,omitempty"`
	State      string `json:"state,omitempty"`
	Kind       string `json:"kind,omitempty"`
}

// ListParams are the proc.list params.
type ListParams struct {
	Filter ListFilter `json:"filter"`
	Limit  int        `json:"limit,omitempty"`
	Cursor string     `json:"cursor,omitempty"`
}

// Record is one launch record as proc.list returns it: never a password or env.
type Record struct {
	LaunchID   string                 `json:"launch_id"`
	PID        int                    `json:"pid"`
	Principal  string                 `json:"principal"`
	Kind       string                 `json:"kind"`
	OwnerAgent string                 `json:"owner_agent,omitempty"`
	OSUser     string                 `json:"os_user"`
	Exe        string                 `json:"exe"`
	StartedAt  time.Time              `json:"started_at"`
	State      string                 `json:"state"`
	EndedAt    *time.Time             `json:"ended_at,omitempty"`
	ExitCode   *int                   `json:"exit_code,omitempty"`
	Caps       supervisor.AppliedCaps `json:"caps"`
	Endpoint   string                 `json:"endpoint,omitempty"`
}

// ListResult is the proc.list result.
type ListResult struct {
	Launches   []Record `json:"launches"`
	NextCursor string   `json:"next_cursor,omitempty"`
}

func badRequest(format string, args ...any) *errs.Error {
	return errs.New(errs.E_BAD_REQUEST, "proc: "+fmt.Sprintf(format, args...))
}

func asErr(err error) *errs.Error {
	if err == nil {
		return nil
	}
	var e *errs.Error
	if errors.As(err, &e) {
		return e
	}
	return errs.New(errs.E_INTERNAL, "proc: "+err.Error())
}

func decode(raw json.RawMessage, v any, method string) *errs.Error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	if err := json.Unmarshal(raw, v); err != nil {
		return badRequest("invalid %s params: %v", method, err)
	}
	return nil
}

// Register adds proc.launch, proc.signal and proc.list to srv.
func (s *Service) Register(srv *api.Server) {
	srv.Handle("proc.launch", s.handleLaunch)
	srv.Handle("proc.signal", s.handleSignal)
	srv.Handle("proc.list", s.handleList)
}

func (s *Service) handleLaunch(ctx context.Context, _ string, raw json.RawMessage) (any, *errs.Error) {
	var p LaunchParams
	if e := decode(raw, &p, "proc.launch"); e != nil {
		return nil, e
	}
	return s.Launch(ctx, p)
}

func (s *Service) handleSignal(ctx context.Context, principal string, raw json.RawMessage) (any, *errs.Error) {
	var p SignalParams
	if e := decode(raw, &p, "proc.signal"); e != nil {
		return nil, e
	}
	return s.Signal(ctx, principal, p)
}

func (s *Service) handleList(_ context.Context, _ string, raw json.RawMessage) (any, *errs.Error) {
	var p ListParams
	if e := decode(raw, &p, "proc.list"); e != nil {
		return nil, e
	}
	return s.List(p)
}

// launchPlan is a validated launch request.
type launchPlan struct {
	agent    accounts.Agent
	nodeExe  string
	script   string
	auxRoot  string
	argv     []string
	env      map[string]string
	endpoint string
}

// validate applies every proc.launch rule that does not need the OS.
func (s *Service) validate(ctx context.Context, p LaunchParams) (*launchPlan, *errs.Error) {
	if p.Kind == KindPane {
		return s.validatePane(p) // pane.go (spec 008 O8e)
	}
	if p.Kind != KindAgent {
		return nil, badRequest("kind %q is not in M1 (only %q)", p.Kind, KindAgent)
	}
	if err := accounts.ValidateName(p.OwnerAgent); err != nil {
		return nil, asErr(err)
	}
	if s.Accounts == nil || s.Launcher == nil {
		return nil, errs.New(errs.E_UNAVAILABLE, "proc: service not configured")
	}
	ag, e := s.findAgent(ctx, p.OwnerAgent)
	if e != nil {
		return nil, e
	}
	if len(p.Argv) < 2 {
		return nil, badRequest("argv must be [node, <script in the active aux slot>, args...]")
	}
	for i, a := range p.Argv {
		if strings.ContainsRune(a, 0) {
			return nil, badRequest("argv[%d] contains NUL", i)
		}
	}
	nodeExe := strings.TrimSpace(s.NodeExe)
	if nodeExe == "" {
		return nil, errs.New(errs.E_UNAVAILABLE, "proc: no node runtime configured")
	}
	if !samePath(p.Argv[0], nodeExe) {
		return nil, badRequest("argv[0] %q is not the configured node runtime %q", p.Argv[0], nodeExe)
	}
	auxRoot := ""
	if s.AuxRoot != nil {
		auxRoot = strings.TrimSpace(s.AuxRoot())
	}
	if auxRoot == "" {
		return nil, errs.New(errs.E_UNAVAILABLE, "proc: no active aux slot")
	}
	script, rootReal, e := scriptInSlot(p.Argv[1], auxRoot)
	if e != nil {
		return nil, e
	}
	if e := validateCaps(p.Caps); e != nil {
		return nil, e
	}

	endpointPath := agentEndpoint(s.coreDir(), p.OwnerAgent)
	env := map[string]string{}
	for k, v := range p.Env {
		if !envKeyPattern.MatchString(k) {
			return nil, badRequest("env key %q not allowed (only ^TRELLIS_[A-Z_]+$)", k)
		}
		switch k {
		case EnvAgent, EnvCoreSocket, EnvWorkspace, EnvLaunchID:
			return nil, badRequest("env key %q is set by the core", k)
		}
		if strings.ContainsRune(v, 0) {
			return nil, badRequest("env %s contains NUL", k)
		}
		env[k] = v
	}
	env[EnvAgent] = p.OwnerAgent
	env[EnvCoreSocket] = endpointPath
	env[EnvWorkspace] = ag.Workspace
	for k, v := range osEnv(ag) {
		env[k] = v
	}

	return &launchPlan{
		agent:    ag,
		nodeExe:  nodeExe,
		script:   script,
		auxRoot:  rootReal,
		argv:     append([]string{nodeExe, script}, p.Argv[2:]...),
		env:      env,
		endpoint: endpointPath,
	}, nil
}

// validateCaps rejects negative or out-of-range resource caps.
func validateCaps(c supervisor.Caps) *errs.Error {
	if c.MemBytes < 0 || c.Procs < 0 || c.CPUPct < 0 || c.CPUPct > 100*runtime.NumCPU() {
		return badRequest("caps out of range: %+v", c)
	}
	return nil
}

func (s *Service) findAgent(ctx context.Context, name string) (accounts.Agent, *errs.Error) {
	agents, err := s.Accounts.List(ctx)
	if err != nil {
		return accounts.Agent{}, errs.New(errs.E_INTERNAL, fmt.Sprintf("proc: list agents: %v", err))
	}
	for _, ag := range agents {
		if ag.Name == name {
			if ag.Home == "" {
				ag.Home = s.Accounts.HomePath(name)
			}
			if ag.Workspace == "" {
				ag.Workspace = s.Accounts.WorkspacePath(name)
			}
			if ag.OSUser == "" && !s.SameUser {
				ag.OSUser = accounts.OSUserName(name)
			}
			return ag, nil
		}
	}
	return accounts.Agent{}, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("proc: agent %q does not exist", name))
}

// scriptInSlot resolves script and requires a regular file inside the active slot.
func scriptInSlot(script, auxRoot string) (string, string, *errs.Error) {
	if !filepath.IsAbs(script) {
		return "", "", badRequest("argv[1] %q must be an absolute path in the active aux slot", script)
	}
	rootReal, err := filepath.EvalSymlinks(auxRoot)
	if err != nil {
		return "", "", errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("proc: active aux slot %q: %v", auxRoot, err))
	}
	real, err := filepath.EvalSymlinks(script)
	if err != nil {
		return "", "", badRequest("argv[1] %q: %v", script, err)
	}
	rel, err := filepath.Rel(rootReal, real)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", "", badRequest("argv[1] %q is not a file in the active aux slot %q", script, auxRoot)
	}
	fi, err := os.Stat(real)
	if err != nil || !fi.Mode().IsRegular() {
		return "", "", badRequest("argv[1] %q is not a regular file", script)
	}
	return real, rootReal, nil
}

func samePath(a, b string) bool {
	a, b = filepath.Clean(strings.TrimSpace(a)), filepath.Clean(strings.TrimSpace(b))
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

func (s *Service) coreDir() string {
	if strings.TrimSpace(s.CoreDir) != "" {
		return filepath.Clean(s.CoreDir)
	}
	return defaultCoreDir
}

func (s *Service) logf(format string, args ...any) {
	if s.Logf != nil {
		s.Logf(format, args...)
	}
}

// Launch implements proc.launch.
func (s *Service) Launch(ctx context.Context, p LaunchParams) (*LaunchResult, *errs.Error) {
	if ctx == nil {
		ctx = context.Background()
	}
	plan, e := s.validate(ctx, p)
	if e != nil {
		return nil, e
	}
	if s.Gate != nil {
		if err := s.Gate(); err != nil {
			return nil, asErr(err)
		}
	}
	if p.Kind == KindPane {
		return s.launchPane(plan)
	}

	ep, err := s.acquire(plan.agent, plan.endpoint)
	if err != nil {
		return nil, asErr(err)
	}
	spec, err := s.buildSpec(plan, p.Caps)
	if err != nil {
		s.release(ep)
		return nil, asErr(err)
	}
	l, err := s.Launcher.Launch(ctx, spec)
	if err != nil {
		s.release(ep)
		return nil, asErr(err)
	}

	s.mu.Lock()
	if s.meta == nil {
		s.meta = make(map[string]launchMeta)
	}
	s.meta[l.ID] = launchMeta{agent: plan.agent.Name, endpoint: plan.endpoint}
	s.mu.Unlock()

	ch, werr := s.Launcher.Watch(l.ID)
	if werr != nil {
		// Without an exit notification the endpoint could outlive the agent; fail closed.
		_ = s.Launcher.Signal(l.ID, supervisor.SignalKill)
		s.release(ep)
		return nil, asErr(werr)
	}
	go func() {
		<-ch
		s.release(ep)
	}()

	return &LaunchResult{
		LaunchID: l.ID,
		Endpoint: plan.endpoint,
		PID:      l.PID,
		OSUser:   plan.agent.OSUser,
	}, nil
}

func envList(env map[string]string) []string {
	keys := make([]string, 0, len(env))
	for k := range env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		out = append(out, k+"="+env[k])
	}
	return out
}

// acquire returns the agent's endpoint, opening it on first use, with one more reference.
func (s *Service) acquire(ag accounts.Agent, path string) (*endpoint, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.endpoints == nil {
		s.endpoints = make(map[string]*endpoint)
	}
	for {
		ep, ok := s.endpoints[ag.Name]
		if !ok {
			break
		}
		if !ep.closing {
			ep.refs++
			return ep, nil
		}
		// The last launch is closing this endpoint: wait for the listener to be gone,
		// then open a fresh one (the old path is free again).
		s.mu.Unlock()
		<-ep.done
		s.mu.Lock()
		if s.endpoints[ag.Name] == ep {
			delete(s.endpoints, ag.Name)
		}
	}
	if s.Serve == nil {
		return nil, errs.New(errs.E_UNAVAILABLE, "proc: no API server for agent endpoints")
	}
	listen := s.listen
	if listen == nil {
		listen = s.listenOS
	}
	ln, peerOK, err := listen(ag, path)
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("proc: open endpoint %s: %v", path, err))
	}
	base := s.Ctx
	if base == nil {
		base = context.Background()
	}
	ctx, cancel := context.WithCancel(base)
	ep := &endpoint{agent: ag.Name, path: path, ln: ln, cancel: cancel, done: make(chan struct{}), refs: 1}
	principal := s.agentPrincipal(ag.Name, peerOK)
	go func() {
		defer close(ep.done)
		if err := s.Serve(ctx, ln, principal); err != nil {
			s.logf("proc: endpoint %s: %v", path, err)
		}
	}()
	s.endpoints[ag.Name] = ep
	return ep, nil
}

// release drops one reference; the last one closes the endpoint. The endpoint stays in
// the map, marked closing, until its listener is closed, so a launch of the same agent in
// that gap waits for the close (acquire) instead of failing to listen on a busy path.
func (s *Service) release(ep *endpoint) {
	s.mu.Lock()
	ep.refs--
	last := ep.refs <= 0
	if last {
		ep.closing = true
	}
	s.mu.Unlock()
	if !last {
		return
	}
	ep.cancel()
	_ = ep.ln.Close()
	<-ep.done
	s.mu.Lock()
	if s.endpoints[ep.agent] == ep {
		delete(s.endpoints, ep.agent)
	}
	s.mu.Unlock()
}

// EndpointOpen reports whether agent currently has an open endpoint (tests, doctor).
func (s *Service) EndpointOpen(agent string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	ep, ok := s.endpoints[agent]
	return ok && !ep.closing
}

// Running reports whether launchID is a running agent launch of agent (bus.attach,
// internal/bus).
func (s *Service) Running(agent, launchID string) bool {
	if s.Launcher == nil || strings.TrimSpace(agent) == "" || strings.TrimSpace(launchID) == "" {
		return false
	}
	l, ok := s.Launcher.Get(launchID)
	return ok && l.Kind == supervisor.KindAgent && l.Principal == "agent:"+agent && l.State == supervisor.StateRunning
}

// agentPrincipal resolves callers of agent's endpoint: the OS identity check of the
// transport (uid or SID) and then the per-OS pid check against the launch records
// (Linux: parent walk to the launched pid; Windows: IsProcessInJob on the launch's
// Job Object).
func (s *Service) agentPrincipal(agent string, peerOK func(api.Peer) error) func(api.Peer) (string, error) {
	principal := "agent:" + agent
	return func(p api.Peer) (string, error) {
		if peerOK == nil {
			return "", errors.New("proc: no peer identity check")
		}
		if err := peerOK(p); err != nil {
			return "", err
		}
		check := s.peerCheck
		if check == nil {
			check = s.peerIsLaunchOS
		}
		if !check(p.PID, principal) {
			return "", fmt.Errorf("proc: pid %d is not a running launch of %s", p.PID, principal)
		}
		return principal, nil
	}
}

// maxAncestry bounds the parent walk (bwrap adds two levels; node workers a few more).
const maxAncestry = 32

// pidIsLaunchOf walks pid's parents until it reaches a verified running launch record.
// It is true only when that launch belongs to principal. Every parent must have started
// no later than its child, so a recycled pid can never adopt a stranger.
func (s *Service) pidIsLaunchOf(pid int, principal string) bool {
	info := s.procInfo
	if info == nil {
		info = procInfoOS
	}
	cur := pid
	var childStart uint64
	for depth := 0; depth < maxAncestry && cur > 0; depth++ {
		pi, err := info(cur)
		if err != nil {
			return false
		}
		if depth > 0 && pi.Start > childStart {
			return false
		}
		if l, ok := s.Launcher.Lookup(cur); ok {
			return l.Kind == supervisor.KindAgent && l.Principal == principal && l.State == supervisor.StateRunning
		}
		if pi.PPID == cur || pi.PPID <= 0 {
			return false
		}
		childStart = pi.Start
		cur = pi.PPID
	}
	return false
}

// JobMemberFunc reports whether clientPID belongs to the Job Object of the process
// launchPID (Windows: IsProcessInJob). stillLaunch is called once the implementation
// holds a handle on launchPID (so the pid cannot be recycled) and must confirm that
// launchPID is still the recorded running launch.
type JobMemberFunc func(clientPID, launchPID int, stillLaunch func() bool) (bool, error)

// pidInLaunchJob is the Windows pid check (docs/spec/05-design.md section 2.1): pid
// passes only when it is inside the Job Object of a running agent launch of principal.
// Job membership, not ancestry: a process in the job passes whoever its parent is, and
// nothing outside the job (so nothing free of the Job limits) ever does.
func (s *Service) pidInLaunchJob(pid int, principal string) bool {
	if pid <= 0 || s.Launcher == nil {
		return false
	}
	member := s.jobMember
	if member == nil {
		member = jobMemberOS
	}
	for _, l := range s.Launcher.List() {
		if l == nil || l.Kind != supervisor.KindAgent || l.Principal != principal || l.State != supervisor.StateRunning || l.PID <= 0 {
			continue
		}
		id, lpid := l.ID, l.PID
		still := func() bool {
			cur, ok := s.Launcher.Lookup(lpid)
			return ok && cur.ID == id && cur.Kind == supervisor.KindAgent && cur.Principal == principal && cur.State == supervisor.StateRunning
		}
		if ok, err := member(pid, lpid, still); err == nil && ok {
			return true
		}
	}
	return false
}

// Signal implements proc.signal and appends proc.signaled.
func (s *Service) Signal(ctx context.Context, by string, p SignalParams) (*SignalResult, *errs.Error) {
	if s.Launcher == nil {
		return nil, errs.New(errs.E_UNAVAILABLE, "proc: service not configured")
	}
	if strings.TrimSpace(p.LaunchID) == "" {
		return nil, badRequest("launch_id is required")
	}
	sig := supervisor.Signal(p.Signal)
	switch sig {
	case supervisor.SignalPause, supervisor.SignalResume, supervisor.SignalStop, supervisor.SignalKill:
	default:
		return nil, badRequest("signal %q must be pause|resume|stop|kill", p.Signal)
	}
	l, ok := s.Launcher.Get(p.LaunchID)
	if !ok {
		return nil, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("proc: launch %q not found", p.LaunchID))
	}
	if l.Kind != supervisor.KindAgent {
		return nil, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("proc: launch %q is kind %q; proc.signal handles agent launches", p.LaunchID, l.Kind))
	}
	if err := s.Launcher.Signal(p.LaunchID, sig); err != nil {
		return nil, asErr(err)
	}
	if err := s.recordSignaled(ctx, *l, sig, by); err != nil {
		return nil, asErr(err)
	}
	return &SignalResult{OK: true}, nil
}

type procSignaledPayload struct {
	LaunchID  string `json:"launch_id"`
	Principal string `json:"principal"`
	Signal    string `json:"signal"`
	By        string `json:"by"`
}

func (s *Service) recordSignaled(ctx context.Context, l supervisor.Launch, sig supervisor.Signal, by string) error {
	if s.Ledger == nil {
		return nil
	}
	payload := procSignaledPayload{LaunchID: l.ID, Principal: l.Principal, Signal: string(sig), By: by}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	digest, err := audit.ActionDigest(json.RawMessage(body))
	if err != nil {
		return err
	}
	var obj map[string]any
	if err := json.Unmarshal(body, &obj); err != nil {
		return err
	}
	obj["audit"] = audit.Audit{Actor: by, OSUser: l.OSUser, PID: l.PID, Exe: l.Exe, ActionDigest: digest}
	full, err := json.Marshal(obj)
	if err != nil {
		return err
	}
	canon, err := jcs.Transform(full)
	if err != nil {
		return err
	}
	_, err = s.Ledger.Append(ctx, []ledger.Event{{
		Kind:        EventProcSignaled,
		Principal:   by,
		Sensitivity: ledger.SensitivityInternal,
		AgentID:     strings.TrimPrefix(l.Principal, "agent:"),
		Payload:     canon,
	}})
	if err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("proc: ledger append %s: %v", EventProcSignaled, err))
	}
	return nil
}

// List implements proc.list.
func (s *Service) List(p ListParams) (*ListResult, *errs.Error) {
	if s.Launcher == nil {
		return nil, errs.New(errs.E_UNAVAILABLE, "proc: service not configured")
	}
	switch p.Filter.State {
	case "", supervisor.StateRunning, supervisor.StateExited:
	default:
		return nil, badRequest("filter.state %q must be running|exited", p.Filter.State)
	}
	limit := p.Limit
	if limit < 0 || limit > maxListLimit {
		return nil, badRequest("limit %d must be 1..%d", limit, maxListLimit)
	}
	if limit == 0 {
		limit = maxListLimit
	}

	s.mu.Lock()
	meta := make(map[string]launchMeta, len(s.meta))
	for k, v := range s.meta {
		meta[k] = v
	}
	s.mu.Unlock()

	out := ListResult{Launches: []Record{}}
	started := p.Cursor == ""
	for _, l := range s.Launcher.List() {
		if !started {
			started = l.ID == p.Cursor
			continue
		}
		owner := ""
		if l.Kind == supervisor.KindAgent {
			owner = strings.TrimPrefix(l.Principal, "agent:")
		}
		if p.Filter.OwnerAgent != "" && owner != p.Filter.OwnerAgent {
			continue
		}
		if p.Filter.State != "" && l.State != p.Filter.State {
			continue
		}
		if p.Filter.Kind != "" && l.Kind != p.Filter.Kind {
			continue
		}
		if len(out.Launches) == limit {
			out.NextCursor = out.Launches[len(out.Launches)-1].LaunchID
			break
		}
		m := meta[l.ID]
		out.Launches = append(out.Launches, Record{
			LaunchID:   l.ID,
			PID:        l.PID,
			Principal:  l.Principal,
			Kind:       l.Kind,
			OwnerAgent: owner,
			OSUser:     l.OSUser,
			Exe:        l.Exe,
			StartedAt:  l.StartedAt,
			State:      l.State,
			EndedAt:    l.EndedAt,
			ExitCode:   l.ExitCode,
			Caps:       l.Caps,
			Endpoint:   m.endpoint,
		})
	}
	if !started {
		return nil, badRequest("unknown cursor %q", p.Cursor)
	}
	return &out, nil
}
