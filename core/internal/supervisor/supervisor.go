// Package supervisor manages child processes (aux, agents, plugins), launch records,
// OS-verified peer PID lookups, resource caps, and heartbeat-driven restarts.
//
// Specification references:
//   - docs/spec/05-design.md section 6.3 (Core Go internal/supervisor)
//   - docs/spec/05-design.md section 2.1 (Caller identity: peer pid checked against launch record)
//   - docs/spec/05-design.md section 3.1, 3.2 (launches and ledger events)
//   - docs/spec/03-architecture.md section 5.1 K1 (Process supervisor)
//   - docs/spec/01-prd.md stories E05-S01, E02-S07, E15-S04, E27-S01
package supervisor

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/user"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

// Process kinds supported by Spec.Kind.
const (
	KindAux    = "aux"
	KindAgent  = "agent"
	KindPlugin = "plugin"
)

// Signals accepted by Launcher.Signal (docs/spec/05-design.md section 2.2 proc.signal).
type Signal string

const (
	SignalPause  Signal = "pause"
	SignalResume Signal = "resume"
	SignalStop   Signal = "stop"
	SignalKill   Signal = "kill"
)

// Launch lifecycle states.
const (
	StateRunning = "running"
	StateExited  = "exited"
)

// Supervisor ledger event kinds (schema/v1/events.json).
const (
	EventProcLaunched  = "proc.launched"
	EventProcExited    = "proc.exited"
	EventProcRestarted = "proc.restarted"
	EventProcCrashloop = "proc.crashloop"
)

// Caps specifies requested resource limits for a launched process.
type Caps struct {
	MemBytes int64 `json:"mem_bytes,omitempty"`
	Procs    int64 `json:"procs,omitempty"`
	CPUPct   int   `json:"cpu_pct,omitempty"`
}

func (c Caps) anyRequested() bool {
	return c.MemBytes > 0 || c.Procs > 0 || c.CPUPct > 0
}

// AppliedCaps reports the resource limits actually enforced by the OS on a launch.
// It never fails open silently: when requested caps cannot be applied, Enforced is false
// and Note explains why (e.g. "caps not enforced: ...").
type AppliedCaps struct {
	MemBytes   int64  `json:"mem_bytes,omitempty"`
	Procs      int64  `json:"procs,omitempty"`
	CPUPct     int    `json:"cpu_pct,omitempty"`
	Enforced   bool   `json:"enforced"`
	CgroupPath string `json:"cgroup_path,omitempty"`
	Note       string `json:"note,omitempty"`
}

// Spec describes how to launch a supervised process.
type Spec struct {
	Principal  string
	Kind       string
	OSUser     string
	SameUser   bool   // run as the user running core: no Credential (Linux), no CreateProcessAsUser (Windows); OSUser is informational
	Password   string `json:"-"` // Windows logon password; never logged or stored in records/events.
	Exe        string
	Args       []string
	Env        []string // Fixed environment; never inherited from parent.
	Dir        string
	Caps       Caps
	Stdout     io.Writer
	Stderr     io.Writer
	ExtraFiles []*os.File `json:"-"` // fds 3+ like exec.Cmd.ExtraFiles: pane CDP pipes (spec 008 O8e, T086)
}

// Launch is the immutable/tracked launch record for a process.
type Launch struct {
	ID        string      `json:"id"`
	PID       int         `json:"pid"`
	Principal string      `json:"principal"`
	Kind      string      `json:"kind"`
	OSUser    string      `json:"os_user"`
	Exe       string      `json:"exe"`
	StartedAt time.Time   `json:"started_at"`
	Caps      AppliedCaps `json:"caps"`
	State     string      `json:"state"`
	EndedAt   *time.Time  `json:"ended_at,omitempty"`
	ExitCode  *int        `json:"exit_code,omitempty"`
}

