// Package budget is the core budget gate (K6): daily and monthly spend totals from `usage` ledger
// events, the ok -> warning -> stopped -> cleared state machine with `budget_state` events, the
// E_CAP_REACHED stop gate used by the egress proxy before a model net.request, and the credential
// pool with cooldown (pool.go).
//
// Specification references:
//   - specs/005-m1-agent-works-unattended/plan.md design decisions 6 (budgets in the core egress) and 7
//     (credential pool in the core)
//   - specs/005-m1-agent-works-unattended/spec.md scenarios 6 (fallback) and 7 (budgets)
//   - docs/spec/01-prd.md stories E20-S05 (budgets), E20-S04 (usage), E20-S02 (credential pool half)
//   - schema/v1/events.json kinds usage, budget_state, fallback; schema/v1/errors.json E_CAP_REACHED,
//     E_RATE_LIMITED
package budget

import (
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
)

// Config is the [budget] table of the core config file:
//
//	[budget]
//	timezone = "Europe/Paris"   # IANA name; default UTC
//	agent_daily_usd = 5.0       # default daily limit per agent; 0 or absent = unlimited
//	node_monthly_usd = 100.0    # node limit per local month; 0 or absent = unlimited
//
//	[budget.agents]             # per-agent daily limits, override agent_daily_usd
//	coder = 2.5
//
// Other tables of the file are ignored (they belong to other core components).
//
// The background agent (C17, CHANGELOG R189 "No need to set token limit for the helpers") always has its own
// entry: 0 (unlimited) unless [budget.agents] names it, so agent_daily_usd never applies to it. The node month
// limit still covers its spend.
type Config struct {
	Location       *time.Location
	AgentDailyUSD  float64
	NodeMonthlyUSD float64
	Agents         map[string]float64
}

// BackgroundAgent is the agent id of the per-machine background helper (docs/78-v110-design.md 6.2).
const BackgroundAgent = "background"

// withHelperDefaults gives the background agent an explicit unlimited day entry unless the owner set one.
func withHelperDefaults(c Config) Config {
	if c.Agents == nil {
		c.Agents = map[string]float64{}
	}
	if _, ok := c.Agents[BackgroundAgent]; !ok {
		c.Agents[BackgroundAgent] = 0
	}
	return c
}

// DefaultConfigPath is the core config file read by trellisd serve.
func DefaultConfigPath() string {
	if runtime.GOOS == "windows" {
		return `C:\ProgramData\Trellis\config\core.toml`
	}
	return "/etc/trellis/core.toml"
}

// LoadConfig reads the [budget] keys from path. A missing file is the default config (UTC, no limits).
func LoadConfig(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return withHelperDefaults(Config{Location: time.UTC, Agents: map[string]float64{}}), nil
	}
	if err != nil {
		return Config{}, fmt.Errorf("read core config %q: %w", path, err)
	}
	return ParseConfig(data)
}

// ParseConfig parses the [budget] and [budget.agents] tables (TOML subset: string and number values,
// # comments).
func ParseConfig(data []byte) (Config, error) {
	c := Config{Location: time.UTC, Agents: map[string]float64{}}
	section := ""
	bad := func(n int, f string, a ...any) error {
		return errs.New(errs.EBadRequest, fmt.Sprintf("core config line %d: ", n)+fmt.Sprintf(f, a...))
	}
	for i, raw := range strings.Split(string(data), "\n") {
		n := i + 1
		line := strings.TrimSpace(stripComment(raw))
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section = strings.TrimSpace(line[1 : len(line)-1])
			continue
		}
		if section != "budget" && section != "budget.agents" {
			continue
		}
		key, val, ok := strings.Cut(line, "=")
		if !ok {
			return Config{}, bad(n, "expected key = value")
		}
		key, val = strings.TrimSpace(key), strings.TrimSpace(val)
		if section == "budget.agents" {
			f, err := parseUSD(val)
			if err != nil {
				return Config{}, bad(n, "agent %q: %v", key, err)
			}
			c.Agents[strings.Trim(key, `"`)] = f
			continue
		}
		var err error
		switch key {
		case "timezone":
			var name string
			if name, err = unquote(val); err == nil {
				c.Location, err = time.LoadLocation(name)
			}
		case "agent_daily_usd":
			c.AgentDailyUSD, err = parseUSD(val)
		case "node_monthly_usd":
			c.NodeMonthlyUSD, err = parseUSD(val)
		default:
			err = fmt.Errorf("unknown key %q", key)
		}
		if err != nil {
			return Config{}, bad(n, "%v", err)
		}
	}
	return withHelperDefaults(c), nil
}

func parseUSD(s string) (float64, error) {
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || f < 0 || f != f {
		return 0, fmt.Errorf("want a non-negative number, got %q", s)
	}
	return f, nil
}

func stripComment(s string) string {
	inQ := false
	for i := 0; i < len(s); i++ {
		switch {
		case s[i] == '"':
			inQ = !inQ
		case s[i] == '#' && !inQ:
			return s[:i]
		}
	}
	return s
}

func unquote(s string) (string, error) {
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		return strconv.Unquote(s)
	}
	return "", fmt.Errorf("expected quoted string, got %q", s)
}
