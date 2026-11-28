// Kind pane of proc.launch: pinned headless Chromium as the agent user, profile per app
// origin, CDP pipe fds 3/4, and pane.cdp session wiring (spec 008 T086, design 2.2).
package proc

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sync"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/pane"
	"trellis.dev/core/internal/supervisor"
)

// KindPane is the proc.launch kind of an App Canvas pane; Viewport is its size in CSS px.
const KindPane = "pane"

// paneDefaultCaps apply when the caller requests none, so every pane joins
// trellis-agents.slice/<agent principal> (e2e008 S01). Caller caps still win.
var paneDefaultCaps = supervisor.Caps{MemBytes: 2 << 30, Procs: 512}

type Viewport struct {
	W int `json:"w"`
	H int `json:"h"`
}

type panePlan struct {
	Origin    string          `json:"o"`
	Viewport  pane.Viewport   `json:"v"`
	ProxyPort int             `json:"p"`
	Caps      supervisor.Caps `json:"c"`
}

type panePipe struct {
	w        *os.File
	r        *os.File
	done     chan struct{}
	stopOnce sync.Once
	mu       sync.Mutex
	attached bool
	tunStop  func()
}

func (p *panePipe) Read(b []byte) (int, error)        { return p.r.Read(b) }
func (p *panePipe) Write(b []byte) (int, error)       { return p.w.Write(b) }
func (p *panePipe) SetReadDeadline(t time.Time) error { return p.r.SetReadDeadline(t) }
func (p *panePipe) Close() error {
	p.stopOnce.Do(func() { close(p.done) })
	_ = p.w.Close()
	return p.r.Close()
}

type paneState struct {
	mu    sync.Mutex
	cfg   pane.Config
	panes map[string]*panePipe
}

var (
	paneStatesMu sync.Mutex
	paneStates   = map[*Service]*paneState{}
)

func (s *Service) panes() *paneState {
	paneStatesMu.Lock()
	defer paneStatesMu.Unlock()
	st := paneStates[s]
	if st == nil {
		st = &paneState{panes: map[string]*panePipe{}}
		paneStates[s] = st
	}
	return st
}

// SetPaneConfig sets the [pane] configuration used by proc.launch kind pane.
func (s *Service) SetPaneConfig(cfg pane.Config) {
	st := s.panes()
	st.mu.Lock()
	st.cfg = cfg
	st.mu.Unlock()
}

// RegisterPaneCDP registers the aux-only pane.cdp raw stream handler on srv.
func (s *Service) RegisterPaneCDP(srv *api.Server) {
	api.RegisterPaneCDP(srv, s.openPaneCDP)
}

// StopAllPanes cuts every active pane CDP stream (called on emergency stop).
func (s *Service) StopAllPanes() {
	st := s.panes()
	st.mu.Lock()
	list := make([]*panePipe, 0, len(st.panes))
	for id, pp := range st.panes {
		list = append(list, pp)
		delete(st.panes, id)
	}
	st.mu.Unlock()
	for _, pp := range list {
		_ = pp.Close()
	}
}

func (s *Service) validatePane(p LaunchParams) (*launchPlan, *errs.Error) {
	if err := accounts.ValidateName(p.OwnerAgent); err != nil {
		return nil, asErr(err)
	}
	if s.Accounts == nil || s.Launcher == nil {
		return nil, errs.New(errs.E_UNAVAILABLE, "proc: service not configured")
	}
	ag, e := s.findAgent(context.Background(), p.OwnerAgent)
	if e != nil {
		return nil, e
	}
	if len(p.Argv) > 0 || len(p.Env) > 0 {
		return nil, badRequest("pane launch does not accept caller argv or env")
	}
	origin, e := pane.ValidateOrigin(p.AppOrigin)
	if e != nil {
		return nil, e
	}
	if p.Viewport == nil || p.Viewport.W < 1 || p.Viewport.W > 7680 || p.Viewport.H < 1 || p.Viewport.H > 4320 {
		return nil, badRequest("pane viewport out of range")
	}
	if s.PaneTunnel == nil && (p.ProxyPort < 1 || p.ProxyPort > 65535) {
		return nil, badRequest("pane proxy_port out of range")
	}
	if e := validateCaps(p.Caps); e != nil {
		return nil, e
	}
	caps := p.Caps
	if caps == (supervisor.Caps{}) {
		caps = paneDefaultCaps
	}
	raw, err := json.Marshal(panePlan{
		Origin: origin, Viewport: pane.Viewport{W: p.Viewport.W, H: p.Viewport.H},
		ProxyPort: p.ProxyPort, Caps: caps,
	})
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, err.Error())
	}
	return &launchPlan{agent: ag, endpoint: string(raw)}, nil
}