// ExitEvent is emitted by Watch when a launched process terminates.
type ExitEvent struct {
	LaunchID  string    `json:"launch_id"`
	PID       int       `json:"pid"`
	Principal string    `json:"principal"`
	ExitCode  int       `json:"exit_code"`
	Signal    string    `json:"signal,omitempty"`
	Err       error     `json:"-"`
	ExitedAt  time.Time `json:"exited_at"`
}

// ProcessLauncher abstracts process launch/control for Keeper.
type ProcessLauncher interface {
	Launch(ctx context.Context, spec Spec) (*Launch, error)
	Lookup(pid int) (*Launch, bool)
	Signal(id string, sig Signal) error
	List() []*Launch
	Watch(id string) (<-chan ExitEvent, error)
}

type launchRecord struct {
	launch       Launch
	handle       *platformHandle
	remote       bool // started by the admin helper: handle is nil
	exited       bool
	exitEvent    *ExitEvent
	signalReason string
	watchers     []chan ExitEvent
}

// LauncherOption configures a Launcher.
type LauncherOption func(*Launcher)

// WithLedger attaches a ledger writer so launch and exit events are recorded.
func WithLedger(w *ledger.Writer) LauncherOption {
	return func(l *Launcher) {
		l.ledger = w
	}
}

// WithCgroupRoot overrides the Linux cgroup v2 root (default /sys/fs/cgroup/trellis-agents.slice).
func WithCgroupRoot(root string) LauncherOption {
	return func(l *Launcher) {
		if strings.TrimSpace(root) != "" {
			l.cgroupRoot = root
		}
	}
}

// WithSameUser makes every launch run as the user running core (R33 card 2): no setuid/Credential on Linux, no
// CreateProcessAsUser on Windows. Caps, process group, Job Object and the sandbox wrapper are unchanged.
func WithSameUser() LauncherOption {
	return func(l *Launcher) { l.sameUser = true }
}

// Configure applies options to a Launcher built earlier (serve picks same-user / helper mode after it exists).
// Call it before the first Launch.
func (l *Launcher) Configure(opts ...LauncherOption) {
	for _, o := range opts {
		o(l)
	}
}

// WithClock overrides the clock used for timestamps.
func WithClock(c Clock) LauncherOption {
	return func(l *Launcher) {
		if c != nil {
			l.clock = c
		}
	}
}

// Launcher starts, tracks, verifies, signals, and watches child processes.
type Launcher struct {
	Gate       func() error
	ledger     *ledger.Writer
	cgroupRoot string
	sameUser   bool
	remote     Remote // admin helper launch (WithRemote)
	nodeExe    string
	clock      Clock
	idSeq      atomic.Uint64

	mu    sync.Mutex
	byID  map[string]*launchRecord
	byPID map[int]*launchRecord
}

// NewLauncher constructs a Launcher with optional ledger, cgroup root, and clock.
func NewLauncher(opts ...LauncherOption) *Launcher {
	l := &Launcher{
		cgroupRoot: defaultCgroupRoot,
		clock:      realClock{},
		byID:       make(map[string]*launchRecord),
		byPID:      make(map[int]*launchRecord),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(l)
		}
	}
	return l
}

func validateSpec(spec Spec) error {
	if strings.TrimSpace(spec.Principal) == "" {
		return errs.New(errs.E_BAD_REQUEST, "supervisor: principal is required")
	}
	switch spec.Kind {
	case KindAux, KindAgent, KindPlugin:
	default:
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: invalid kind %q (must be aux|agent|plugin)", spec.Kind))
	}
	if strings.TrimSpace(spec.OSUser) == "" {
		return errs.New(errs.E_BAD_REQUEST, "supervisor: os_user is required")
	}
	if strings.TrimSpace(spec.Exe) == "" {
		return errs.New(errs.E_BAD_REQUEST, "supervisor: exe is required")
	}
	for i, kv := range spec.Env {
		if !strings.Contains(kv, "=") {
			return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: env[%d] %q must be KEY=VALUE", i, kv))
		}
	}
	return nil
}

