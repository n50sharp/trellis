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
	"errors"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/tomlsub"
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
// The background agent (owner: "No need to set token limit for the helpers") always has its own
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

// ReadCore reads the core config file. A missing file reads as empty, which every table parses to its defaults.
func ReadCore(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return nil, fmt.Errorf("read core config %q: %w", path, err)
	}
	return data, nil
}

// CoreEntry is one line of a core.toml table: the tomlsub entry plus the value as written. A line tomlsub
// refuses is still listed, for the table that owns it to judge: its Value is then no TOML type (so Str and Int
// refuse it), and its Key is empty when the line has no "=".
type CoreEntry struct {
	tomlsub.Entry
	Raw string
}

type notTOML string

// Bool accepts the spellings core.toml has always taken: true/false, TRUE/FALSE, 1/0 (strconv.ParseBool).
func (e CoreEntry) Bool() (bool, error) {
	b, err := strconv.ParseBool(e.Raw)
	if err != nil {
		return false, fmt.Errorf("expected true or false, got %v", e.Raw)
	}
	return b, nil
}

// CoreDoc is a parsed core.toml.
type CoreDoc struct {
	tables map[string][]CoreEntry
	Bad    []string // one message per line that is not valid TOML
}

// ParseCore is the one reader of core.toml text. It takes each line through internal/tomlsub and never fails:
// a line that is not valid TOML only matters to the table it sits in, so it cannot stop an unrelated one.
func ParseCore(data []byte) CoreDoc {
	d := CoreDoc{tables: map[string][]CoreEntry{}}
	table := ""
	for i, text := range strings.Split(string(data), "\n") {
		line := strings.TrimSpace(tomlsub.StripComment(text))
		if line == "" {
			continue
		}
		doc, err := tomlsub.Parse([]byte(line), "")
		if err != nil { // the line number only: the text may be a pasted key, and this goes to the log
			d.Bad = append(d.Bad, fmt.Sprintf("core config line %d: not valid TOML", i+1))
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			table = strings.TrimSpace(line[1 : len(line)-1])
			continue
		}
		var e CoreEntry
		key, val, ok := strings.Cut(line, "=")
		e.Raw = strings.TrimSpace(val)
		switch {
		case err == nil && len(doc.Tables[0].Entries) == 1:
			e.Entry = doc.Tables[0].Entries[0]
		case ok:
			e.Key, e.Value = strings.Trim(strings.TrimSpace(key), `"`), notTOML(e.Raw)
			// Only the key is bad (e.g. an agent id with a dot): keep the typed value.
			if v, err := tomlsub.Parse([]byte("v="+e.Raw), ""); err == nil {
				e.Value = v.Tables[0].Entries[0].Value
			}
		}
		e.Line = i + 1
		d.tables[table] = append(d.tables[table], e)
	}
	return d
}

// Table is the lines of every [name] header, in file order.
func (d CoreDoc) Table(name string) []CoreEntry { return d.tables[name] }

// Each calls set for every line of [table]; an error gets the line number and prefix.
func (d CoreDoc) Each(table, prefix string, set func(CoreEntry) error) error {
	for _, e := range d.tables[table] {
		err := errors.New("expected key = value")
		if e.Key != "" {
			err = set(e)
		}
		if err != nil {
			return errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("core config line %d: %s%v", e.Line, prefix, err))
		}
	}
	return nil
}

// LoadConfig reads the [budget] keys from path. A missing file is the default config (UTC, no limits).
func LoadConfig(path string) (Config, error) {
	data, err := ReadCore(path)
	if err != nil {
		return Config{}, err
	}
	return ParseConfig(data)
}

// ParseConfig parses the [budget] and [budget.agents] tables; other tables are ignored.
func ParseConfig(data []byte) (Config, error) { return ConfigTable(ParseCore(data)) }

// ConfigTable reads [budget] and [budget.agents] from an already parsed core config.
func ConfigTable(doc CoreDoc) (Config, error) {
	c := Config{Location: time.UTC, Agents: map[string]float64{}}
	err := doc.Each("budget", "", func(e CoreEntry) (err error) {
		switch e.Key {
		case "timezone":
			var name string
			if name, err = e.Str(); err == nil {
				c.Location, err = time.LoadLocation(name)
			}
		case "agent_daily_usd":
			c.AgentDailyUSD, err = usd(e)
		case "node_monthly_usd":
			c.NodeMonthlyUSD, err = usd(e)
		default:
			err = fmt.Errorf("unknown key %q", e.Key)
		}
		return err
	})
	if err != nil {
		return Config{}, err
	}
	err = doc.Each("budget.agents", "", func(e CoreEntry) (err error) {
		if c.Agents[e.Key], err = usd(e); err != nil {
			return fmt.Errorf("agent %q: %v", e.Key, err)
		}
		return nil
	})
	if err != nil {
		return Config{}, err
	}
	return withHelperDefaults(c), nil
}

func usd(e CoreEntry) (float64, error) {
	f, ok := e.Value.(float64)
	if !ok || f < 0 {
		return 0, fmt.Errorf("want a non-negative number, got %v", e.Value)
	}
	return f, nil
}
