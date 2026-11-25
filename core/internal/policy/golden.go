// Spec 013 (tasks.md Contracts): the golden loop as package code, shared by TestGoldenCases and policy.check.
package policy

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// LoadGolden reads every *.json golden case in dir, sorted by file name.
func LoadGolden(dir string) ([]GoldenCase, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil {
		return nil, err
	}
	slices.Sort(files)
	var out []GoldenCase
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			return nil, err
		}
		var c GoldenCase
		if err := json.Unmarshal(data, &c); err != nil {
			return nil, fmt.Errorf("%s: %w", f, err)
		}
		out = append(out, c)
	}
	return out, nil
}

func describe(eff Effect, hard bool, reasons []string) string {
	s := string(eff)
	if hard {
		s += " hardline"
	}
	return s + " [" + strings.Join(reasons, ",") + "]"
}

// RunGolden decides every case against eng ("none" cases use the no-bundle engine, "broad" a permit-all
// over eng's schema) and names every case whose decision, hardline flag or reasons differ.
func RunGolden(eng *Engine, cases []GoldenCase) GoldenResult {
	res := GoldenResult{Total: len(cases), Flipped: []GoldenFlip{}}
	engines := map[string]*Engine{"": eng, "none": NewNoBundleEngine()}
	for _, c := range cases {
		var want struct {
			Decision Effect   `json:"decision"`
			Reasons  []string `json:"reasons"`
			Hardline bool     `json:"hardline"`
		}
		var req Request
		wantStr, gotStr := "invalid case", "invalid case"
		e := engines[c.Bundle]
		if e == nil && c.Bundle == "broad" {
			if cur := eng.active.Load(); cur != nil {
				e, _ = NewEngine(Bundle{Version: "broad-permit", Schema: cur.schemaBytes,
					Policies: []byte(`@id("broad-permit-all") permit (principal, action, resource);`)})
				engines["broad"] = e
			}
		}
		if e != nil && json.Unmarshal(c.Expected, &want) == nil && json.Unmarshal(c.Request, &req) == nil {
			got := e.Decide(req)
			wantReasons := slices.Clone(want.Reasons)
			slices.Sort(wantReasons)
			if got.Effect == want.Decision && got.Hardline == want.Hardline && slices.Equal(got.Reasons, wantReasons) {
				res.Passed++
				continue
			}
			wantStr = describe(want.Decision, want.Hardline, wantReasons)
			gotStr = describe(got.Effect, got.Hardline, got.Reasons)
			if got.Effect != want.Decision {
				wantStr, gotStr = string(want.Decision), string(got.Effect)
			}
		}
		res.Flipped = append(res.Flipped, GoldenFlip{Name: c.Name, Expected: wantStr, Got: gotStr})
	}
	return res
}
