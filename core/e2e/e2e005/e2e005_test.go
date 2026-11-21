//go:build e2e && privileged

// Package e2e005_test runs the spec-005 end-to-end acceptance suite (scenarios 1 to 8 of
// specs/005-m1-agent-works-unattended/spec.md) on Linux (root in LXD) and Windows (LocalSystem).
// Spec: specs/005-m1-agent-works-unattended/spec.md ("Acceptance scenarios" 1-8).
package e2e005_test

import (
	"fmt"
	"testing"
)

func TestE2E005Acceptance(t *testing.T) {
	requirePrivileged(t)
	env := resolveE5Env(t)
	s := setupE5(t, env)

	scenarios := []struct {
		num  int
		name string
		fn   func(*testing.T)
	}{
		{1, "Scenario1_ApprovedEscalation", s.testScenario1},
		{2, "Scenario2_DenialSilenceDurability", s.testScenario2},
		{3, "Scenario3_UntrustedTextCannotApprove", s.testScenario3},
		{4, "Scenario4_Cron", s.testScenario4},
		{5, "Scenario5_Checkpoints", s.testScenario5},
		{6, "Scenario6_Fallback", s.testScenario6},
		{7, "Scenario7_Budgets", s.testScenario7},
		{8, "Scenario8_Audit", s.testScenario8},
	}

	passed := 0
	for _, sc := range scenarios {
		ok := t.Run(sc.name, func(t *testing.T) {
			sc.fn(t)
		})
		if ok {
			passed++
			fmt.Printf("SCENARIO %d PASS (%s)\n", sc.num, sc.name)
		} else {
			fmt.Printf("SCENARIO %d FAIL (%s)\n", sc.num, sc.name)
		}
	}
	if passed == len(scenarios) {
		fmt.Println("E2E005 PASS")
	}
}
