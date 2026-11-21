package budget

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

// clock is a settable fake clock.
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) Now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) Set(t time.Time)     { c.mu.Lock(); c.t = t; c.mu.Unlock() }
func (c *clock) Add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }
func newClock(t time.Time) *clock    { return &clock{t: t} }
func mustLoc(t *testing.T, n string) *time.Location {
	t.Helper()
	l, err := time.LoadLocation(n)
	if err != nil {
		t.Skipf("time zone %s not available: %v", n, err)
	}
	return l
}

// memLedger is an in-memory ledger whose event ts comes from the fake clock (synthetic usage).
type memLedger struct {
	mu  sync.Mutex
	clk *clock
	evs []ledger.Event
}

func (l *memLedger) Read(from int64, limit int) ([]ledger.Event, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []ledger.Event
	for _, e := range l.evs {
		if e.Seq >= from && (limit <= 0 || len(out) < limit) {
			out = append(out, e)
		}
	}
	return out, nil
}

func (l *memLedger) Append(_ context.Context, evs []ledger.Event) ([]ledger.Receipt, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, e := range evs {
		e.Seq = int64(len(l.evs) + 1)
		e.TS = l.clk.Now().UTC().Format(time.RFC3339Nano)
		l.evs = append(l.evs, e)
	}
	return nil, nil
}

func (l *memLedger) usage(agent, lane string, cost float64) {
	p, _ := json.Marshal(map[string]any{"provider": "fake", "model": "m", "lane": lane, "input": 1, "output": 1,
		"cache_read": 0, "cache_write": 0, "cost": cost, "billed": true})
	_, _ = l.Append(context.Background(), []ledger.Event{{Kind: events.KindUsage, AgentID: agent, Principal: "agent:" + agent,
		Sensitivity: ledger.SensitivityInternal, Payload: p}})
}

func (l *memLedger) states() []map[string]any {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []map[string]any
	for _, e := range l.evs {
		if e.Kind == events.KindBudgetState {
			var m map[string]any
			_ = json.Unmarshal(e.Payload, &m)
			out = append(out, m)
		}
	}
	return out
}

func stateSeq(st []map[string]any, agent string) string {
	var s []string
	for _, m := range st {
		if m["agent_id"] == agent {
			s = append(s, m["state"].(string))
		}
	}
	return strings.Join(s, ",")
}

func TestParseConfig(t *testing.T) {
	c, err := ParseConfig([]byte("[node]\nid = \"x\"\n[budget]\ntimezone = \"UTC\" # tz\nagent_daily_usd = 5\nnode_monthly_usd = 100.5\n[budget.agents]\ncoder = 0.05\n[other]\nk = 1\n"))
	if err != nil {
		t.Fatal(err)
	}
	if c.AgentDailyUSD != 5 || c.NodeMonthlyUSD != 100.5 || c.Agents["coder"] != 0.05 || c.Location != time.UTC {
		t.Fatalf("config %+v", c)
	}
	for _, bad := range []string{"[budget]\nagent_daily_usd = -1\n", "[budget]\nnope = 1\n", "[budget]\ntimezone = \"Mars/Base\"\n"} {
		if _, err := ParseConfig([]byte(bad)); err == nil {
			t.Fatalf("%q: want error", bad)
		}
	}
	c, err = LoadConfig(filepath.Join(t.TempDir(), "missing.toml"))
	if err != nil || c.Location != time.UTC || c.AgentDailyUSD != 0 {
		t.Fatalf("missing file: %+v %v", c, err)
	}
}