func (s *Service) launchPane(plan *launchPlan) (_ *LaunchResult, rerr *errs.Error) {
	if plan == nil {
		return nil, badRequest("nil pane launch plan")
	}
	var pl panePlan
	if err := json.Unmarshal([]byte(plan.endpoint), &pl); err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("proc: decode pane plan: %v", err))
	}
	st := s.panes()
	st.mu.Lock()
	cfg := st.cfg
	st.mu.Unlock()
	if e := pane.VerifyBinary(cfg); e != nil {
		return nil, e
	}
	var token string
	var bind func(string)
	var tunStop func()
	if s.PaneTunnel != nil { // core owns the per-pane CONNECT tunnel (e2e008)
		port, tok, b, stop, err := s.PaneTunnel(plan.agent.Name, pl.Origin)
		if err != nil {
			return nil, errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("proc: pane tunnel: %v", err))
		}
		pl.ProxyPort, token, bind, tunStop = port, tok, b, stop
		defer func() {
			if rerr != nil && stop != nil {
				stop()
			}
		}()
	}
	argv, e := pane.BuildArgv(cfg, plan.agent, pl.Origin, pl.Viewport, pl.ProxyPort)
	if e != nil {
		return nil, e
	}
	if _, e := pane.EnsureProfileDir(plan.agent, pl.Origin); e != nil {
		return nil, e
	}
	inR, inW, err := os.Pipe()
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("proc: cdp in pipe: %v", err))
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		_ = inR.Close()
		_ = inW.Close()
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("proc: cdp out pipe: %v", err))
	}
	spec, toClose, err := pane.WrapLaunch(s.Sandbox, s.SelfExe, plan.agent, pl.Caps,
		s.ExtraReadOnly, argv[0], argv[1:], inR, outW, s.Stdout, s.Stderr)
	if err != nil {
		for _, f := range []*os.File{inR, inW, outR, outW} {
			_ = f.Close()
		}
		return nil, asErr(err)
	}
	// Windows starts the browser as the agent user via LogonUser, which needs its password (T130 review): the
	// same credential the agent launch uses. Linux needs none (paneCredential returns "").
	spec.SameUser = s.SameUser
	if s.SameUser {
		spec.Password = ""
	} else if spec.Password, err = s.paneCredential(plan); err != nil {
		for _, f := range []*os.File{inR, inW, outR, outW} {
			_ = f.Close()
		}
		for _, f := range toClose {
			_ = f.Close()
		}
		return nil, asErr(err)
	}
	ctx := s.Ctx
	if ctx == nil {
		ctx = context.Background()
	}
	l, err := s.Launcher.Launch(ctx, spec)
	for _, f := range toClose {
		_ = f.Close()
	}
	if err != nil {
		_ = inW.Close()
		_ = outR.Close()
		return nil, asErr(err)
	}
	if bind != nil {
		bind(l.ID)
	}
	pp := &panePipe{w: inW, r: outR, done: make(chan struct{}), tunStop: tunStop}
	st.mu.Lock()
	st.panes[l.ID] = pp
	st.mu.Unlock()

	ch, werr := s.Launcher.Watch(l.ID)
	if werr != nil {
		_ = s.Launcher.Signal(l.ID, supervisor.SignalKill)
		pp.tunStop = nil // the deferred stop runs on this error
		s.closePane(l.ID, pp)
		return nil, asErr(werr)
	}
	go func() { <-ch; s.closePane(l.ID, pp) }()
	return &LaunchResult{LaunchID: l.ID, PID: l.PID, OSUser: plan.agent.OSUser, ProxyToken: token}, nil
}

func (s *Service) closePane(id string, pp *panePipe) {
	st := s.panes()
	st.mu.Lock()
	if st.panes[id] == pp {
		delete(st.panes, id)
	}
	st.mu.Unlock()
	_ = pp.Close()
	if pp.tunStop != nil {
		pp.tunStop()
	}
}

func (s *Service) openPaneCDP(paneID string) (*api.PaneCDPSession, *errs.Error) {
	st := s.panes()
	st.mu.Lock()
	pp := st.panes[paneID]
	st.mu.Unlock()
	if pp == nil {
		return nil, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("proc: pane %q not found", paneID))
	}
	pp.mu.Lock()
	defer pp.mu.Unlock()
	select {
	case <-pp.done:
		return nil, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("proc: pane %q exited", paneID))
	default:
	}
	if pp.attached {
		return nil, errs.New(errs.E_CONFLICT, fmt.Sprintf("proc: pane %q cdp already attached", paneID))
	}
	pp.attached = true
	return &api.PaneCDPSession{
		Pipe: pp,
		Done: pp.done,
		Release: func() {
			pp.mu.Lock()
			pp.attached = false
			pp.mu.Unlock()
		},
	}, nil
}
