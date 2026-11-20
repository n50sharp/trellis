//go:build windows && privileged

package main

import (
	"encoding/json"
	"testing"
)

func TestPrivilegedWindowsFenceSpike(t *testing.T) {
	report := runSpike()
	raw, _ := json.MarshalIndent(report, "", "  ")
	t.Logf("spike report:\n%s", string(raw))

	if !report.OK {
		t.Fatalf("w1-winfence spike failed; see report above")
	}
	if len(report.Steps) != 6 {
		t.Fatalf("expected 6 steps in report, got %d", len(report.Steps))
	}
	for _, s := range report.Steps {
		if s.Status != "pass" {
			t.Errorf("step %s failed: %s", s.Step, s.Detail)
		}
	}
}