func TestTotalsDayRolloverAndDST(t *testing.T) {
	ny := mustLoc(t, "America/New_York")
	// 2026-11-01 is the US DST end: 01:00-02:00 local happens twice; local midnight is 04:00 UTC before
	// and 05:00 UTC after.
	clk := newClock(time.Date(2026, 10, 31, 23, 30, 0, 0, ny))
	led := &memLedger{clk: clk}
	led.usage("coder", "main", 0.01) // Oct 31 local
	clk.Set(time.Date(2026, 11, 1, 0, 30, 0, 0, ny))
	led.usage("coder", "main", 0.02) // Nov 1 local, 04:30Z
	clk.Set(time.Date(2026, 11, 1, 23, 59, 0, 0, ny))
	led.usage("coder", "compaction", 0.04) // still Nov 1 local after the 25-hour day
	clk.Set(time.Date(2026, 11, 2, 0, 0, 1, 0, ny))
	led.usage("coder", "main", 0.08)

	b, err := Open(led, Options{Config: Config{Location: ny}, Now: clk.Now})
	if err != nil {
		t.Fatal(err)
	}
	tot := b.totals
	want := map[string]float64{"coder|2026-10-31": 0.01, "coder|2026-11-01": 0.06, "coder|2026-11-02": 0.08}
	for k, v := range want {
		if round(tot.AgentDay[k]) != v {
			t.Fatalf("AgentDay[%s] = %v, want %v (all %v)", k, tot.AgentDay[k], v, tot.AgentDay)
		}
	}
	if round(tot.NodeMonth["2026-10"]) != 0.01 || round(tot.NodeMonth["2026-11"]) != 0.14 {
		t.Fatalf("NodeMonth %v", tot.NodeMonth)
	}
	if round(tot.LaneDay["coder|compaction|2026-11-01"]) != 0.04 {
		t.Fatalf("LaneDay %v", tot.LaneDay)
	}
	// Updated on append: a new usage event is seen by the next status call without reopening.
	led.usage("coder", "main", 0.01)
	st, err := b.Status(context.Background(), "coder")
	if err != nil {
		t.Fatal(err)
	}
	if st.Agents[0].Day.SpentUSD != 0.09 || st.Agents[0].Day.ID != "2026-11-02" || st.TimeZone != "America/New_York" {
		t.Fatalf("status %+v", st)
	}
	// Same events in UTC bucket differently.
	bu, _ := Open(led, Options{Now: clk.Now})
	if round(bu.totals.AgentDay["coder|2026-11-01"]) != 0.03 {
		t.Fatalf("UTC buckets %v", bu.totals.AgentDay)
	}
}

func TestStateMachineTransitionsOncePerTransition(t *testing.T) {
	ctx := context.Background()
	clk := newClock(time.Date(2026, 11, 21, 10, 0, 0, 0, time.UTC))
	led := &memLedger{clk: clk}
	b, err := Open(led, Options{Config: Config{Location: time.UTC, Agents: map[string]float64{"coder": 0.10}}, Now: clk.Now,
		OverridesPath: filepath.Join(t.TempDir(), "budget.json")})
	if err != nil {
		t.Fatal(err)
	}
	check := func(wantStop bool) {
		t.Helper()
		r, err := b.Check(ctx, "agent:coder")
		if err != nil {
			t.Fatal(err)
		}
		if (r != nil) != wantStop {
			t.Fatalf("refusal %+v, want stop=%v", r, wantStop)
		}
	}
	check(false)
	led.usage("coder", "main", 0.05)
	check(false)
	if got := stateSeq(led.states(), "coder"); got != "" {
		t.Fatalf("states %q, want none below 80%%", got)
	}
	led.usage("coder", "main", 0.035) // 85%
	check(false)
	check(false)
	if got := stateSeq(led.states(), "coder"); got != "warning" {
		t.Fatalf("states %q", got)
	}
	led.usage("coder", "main", 0.02) // 105%: the call that crossed has completed; the next one stops
	check(true)
	check(true)
	if got := stateSeq(led.states(), "coder"); got != "warning,stopped" {
		t.Fatalf("states %q", got)
	}
	r, _ := b.Check(ctx, "coder")
	if r.Period != PeriodDay || r.SpentUSD != 0.105 || r.LimitUSD != 0.10 {
		t.Fatalf("refusal %+v", r)
	}
	// Raising the limit clears at once (and lands in warning at 0.105/0.125 = 84%).
	if _, err := b.Set(ctx, SetParams{AgentID: "coder", Period: PeriodDay, LimitUSD: 0.125}); err != nil {
		t.Fatal(err)
	}
	check(false)
	if got := stateSeq(led.states(), "coder"); got != "warning,stopped,cleared,warning" {
		t.Fatalf("states %q", got)
	}
	led.usage("coder", "main", 0.03)
	check(true)
	// Next local midnight clears the stop.
	clk.Set(time.Date(2026, 11, 22, 0, 0, 1, 0, time.UTC))
	check(false)
	check(false)
	if got := stateSeq(led.states(), "coder"); got != "warning,stopped,cleared,warning,stopped,cleared" {
		t.Fatalf("states %q", got)
	}
	st := led.states()
	last := st[len(st)-1]
	if last["period"] != "day" || last["spent_usd"] != 0.0 || last["limit_usd"] != 0.125 {
		t.Fatalf("cleared event %v", last)
	}
	// The override survives a reopen.
	b2, err := Open(led, Options{Config: Config{Agents: map[string]float64{"coder": 0.10}}, Now: clk.Now,
		OverridesPath: b.path})
	if err != nil || b2.DayLimit("coder") != 0.125 {
		t.Fatalf("persisted limit %v %v", b2.DayLimit("coder"), err)
	}
	if _, err := b.Set(ctx, SetParams{Period: "week", LimitUSD: 1}); err == nil {
		t.Fatal("bad period accepted")
	}
	if _, err := b.Set(ctx, SetParams{Period: PeriodDay, LimitUSD: -1}); err == nil {
		t.Fatal("negative limit accepted")
	}
}

