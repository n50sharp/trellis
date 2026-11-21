// Package bus brokers the agent bus inside the core (specs/003-m1-agent-thinks T024b).
//
// Specification references:
//   - specs/003-m1-agent-thinks/plan.md "Agent bus (changed 2026-11-21, brokered by the core)"
//   - docs/spec/05-design.md section 2.2 rows bus.attach and bus.connect
//   - schema/v1/aux-api.json transport.agent_bus
//
// Aux sends bus.attach {agent, launch_id} on a connection to its core endpoint; the agent
// sends bus.connect {} on a connection to its own endpoint. When both sides of one agent
// are present each gets {ok:true} and the core copies bytes both ways until either side
// closes, then closes the other. The core never parses or logs the relayed bytes.
package bus

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
)

// DefaultWait is how long the first side waits for the other one.
const DefaultWait = 30 * time.Second

// Broker pairs one aux side and one agent side per agent.
type Broker struct {
	// Running reports whether launchID is a running launch of agent ((*proc.Service).Running).
	Running func(agent, launchID string) bool
	// Wait bounds how long the first side waits (0: DefaultWait).
	Wait time.Duration

	mu    sync.Mutex
	pairs map[string]*pair
}

// NewBroker returns a Broker that checks launches with running.
func NewBroker(running func(agent, launchID string) bool) *Broker {
	return &Broker{Running: running}
}

const (
	sideAux = iota
	sideAgent
)

// pair is one agent's relay: its waiting sides, then the live copy.
type pair struct {
	agent    string
	present  [2]bool
	matched  chan struct{} // closed when both sides are present
	done     chan struct{} // closed when the pair ends (closed relay, replaced, timed out)
	stopOnce sync.Once
	in       [2]chan io.ReadWriteCloser
}

func newPair(agent string) *pair {
	return &pair{agent: agent, matched: make(chan struct{}), done: make(chan struct{}),
		in: [2]chan io.ReadWriteCloser{make(chan io.ReadWriteCloser, 1), make(chan io.ReadWriteCloser, 1)}}
}

func (p *pair) stop() { p.stopOnce.Do(func() { close(p.done) }) }

func (p *pair) isMatched() bool {
	select {
	case <-p.matched:
		return true
	default:
		return false
	}
}

// Slot is one paired side; Run hands it the connection and blocks until the relay ends.
type Slot struct {
	p    *pair
	side int
}

// Run delivers conn to the relay and returns when the relay is over; conn is closed.
func (s *Slot) Run(ctx context.Context, conn io.ReadWriteCloser) {
	select {
	case s.p.in[s.side] <- conn:
	case <-s.p.done:
		_ = conn.Close()
		return
	}
	select {
	case <-s.p.done:
	case <-ctx.Done():
		s.p.stop()
	}
}

func (b *Broker) wait() time.Duration {
	if b.Wait > 0 {
		return b.Wait
	}
	return DefaultWait
}

// Attach is the aux side for agent; launchID must be a running launch of agent. A new
// Attach closes the agent's existing relay and any attach still waiting.
func (b *Broker) Attach(ctx context.Context, agent, launchID string) (*Slot, *errs.Error) {
	if err := accounts.ValidateName(agent); err != nil {
		return nil, errs.New(errs.E_BAD_REQUEST, "bus: "+err.Error())
	}
	if strings.TrimSpace(launchID) == "" {
		return nil, errs.New(errs.E_BAD_REQUEST, "bus: launch_id is required")
	}
	if b.Running == nil || !b.Running(agent, launchID) {
		return nil, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("bus: %q is not a running launch of agent %q", launchID, agent))
	}
	b.mu.Lock()
	p := b.live(agent)
	if p != nil && p.present[sideAux] {
		p.stop() // replaced: the old relay (or waiting attach) ends
		p = nil
	}
	return b.join(ctx, p, agent, sideAux)
}

// Connect is the agent side; agent comes from the caller's principal only.
func (b *Broker) Connect(ctx context.Context, agent string) (*Slot, *errs.Error) {
	if err := accounts.ValidateName(agent); err != nil {
		return nil, errs.New(errs.E_BAD_REQUEST, "bus: "+err.Error())
	}
	b.mu.Lock()
	p := b.live(agent)
	if p != nil && p.present[sideAgent] {
		b.mu.Unlock()
		return nil, errs.New(errs.E_CONFLICT, fmt.Sprintf("bus: agent %q already has a bus connection", agent))
	}
	return b.join(ctx, p, agent, sideAgent)
}

