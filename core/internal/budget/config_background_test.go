// H1 (Kheira v1.1.0 C17; CHANGELOG R189, Cheng 9 Dec: "No need to set token limit for the helpers"): the background
// agent has no day budget. agent_daily_usd is the default for agents without their own entry; the background agent
// always has its own entry (0 = unlimited) unless the owner names it in [budget.agents]. The node month limit stays.
package budget

import (
	"path/filepath"
	"testing"
	"time"
)

func TestBackgroundAgentHasNoDayLimit(t *testing.T) {
	c, err := ParseConfig([]byte("[budget]\nagent_daily_usd = 5\nnode_monthly_usd = 100\n[budget.agents]\ncoder = 2\n"))
	if err != nil {
		t.Fatal(err)
	}
	if v, ok := c.Agents[BackgroundAgent]; !ok || v != 0 {
		t.Fatalf("background entry = %v %v, want an explicit 0", v, ok)
	}
	b := &Budget{cfg: c}
	if got := b.dayLimit(BackgroundAgent); got != 0 {
		t.Fatalf("background day limit = %v, want 0 (unlimited)", got)
	}
	if got := b.dayLimit("coder"); got != 2 {
		t.Fatalf("coder day limit = %v, want 2", got)
	}
	if got := b.dayLimit("writer"); got != 5 {
		t.Fatalf("writer day limit = %v, want the default 5", got)
	}
	if c.NodeMonthlyUSD != 100 {
		t.Fatalf("node month limit = %v, want 100 (it stays)", c.NodeMonthlyUSD)
	}

	// a missing config file: the same entry
	m, err := LoadConfig(filepath.Join(t.TempDir(), "missing.toml"))
	if err != nil || m.Agents[BackgroundAgent] != 0 || m.Location != time.UTC {
		t.Fatalf("missing file: %+v %v", m, err)
	}
	if _, ok := m.Agents[BackgroundAgent]; !ok {
		t.Fatal("missing file: no background entry")
	}

	// the owner may still name it on purpose
	o, err := ParseConfig([]byte("[budget]\nagent_daily_usd = 5\n[budget.agents]\nbackground = 1.5\n"))
	if err != nil || o.Agents[BackgroundAgent] != 1.5 {
		t.Fatalf("owner entry kept: %+v %v", o, err)
	}
}
