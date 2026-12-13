package budget

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

// Ledger is the part of *ledger.Writer the budget uses: it rebuilds from Read and appends budget_state.
type Ledger interface {
	Read(fromSeq int64, limit int) ([]ledger.Event, error)
	Append(ctx context.Context, events []ledger.Event) ([]ledger.Receipt, error)
}

// NodeAgent is the agent_id of the node-wide (monthly) budget_state events.
const NodeAgent = "node"

// Periods and states of budget_state (schema/v1/events.json).
const (
	PeriodDay   = "day"
	PeriodMonth = "month"

	StateOK      = "ok"
	StateWarning = "warning"
	StateStopped = "stopped"
	StateCleared = "cleared"
)

// WarnRatio is the share of a limit at which the budget enters warning.
const WarnRatio = 0.8

// Principal is the ledger principal of the events the budget appends.
const Principal = "core"

// Budget holds the spend totals and budget states of the node. It is safe for concurrent use.
type Budget struct {
	mu        sync.Mutex
	led       Ledger
	now       func() time.Time
	cfg       Config
	overrides overrides
	path      string // budget.set overrides file ("" = in memory only)

	seq    int64
	totals Totals
	last   map[string]mark // agent|period -> last recorded state
}

type mark struct {
	id    string // local day (2006-01-02) or month (2006-01) the state was recorded in
	state string
}

// overrides are the limits changed with budget.set; they win over the config file.
type overrides struct {
	AgentDailyUSD  *float64           `json:"agent_daily_usd,omitempty"`
	NodeMonthlyUSD *float64           `json:"node_monthly_usd,omitempty"`
	Agents         map[string]float64 `json:"agents,omitempty"`
}

// Options configure Open.
type Options struct {
	Config Config
	// OverridesPath is the JSON file budget.set persists to (for example <state>/budget.json).
	OverridesPath string
	// Now is the clock (nil = time.Now); tests inject a fake one.
	Now func() time.Time
}