// live returns agent's pair unless it has already ended. b.mu is held.
func (b *Broker) live(agent string) *pair {
	p := b.pairs[agent]
	if p == nil {
		return nil
	}
	select {
	case <-p.done:
		return nil
	default:
		return p
	}
}

// join adds side to p (or a new pair) and waits for the other side. b.mu is held on entry.
func (b *Broker) join(ctx context.Context, p *pair, agent string, side int) (*Slot, *errs.Error) {
	if p == nil {
		p = newPair(agent)
		if b.pairs == nil {
			b.pairs = make(map[string]*pair)
		}
		b.pairs[agent] = p
		go b.reap(p)
	}
	p.present[side] = true
	if p.present[sideAux] && p.present[sideAgent] {
		close(p.matched)
		go relay(p)
	}
	b.mu.Unlock()

	t := time.NewTimer(b.wait())
	defer t.Stop()
	var why string
	select {
	case <-p.matched:
		return &Slot{p: p, side: side}, nil
	case <-p.done:
		why = "replaced by a newer bus.attach"
	case <-t.C:
		why = fmt.Sprintf("the other side did not arrive within %v", b.wait())
	case <-ctx.Done():
		why = "the endpoint is shutting down"
	}
	b.mu.Lock()
	ok := p.isMatched()
	if !ok {
		p.stop()
	}
	b.mu.Unlock()
	if ok {
		return &Slot{p: p, side: side}, nil
	}
	return nil, errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("bus: agent %q: %s", agent, why))
}

// reap forgets p once it has ended.
func (b *Broker) reap(p *pair) {
	<-p.done
	b.mu.Lock()
	if b.pairs[p.agent] == p {
		delete(b.pairs, p.agent)
	}
	b.mu.Unlock()
}

// relay waits for both connections and copies bytes both ways until one side ends.
func relay(p *pair) {
	var c [2]io.ReadWriteCloser
	closeAll := func() {
		for _, x := range c {
			if x != nil {
				_ = x.Close()
			}
		}
	}
	for i := range c {
		select {
		case c[i] = <-p.in[i]:
		case <-p.done:
			closeAll()
			return
		}
	}
	ended := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(c[sideAgent], c[sideAux]); ended <- struct{}{} }()
	go func() { _, _ = io.Copy(c[sideAux], c[sideAgent]); ended <- struct{}{} }()
	select {
	case <-ended:
	case <-p.done:
	}
	closeAll()
	p.stop()
	<-ended
}

// Active reports whether agent has a live or waiting pair (tests).
func (b *Broker) Active(agent string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.live(agent) != nil
}

// AttachParams are the bus.attach params.
type AttachParams struct {
	Agent    string `json:"agent"`
	LaunchID string `json:"launch_id"`
}

// Result is the bus.attach / bus.connect result sent before the relay starts.
type Result struct {
	OK bool `json:"ok"`
}

// Register adds bus.attach and bus.connect to srv.
func (b *Broker) Register(srv *api.Server) {
	srv.Handle("bus.attach", b.handleAttach)
	srv.Handle("bus.connect", b.handleConnect)
}

func strictDecode(raw json.RawMessage, v any, method string) *errs.Error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("bus: invalid %s params: %v", method, err))
	}
	return nil
}

func takeover(s *Slot) api.Takeover {
	return api.Takeover{Result: Result{OK: true}, Run: s.Run}
}

func (b *Broker) handleAttach(ctx context.Context, _ string, raw json.RawMessage) (any, *errs.Error) {
	var p AttachParams
	if e := strictDecode(raw, &p, "bus.attach"); e != nil {
		return nil, e
	}
	s, e := b.Attach(ctx, p.Agent, p.LaunchID)
	if e != nil {
		return nil, e
	}
	return takeover(s), nil
}

func (b *Broker) handleConnect(ctx context.Context, principal string, raw json.RawMessage) (any, *errs.Error) {
	if e := strictDecode(raw, &struct{}{}, "bus.connect"); e != nil {
		return nil, e
	}
	agent, ok := strings.CutPrefix(principal, "agent:")
	if !ok {
		return nil, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("bus: principal %q is not an agent", principal))
	}
	s, e := b.Connect(ctx, agent)
	if e != nil {
		return nil, e
	}
	return takeover(s), nil
}