func validateSignal(sig Signal) error {
	switch sig {
	case SignalPause, SignalResume, SignalStop, SignalKill:
		return nil
	default:
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("supervisor: invalid signal %q", sig))
	}
}

// Launch validates spec, starts the child process with OS isolation and caps,
// records its launch record and ledger event, and returns the *Launch.
func (l *Launcher) Launch(ctx context.Context, spec Spec) (*Launch, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, errs.New(errs.E_TIMEOUT, err.Error())
	}
	if l.sameUser {
		spec.SameUser = true
	}
	if spec.SameUser && strings.TrimSpace(spec.OSUser) == "" {
		spec.OSUser = currentOSUserName()
	}
	if err := validateSpec(spec); err != nil {
		return nil, err
	}
	if l.Gate != nil {
		if err := l.Gate(); err != nil {
			return nil, err
		}
	}

	id := l.nextID()
	if len(spec.ExtraFiles) > 0 { // a pane: its launch id is the pane_id, which design 10 names p-<id>
		id = "p-" + strings.TrimPrefix(id, "l-")
	}
	if spec.Kind == KindAgent {
		// The agent names its launch in bus.hello; aux checks it against bus.attach.
		spec.Env = append(append([]string(nil), spec.Env...), "TRELLIS_LAUNCH_ID="+id)
	}
	var (
		handle      *platformHandle
		pid         int
		appliedCaps AppliedCaps
		err         error
	)
	remote := l.remote != nil && !spec.SameUser && spec.Kind == KindAgent
	if remote {
		pid, appliedCaps, err = l.remoteLaunch(ctx, spec)
	} else {
		handle, pid, appliedCaps, err = platformLaunch(ctx, spec, l.cgroupRoot)
	}
	if err != nil {
		return nil, err
	}

	now := l.clock.Now().UTC()
	rec := &launchRecord{
		launch: Launch{
			ID:        id,
			PID:       pid,
			Principal: spec.Principal,
			Kind:      spec.Kind,
			OSUser:    spec.OSUser,
			Exe:       spec.Exe,
			StartedAt: now,
			Caps:      appliedCaps,
			State:     StateRunning,
		},
		handle: handle,
		remote: remote,
	}

	l.mu.Lock()
	l.byID[id] = rec
	l.byPID[pid] = rec
	l.mu.Unlock()

	if err := recordLedgerEvent(ctx, l.ledger, EventProcLaunched, procAuditMeta(rec.launch), procLaunchedPayload{
		LaunchID:  rec.launch.ID,
		Principal: rec.launch.Principal,
		Kind:      rec.launch.Kind,
		OSUser:    rec.launch.OSUser,
		PID:       rec.launch.PID,
		Exe:       rec.launch.Exe,
		Caps:      rec.launch.Caps,
	}); err != nil {
		// Fail closed: kill the child we just started if auditing fails.
		_ = l.Signal(id, SignalKill)
		go l.waitAndReap(rec)
		return nil, err
	}

	cp := cloneLaunch(rec.launch)
	go l.waitAndReap(rec)
	return &cp, nil
}