func TestNodeMonthlyStopAndNonAgentCaller(t *testing.T) {
	ctx := context.Background()
	clk := newClock(time.Date(2026, 11, 30, 22, 0, 0, 0, time.UTC))
	led := &memLedger{clk: clk}
	b, _ := Open(led, Options{Config: Config{NodeMonthlyUSD: 1}, Now: clk.Now})
	led.usage("a", "main", 0.6)
	led.usage("b", "main", 0.5)
	r, err := b.Check(ctx, "")
	if err != nil || r == nil || r.Period != PeriodMonth || r.SpentUSD != 1.1 || r.LimitUSD != 1 {
		t.Fatalf("refusal %+v %v", r, err)
	}
	if r, _ := b.Check(ctx, "a"); r == nil || r.Period != PeriodMonth {
		t.Fatalf("agent a under node stop: %+v", r)
	}
	if got := stateSeq(led.states(), NodeAgent); got != "stopped" {
		t.Fatalf("node states %q", got)
	}
	clk.Set(time.Date(2026, 12, 1, 0, 0, 1, 0, time.UTC))
	if r, _ := b.Check(ctx, "a"); r != nil {
		t.Fatalf("new month still stopped: %+v", r)
	}
	if got := stateSeq(led.states(), NodeAgent); got != "stopped,cleared" {
		t.Fatalf("node states %q", got)
	}
}

// TestRestartNoDuplicateWarning uses the real SQLite ledger: a restarted budget rebuilds its states from
// the ledger and does not append the warning again.
func TestRestartNoDuplicateWarning(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "node-1")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	appendUsage := func(cost float64) {
		p, _ := json.Marshal(map[string]any{"provider": "fake", "model": "m", "lane": "main", "input": 1, "output": 1,
			"cache_read": 0, "cache_write": 0, "cost": cost, "billed": true})
		if _, err := w.Append(ctx, []ledger.Event{{Kind: events.KindUsage, AgentID: "coder", Principal: "agent:coder",
			Sensitivity: ledger.SensitivityInternal, Payload: p}}); err != nil {
			t.Fatal(err)
		}
	}
	cfg := Config{Agents: map[string]float64{"coder": 1}}
	count := func() (n int) {
		evs, _ := w.Read(1, 0)
		for _, e := range evs {
			if e.Kind == events.KindBudgetState {
				n++
			}
		}
		return n
	}
	b, err := Open(w, Options{Config: cfg})
	if err != nil {
		t.Fatal(err)
	}
	appendUsage(0.9)
	if r, err := b.Check(ctx, "coder"); r != nil || err != nil {
		t.Fatalf("%+v %v", r, err)
	}
	if count() != 1 {
		t.Fatalf("budget_state events %d, want 1", count())
	}
	for i := 0; i < 3; i++ {
		b2, err := Open(w, Options{Config: cfg})
		if err != nil {
			t.Fatal(err)
		}
		st, err := b2.Status(ctx, "")
		if err != nil {
			t.Fatal(err)
		}
		if st.Agents[0].Day.State != StateWarning || st.Agents[0].Day.SpentUSD != 0.9 {
			t.Fatalf("status after restart %+v", st)
		}
	}
	if count() != 1 {
		t.Fatalf("budget_state events after restarts %d, want 1 (no duplicate warning)", count())
	}
	// A budget_state appended by someone else than the core does not change the state.
	p, _ := json.Marshal(map[string]any{"agent_id": "coder", "period": "day", "spent_usd": 0, "limit_usd": 1, "state": "ok"})
	_, _ = w.Append(ctx, []ledger.Event{{Kind: events.KindBudgetState, AgentID: "coder", Principal: "agent:coder",
		Sensitivity: ledger.SensitivityInternal, Payload: p}})
	b3, _ := Open(w, Options{Config: cfg})
	if _, _ = b3.Check(ctx, "coder"); count() != 2 {
		t.Fatalf("forged ok re-triggered a warning: %d events", count())
	}
}
