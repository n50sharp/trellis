// [budget] and [fleet] of core.toml (v1.2.0 N2b): behaviour pinned across the move to the shared TOML reader.
package budget

import (
	"reflect"
	"strings"
	"testing"
)

// A pasted key on a bad line must never reach the log: only the line number is reported.
func TestBadCoreLineLoggedByNumberOnly(t *testing.T) {
	d := ParseCore([]byte("[nous]\napi_key = sk-secret\n"))
	want := []string{"core config line 2: not valid TOML"}
	if !reflect.DeepEqual(d.Bad, want) {
		t.Errorf("Bad = %q, want %q", d.Bad, want)
	}
}

func TestCoreConfigErrorsNameLineAndTable(t *testing.T) {
	for body, want := range map[string]string{
		"[budget]\nagent_daily_usd = \"5\"\n": "core config line 2: want a non-negative number",
		"[budget.agents]\ncoder = -1\n":       "core config line 2: agent \"coder\": want a non-negative number",
		"[budget]\n\nnope = 1\n":              "core config line 3: unknown key \"nope\"",
		"[fleet]\nheartbeat_s = 3601\n":       "core config line 2: [fleet] 3601 out of range 1..3600",
		"[fleet]\nenabled = true\nnope = 1\n": "core config line 3: [fleet] unknown key \"nope\"",
	} {
		_, err := ParseConfig([]byte(body))
		if strings.HasPrefix(body, "[fleet]") {
			_, err = ParseFleetConfig([]byte(body))
		}
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: got %v, want %q", body, err, want)
		}
	}
}