func (l *Launcher) waitAndReap(rec *launchRecord) {
	var exitCode int
	var sigName string
	var waitErr error
	if rec.remote {
		exitCode, sigName, waitErr = l.remoteWait(rec.launch.PID)
	} else {
		exitCode, sigName, waitErr = platformWait(rec.handle)
	}
	now := l.clock.Now().UTC()

	l.mu.Lock()
	if rec.exited {
		l.mu.Unlock()
		return
	}
	if cur, ok := l.byPID[rec.launch.PID]; ok && cur == rec {
		delete(l.byPID, rec.launch.PID)
	}
	rec.exited = true
	rec.launch.State = StateExited
	rec.launch.EndedAt = &now
	code := exitCode
	rec.launch.ExitCode = &code

	ev := ExitEvent{
		LaunchID:  rec.launch.ID,
		PID:       rec.launch.PID,
		Principal: rec.launch.Principal,
		ExitCode:  exitCode,
		Signal:    sigName,
		Err:       waitErr,
		ExitedAt:  now,
	}
	rec.exitEvent = &ev
	watchers := rec.watchers
	rec.watchers = nil
	reason := rec.signalReason
	if reason == "" {
		reason = "exited"
	}
	launchCopy := cloneLaunch(rec.launch)
	platformClose(rec.handle)
	l.mu.Unlock()

	_ = recordLedgerEvent(context.Background(), l.ledger, EventProcExited, procAuditMeta(launchCopy), procExitedPayload{
		LaunchID:  launchCopy.ID,
		Principal: launchCopy.Principal,
		PID:       launchCopy.PID,
		ExitCode:  exitCode,
		Signal:    sigName,
		Reason:    reason,
	})

	for _, ch := range watchers {
		ch <- ev
		close(ch)
	}
}