// Open rebuilds the totals and states from the whole ledger and loads the persisted overrides.
func Open(led Ledger, o Options) (*Budget, error) {
	if o.Config.Location == nil {
		o.Config.Location = time.UTC
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	b := &Budget{led: led, now: o.Now, cfg: o.Config, path: o.OverridesPath, totals: newTotals(), last: map[string]mark{}}
	if b.path != "" {
		data, err := os.ReadFile(b.path)
		if err != nil && !os.IsNotExist(err) {
			return nil, fmt.Errorf("budget: read %s: %w", b.path, err)
		}
		if len(data) > 0 {
			if err := json.Unmarshal(data, &b.overrides); err != nil {
				return nil, fmt.Errorf("budget: parse %s: %w", b.path, err)
			}
		}
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.sync(); err != nil {
		return nil, err
	}
	return b, nil
}

// Totals are the summed usage cost in USD, keyed by local period.
type Totals struct {
	AgentDay   map[string]float64 // agent|2006-01-02
	AgentMonth map[string]float64 // agent|2006-01
	NodeDay    map[string]float64 // 2006-01-02
	NodeMonth  map[string]float64 // 2006-01
	LaneDay    map[string]float64 // agent|lane|2006-01-02
	JobDay     map[string]float64 // agent|job|2006-01-02
}

func newTotals() Totals {
	return Totals{AgentDay: map[string]float64{}, AgentMonth: map[string]float64{}, NodeDay: map[string]float64{},
		NodeMonth: map[string]float64{}, LaneDay: map[string]float64{}, JobDay: map[string]float64{}}
}

func (b *Budget) dayID(t time.Time) string   { return t.In(b.cfg.Location).Format("2006-01-02") }
func (b *Budget) monthID(t time.Time) string { return t.In(b.cfg.Location).Format("2006-01") }

func (b *Budget) periodID(period string, t time.Time) string {
	if period == PeriodMonth {
		return b.monthID(t)
	}
	return b.dayID(t)
}

// AgentID is the bare agent id of an event or principal ("agent:coder" -> "coder").
func AgentID(s string) string { return strings.TrimPrefix(s, "agent:") }

// sync applies the ledger events appended since the last call. The caller holds b.mu.
func (b *Budget) sync() error {
	for {
		evs, err := b.led.Read(b.seq+1, 1000)
		if err != nil {
			return fmt.Errorf("budget: read ledger: %w", err)
		}
		if len(evs) == 0 {
			return nil
		}
		for _, ev := range evs {
			if ev.Seq > b.seq {
				b.seq = ev.Seq
			}
			b.apply(ev)
		}
	}
}

func (b *Budget) apply(ev ledger.Event) {
	if ev.Kind != events.KindUsage && ev.Kind != events.KindBudgetState {
		return
	}
	if ev.KeyID != "" || len(ev.Payload) == 0 {
		return // encrypted or blob payloads are not readable here
	}
	ts, err := time.Parse(time.RFC3339Nano, ev.TS)
	if err != nil {
		return
	}
	switch ev.Kind {
	case events.KindUsage:
		var u struct {
			Lane  string  `json:"lane"`
			Cost  float64 `json:"cost"`
			JobID string  `json:"job_id"`
		}
		if json.Unmarshal(ev.Payload, &u) != nil || u.Cost <= 0 || math.IsInf(u.Cost, 0) {
			return
		}
		agent := AgentID(ev.AgentID)
		if agent == "" && strings.HasPrefix(ev.Principal, "agent:") {
			agent = AgentID(ev.Principal)
		}
		day, month := b.dayID(ts), b.monthID(ts)
		b.totals.NodeDay[day] += u.Cost
		b.totals.NodeMonth[month] += u.Cost
		if agent != "" {
			b.totals.AgentDay[agent+"|"+day] += u.Cost
			b.totals.AgentMonth[agent+"|"+month] += u.Cost
			if u.Lane != "" {
				b.totals.LaneDay[agent+"|"+u.Lane+"|"+day] += u.Cost
			}
			if u.JobID != "" {
				b.totals.JobDay[agent+"|"+u.JobID+"|"+day] += u.Cost
			}
		}
	case events.KindBudgetState:
		if ev.Principal != Principal {
			return // only the core's own state events count
		}
		var s struct {
			AgentID string `json:"agent_id"`
			Period  string `json:"period"`
			State   string `json:"state"`
		}
		if json.Unmarshal(ev.Payload, &s) != nil || s.AgentID == "" || (s.Period != PeriodDay && s.Period != PeriodMonth) {
			return
		}
		b.last[s.AgentID+"|"+s.Period] = mark{id: b.periodID(s.Period, ts), state: s.State}
	}
}

// DayLimit is the daily limit of agent in USD (0 = unlimited).
func (b *Budget) DayLimit(agent string) float64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.dayLimit(agent)
}

func (b *Budget) dayLimit(agent string) float64 {
	if v, ok := b.overrides.Agents[agent]; ok {
		return v
	}
	if v, ok := b.cfg.Agents[agent]; ok {
		return v
	}
	if b.overrides.AgentDailyUSD != nil {
		return *b.overrides.AgentDailyUSD
	}
	return b.cfg.AgentDailyUSD
}

func (b *Budget) monthLimit() float64 {
	if b.overrides.NodeMonthlyUSD != nil {
		return *b.overrides.NodeMonthlyUSD
	}
	return b.cfg.NodeMonthlyUSD
}

// PeriodStatus is the spend of one budget period.
type PeriodStatus struct {
	Period   string  `json:"period"`
	ID       string  `json:"id"` // local day or month
	SpentUSD float64 `json:"spent_usd"`
	LimitUSD float64 `json:"limit_usd"` // 0 = unlimited
	State    string  `json:"state"`
}

func rank(state string) int {
	switch state {
	case StateWarning:
		return 1
	case StateStopped:
		return 2
	}
	return 0
}

// eps absorbs float rounding of summed costs (0.04 is 80 percent of 0.05).
const eps = 1e-9

func desired(spent, limit float64) string {
	switch {
	case limit <= 0:
		return StateOK
	case spent >= limit-eps:
		return StateStopped
	case spent >= WarnRatio*limit-eps:
		return StateWarning
	}
	return StateOK
}

// evaluate brings the recorded state of agent (NodeAgent for the node month) up to date and appends
// one budget_state per transition. The caller holds b.mu.
func (b *Budget) evaluate(ctx context.Context, agent, period string, now time.Time) (PeriodStatus, error) {
	id := b.periodID(period, now)
	var spent, limit float64
	if period == PeriodMonth {
		spent, limit = b.totals.NodeMonth[id], b.monthLimit()
	} else {
		spent, limit = b.totals.AgentDay[agent+"|"+id], b.dayLimit(agent)
	}
	st := PeriodStatus{Period: period, ID: id, SpentUSD: round(spent), LimitUSD: limit}
	key := agent + "|" + period
	m, seen := b.last[key]
	recorded := StateOK
	if seen && m.id == id {
		recorded = m.state
	}
	var next []string
	if seen && m.id != id && rank(m.state) > 0 {
		next = append(next, StateCleared) // a new local day (month) clears the old warning or stop
		recorded = StateCleared
	}
	want := desired(spent, limit)
	switch {
	case rank(want) > rank(recorded):
		next = append(next, want)
	case rank(want) < rank(recorded):
		next = append(next, StateCleared) // the limit was raised
		if rank(want) > 0 {
			next = append(next, want)
		}
	}
	for _, s := range next {
		if err := b.appendState(ctx, agent, period, st.SpentUSD, limit, s); err != nil {
			return st, err
		}
		b.last[key] = mark{id: id, state: s}
		recorded = s
	}
	st.State = recorded
	if st.State == StateCleared {
		st.State = StateOK
	}
	return st, nil
}

func round(f float64) float64 { return math.Round(f*1e6) / 1e6 }

func (b *Budget) appendState(ctx context.Context, agent, period string, spent, limit float64, state string) error {
	raw, err := json.Marshal(map[string]any{"agent_id": agent, "period": period, "spent_usd": spent,
		"limit_usd": limit, "state": state})
	if err == nil {
		raw, err = jcs.Transform(raw)
	}
	if err != nil {
		return fmt.Errorf("budget: encode budget_state: %w", err)
	}
	ev := ledger.Event{Kind: events.KindBudgetState, Principal: Principal, Sensitivity: ledger.SensitivityInternal, Payload: raw}
	if agent != NodeAgent {
		ev.AgentID = agent
	}
	if _, err := b.led.Append(context.WithoutCancel(ctx), []ledger.Event{ev}); err != nil {
		return fmt.Errorf("budget: append budget_state: %w", err)
	}
	return nil
}

// Refusal is the details.budget of an E_CAP_REACHED answer.
type Refusal struct {
	Period   string  `json:"period"`
	SpentUSD float64 `json:"spent_usd"`
	LimitUSD float64 `json:"limit_usd"`
}

// Check is the stop gate before a model net.request is forwarded: agent ("" for a non-agent caller) is
// checked against its day budget, then the node against its month budget. A nil result lets the call
// through; the call that crosses 100 percent is already in flight and completes, the next one stops.
func (b *Budget) Check(ctx context.Context, agent string) (*Refusal, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.sync(); err != nil {
		return nil, err
	}
	now := b.now()
	if agent = AgentID(agent); agent != "" {
		st, err := b.evaluate(ctx, agent, PeriodDay, now)
		if err != nil {
			return nil, err
		}
		if st.State == StateStopped {
			return &Refusal{Period: PeriodDay, SpentUSD: st.SpentUSD, LimitUSD: st.LimitUSD}, nil
		}
	}
	st, err := b.evaluate(ctx, NodeAgent, PeriodMonth, now)
	if err != nil {
		return nil, err
	}
	if st.State == StateStopped {
		return &Refusal{Period: PeriodMonth, SpentUSD: st.SpentUSD, LimitUSD: st.LimitUSD}, nil
	}
	return nil, nil
}

// AgentStatus is one agent's line of budget.status.
type AgentStatus struct {
	AgentID  string             `json:"agent_id"`
	Day      PeriodStatus       `json:"day"`
	MonthUSD float64            `json:"month_spent_usd"`
	Lanes    map[string]float64 `json:"lanes,omitempty"` // today's spend per lane
	Jobs     map[string]float64 `json:"jobs,omitempty"`  // today's spend per cron job
}

// Status is the result of budget.status.
type Status struct {
	TimeZone string        `json:"timezone"`
	Node     PeriodStatus  `json:"node"`
	Agents   []AgentStatus `json:"agents"`
}

// Status evaluates and returns the budget of agent only (agent != "") or of every known agent.
func (b *Budget) Status(ctx context.Context, agent string) (Status, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.sync(); err != nil {
		return Status{}, err
	}
	now := b.now()
	out := Status{TimeZone: b.cfg.Location.String(), Agents: []AgentStatus{}}
	var err error
	if out.Node, err = b.evaluate(ctx, NodeAgent, PeriodMonth, now); err != nil {
		return out, err
	}
	agents := []string{AgentID(agent)}
	if agent == "" {
		agents = b.knownAgents()
	}
	day, month := b.dayID(now), b.monthID(now)
	for _, a := range agents {
		st, err := b.evaluate(ctx, a, PeriodDay, now)
		if err != nil {
			return out, err
		}
		as := AgentStatus{AgentID: a, Day: st, MonthUSD: round(b.totals.AgentMonth[a+"|"+month])}
		as.Lanes = sub(b.totals.LaneDay, a+"|", "|"+day)
		as.Jobs = sub(b.totals.JobDay, a+"|", "|"+day)
		out.Agents = append(out.Agents, as)
	}
	return out, nil
}

func sub(m map[string]float64, prefix, suffix string) map[string]float64 {
	var out map[string]float64
	for k, v := range m {
		if mid, ok := strings.CutPrefix(k, prefix); ok {
			if mid, ok = strings.CutSuffix(mid, suffix); ok {
				if out == nil {
					out = map[string]float64{}
				}
				out[mid] = round(v)
			}
		}
	}
	return out
}

func (b *Budget) knownAgents() []string {
	set := map[string]bool{}
	for k := range b.totals.AgentDay {
		set[k[:strings.LastIndex(k, "|")]] = true
	}
	for a := range b.cfg.Agents {
		set[a] = true
	}
	for a := range b.overrides.Agents {
		set[a] = true
	}
	for k := range b.last {
		if a := k[:strings.LastIndex(k, "|")]; a != NodeAgent {
			set[a] = true
		}
	}
	out := make([]string, 0, len(set))
	for a := range set {
		out = append(out, a)
	}
	sort.Strings(out)
	return out
}

// SetParams are the parameters of budget.set: period "day" with agent_id sets that agent's daily
// limit, "day" without agent_id the default daily limit, "month" the node monthly limit.
type SetParams struct {
	AgentID  string  `json:"agent_id,omitempty"`
	Period   string  `json:"period"`
	LimitUSD float64 `json:"limit_usd"`
}

// Set changes a limit, persists it to the overrides file and re-evaluates the affected state (raising a
// limit above the spend clears a stop at once).
func (b *Budget) Set(ctx context.Context, p SetParams) (Status, error) {
	if p.LimitUSD < 0 || math.IsNaN(p.LimitUSD) || math.IsInf(p.LimitUSD, 0) {
		return Status{}, errs.New(errs.E_BAD_REQUEST, "limit_usd must be a non-negative number")
	}
	agent := AgentID(p.AgentID)
	b.mu.Lock()
	next := b.overrides
	next.Agents = map[string]float64{}
	for k, v := range b.overrides.Agents {
		next.Agents[k] = v
	}
	switch {
	case p.Period == PeriodDay && agent != "":
		next.Agents[agent] = p.LimitUSD
	case p.Period == PeriodDay:
		v := p.LimitUSD
		next.AgentDailyUSD = &v
	case p.Period == PeriodMonth && agent == "":
		v := p.LimitUSD
		next.NodeMonthlyUSD = &v
	default:
		b.mu.Unlock()
		return Status{}, errs.New(errs.E_BAD_REQUEST, `period must be "day" (optionally with agent_id) or "month" (node, no agent_id)`)
	}
	if err := b.persist(next); err != nil {
		b.mu.Unlock()
		return Status{}, errs.New(errs.E_INTERNAL, err.Error())
	}
	b.overrides = next
	b.mu.Unlock()
	if p.Period == PeriodMonth {
		return b.Status(ctx, "")
	}
	return b.Status(ctx, agent)
}

func (b *Budget) persist(o overrides) error {
	if b.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(o, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(b.path), ".budget-*.tmp")
	if err != nil {
		return fmt.Errorf("budget: persist: %w", err)
	}
	_, werr := tmp.Write(append(data, '\n'))
	if serr := tmp.Sync(); werr == nil {
		werr = serr
	}
	if cerr := tmp.Close(); werr == nil {
		werr = cerr
	}
	if werr == nil {
		werr = os.Rename(tmp.Name(), b.path)
	}
	if werr != nil {
		_ = os.Remove(tmp.Name())
		return fmt.Errorf("budget: persist: %w", werr)
	}
	return nil
}