// Lookup maps a live peer PID to its verified launch record.
// It rejects unknown PIDs, exited processes, and any PID whose OS identity
// (pidfd / start time on Linux) does not match the recorded process.
func (l *Launcher) Lookup(pid int) (*Launch, bool) {
	if pid <= 0 {
		return nil, false
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	rec, ok := l.byPID[pid]
	if !ok || rec.exited {
		return nil, false
	}
	if !rec.remote && !platformVerifyIdentity(rec.handle) { // a helper's child: the helper's pid list is the identity
		return nil, false
	}
	cp := cloneLaunch(rec.launch)
	return &cp, true
}

// Get returns a snapshot of a launch record by launch ID (running or exited).
func (l *Launcher) Get(id string) (*Launch, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()

	rec, ok := l.byID[id]
	if !ok {
		return nil, false
	}
	cp := cloneLaunch(rec.launch)
	return &cp, true
}

// Signal sends a lifecycle signal (pause|resume|stop|kill) to a running launch.
func (l *Launcher) Signal(id string, sig Signal) error {
	if err := validateSignal(sig); err != nil {
		return err
	}

	l.mu.Lock()
	rec, ok := l.byID[id]
	if !ok {
		l.mu.Unlock()
		return errs.New(errs.E_NOT_FOUND, fmt.Sprintf("supervisor: launch %q not found", id))
	}
	if rec.exited {
		l.mu.Unlock()
		return errs.New(errs.E_CONFLICT, fmt.Sprintf("supervisor: launch %q already exited", id))
	}
	if sig == SignalStop || sig == SignalKill {
		rec.signalReason = "signal:" + string(sig)
	}
	if rec.remote { // a call to the helper: not under the lock
		pid := rec.launch.PID
		l.mu.Unlock()
		return l.remoteSignal(pid, sig)
	}
	err := platformSignal(rec.handle, sig)
	l.mu.Unlock()
	return err
}

// List returns snapshots of all tracked launch records ordered by start time and ID.
func (l *Launcher) List() []*Launch {
	l.mu.Lock()
	out := make([]*Launch, 0, len(l.byID))
	for _, rec := range l.byID {
		cp := cloneLaunch(rec.launch)
		out = append(out, &cp)
	}
	l.mu.Unlock()

	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartedAt.Equal(out[j].StartedAt) {
			return out[i].StartedAt.Before(out[j].StartedAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// Watch returns a buffered channel that receives the ExitEvent when id terminates
// and is then closed. If the launch already exited, the event is delivered immediately.
func (l *Launcher) Watch(id string) (<-chan ExitEvent, error) {
	l.mu.Lock()
	defer l.mu.Unlock()

	rec, ok := l.byID[id]
	if !ok {
		return nil, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("supervisor: launch %q not found", id))
	}
	ch := make(chan ExitEvent, 1)
	if rec.exited && rec.exitEvent != nil {
		ch <- *rec.exitEvent
		close(ch)
		return ch, nil
	}
	rec.watchers = append(rec.watchers, ch)
	return ch, nil
}

func (l *Launcher) nextID() string {
	seq := l.idSeq.Add(1)
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], uint64(l.clock.Now().UnixMilli()))
	var rnd [4]byte
	_, _ = rand.Read(rnd[:])
	return fmt.Sprintf("l-%s-%s-%d", hex.EncodeToString(b[2:]), hex.EncodeToString(rnd[:]), seq)
}

func cloneLaunch(src Launch) Launch {
	cp := src
	if src.EndedAt != nil {
		t := *src.EndedAt
		cp.EndedAt = &t
	}
	if src.ExitCode != nil {
		c := *src.ExitCode
		cp.ExitCode = &c
	}
	return cp
}

type procLaunchedPayload struct {
	LaunchID  string      `json:"launch_id"`
	Principal string      `json:"principal"`
	Kind      string      `json:"kind"`
	OSUser    string      `json:"os_user"`
	PID       int         `json:"pid"`
	Exe       string      `json:"exe"`
	Caps      AppliedCaps `json:"caps"`
}

type procExitedPayload struct {
	LaunchID  string `json:"launch_id"`
	Principal string `json:"principal"`
	PID       int    `json:"pid"`
	ExitCode  int    `json:"exit_code"`
	Signal    string `json:"signal,omitempty"`
	Reason    string `json:"reason,omitempty"`
}

type procRestartedPayload struct {
	LaunchID     string `json:"launch_id"`
	PrevLaunchID string `json:"prev_launch_id"`
	Principal    string `json:"principal"`
	Attempt      int    `json:"attempt"`
	BackoffMs    int64  `json:"backoff_ms"`
	Reason       string `json:"reason"`
}

type procCrashloopPayload struct {
	LaunchID  string `json:"launch_id"`
	Principal string `json:"principal"`
	Crashes   int    `json:"crashes"`
	WindowS   int64  `json:"window_s"`
	Reason    string `json:"reason"`
}

func procAuditMeta(l Launch) audit.Meta {
	agentID := ""
	if l.Kind == KindAgent {
		agentID = strings.TrimPrefix(l.Principal, "agent:")
	}
	return audit.Meta{
		Actor:   "core",
		OSUser:  l.OSUser,
		PID:     l.PID,
		Exe:     l.Exe,
		AgentID: agentID,
	}
}

func recordLedgerEvent(ctx context.Context, w *ledger.Writer, kind string, meta audit.Meta, payload any) error {
	if w == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: encode %s payload: %v", kind, err))
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(body, &obj); err != nil || obj == nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: %s payload must be a JSON object", kind))
	}
	digest, err := audit.ActionDigest(json.RawMessage(body))
	if err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: digest %s: %v", kind, err))
	}
	auditBytes, err := json.Marshal(audit.Audit{
		Actor:        meta.Actor,
		OSUser:       meta.OSUser,
		PID:          meta.PID,
		Exe:          meta.Exe,
		ActionDigest: digest,
		GrantID:      meta.GrantID,
	})
	if err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: encode audit fields: %v", err))
	}
	obj["audit"] = auditBytes
	full, err := json.Marshal(obj)
	if err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: encode %s record: %v", kind, err))
	}
	canon, err := jcs.Transform(full)
	if err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: canonicalize %s: %v", kind, err))
	}
	_, err = w.Append(ctx, []ledger.Event{{
		Kind:        kind,
		Principal:   meta.Actor,
		Sensitivity: ledger.SensitivityInternal,
		AgentID:     meta.AgentID,
		Payload:     canon,
	}})
	if err != nil {
		return errs.New(errs.E_INTERNAL, fmt.Sprintf("supervisor: ledger append %s: %v", kind, err))
	}
	return nil
}

func currentOSUserName() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		return u.Username
	}
	return "unknown"
}
