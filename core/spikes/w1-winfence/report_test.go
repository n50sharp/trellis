package main

import (
	"encoding/json"
	"net"
	"strings"
	"testing"
	"time"
)

func TestGeneratePassword(t *testing.T) {
	pw1, err := generatePassword(32)
	if err != nil {
		t.Fatalf("generatePassword(32) error: %v", err)
	}
	if len(pw1) != 32 {
		t.Fatalf("len(pw1) = %d, want 32", len(pw1))
	}
	if strings.ContainsRune(pw1, 0) {
		t.Fatalf("password contains NUL byte")
	}

	var hasUpper, hasLower, hasDigit, hasSym bool
	for i := 0; i < len(pw1); i++ {
		c := pw1[i]
		switch {
		case c >= 'A' && c <= 'Z':
			hasUpper = true
		case c >= 'a' && c <= 'z':
			hasLower = true
		case c >= '0' && c <= '9':
			hasDigit = true
		default:
			hasSym = true
		}
	}
	if !hasUpper || !hasLower || !hasDigit || !hasSym {
		t.Fatalf("password %q missing character class (upper=%v lower=%v digit=%v sym=%v)",
			pw1, hasUpper, hasLower, hasDigit, hasSym)
	}

	pw2, err := generatePassword(32)
	if err != nil {
		t.Fatalf("second generatePassword(32) error: %v", err)
	}
	if pw1 == pw2 {
		t.Fatalf("two generated passwords collided: %q", pw1)
	}
}

func TestEvaluateChildNet(t *testing.T) {
	passing := ChildNetResult{
		Checks: []TargetCheck{
			{Target: "1.1.1.1:443", Allowed: false, Error: "connectex: permission denied"},
			{Target: "127.0.0.1:20001", Allowed: true},
			{Target: "127.0.0.1:30001", Allowed: false, Error: "connectex: permission denied"},
		},
	}
	if err := evaluateChildNet(passing, false); err != nil {
		t.Fatalf("expected passing result, got error: %v", err)
	}

	passingV6 := ChildNetResult{
		Checks: append(append([]TargetCheck{}, passing.Checks...),
			TargetCheck{Target: "[::1]:20001", Allowed: true},
			TargetCheck{Target: "[::1]:30001", Allowed: false, Error: "connectex: permission denied"},
		),
	}
	if err := evaluateChildNet(passingV6, true); err != nil {
		t.Fatalf("expected passing v6 result, got error: %v", err)
	}

	cases := []struct {
		name   string
		checks []TargetCheck
		wantV6 bool
	}{
		{
			name: "public_egress_leaked",
			checks: []TargetCheck{
				{Target: "1.1.1.1:443", Allowed: true},
				{Target: "127.0.0.1:20001", Allowed: true},
				{Target: "127.0.0.1:30001", Allowed: false},
			},
		},
		{
			name: "allowed_loopback_blocked",
			checks: []TargetCheck{
				{Target: "1.1.1.1:443", Allowed: false},
				{Target: "127.0.0.1:20001", Allowed: false, Error: "blocked"},
				{Target: "127.0.0.1:30001", Allowed: false},
			},
		},
		{
			name: "disallowed_loopback_allowed",
			checks: []TargetCheck{
				{Target: "1.1.1.1:443", Allowed: false},
				{Target: "127.0.0.1:20001", Allowed: true},
				{Target: "127.0.0.1:30001", Allowed: true},
			},
		},
		{
			name:   "v6_allowed_loopback_blocked",
			wantV6: true,
			checks: []TargetCheck{
				{Target: "1.1.1.1:443", Allowed: false},
				{Target: "127.0.0.1:20001", Allowed: true},
				{Target: "127.0.0.1:30001", Allowed: false},
				{Target: "[::1]:20001", Allowed: false},
				{Target: "[::1]:30001", Allowed: false},
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := evaluateChildNet(ChildNetResult{Checks: tc.checks}, tc.wantV6); err == nil {
				t.Fatalf("expected failure for %s, got nil", tc.name)
			}
		})
	}
}

func TestReportJSON(t *testing.T) {
	r := NewReport()
	r.AddStep("1_create_user", true, "created trellis-test-w1")
	r.AddStep("2_wfp_filters", false, "FwpmEngineOpen0 failed")

	if r.OK {
		t.Fatalf("expected report.OK = false when a step failed")
	}

	raw, err := json.Marshal(r)
	if err != nil {
		t.Fatalf("json.Marshal(report): %v", err)
	}

	var decoded Report
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("json.Unmarshal(report): %v", err)
	}
	if len(decoded.Steps) != 2 {
		t.Fatalf("len(decoded.Steps) = %d, want 2", len(decoded.Steps))
	}
	if decoded.Steps[0].Status != "pass" || decoded.Steps[1].Status != "fail" {
		t.Fatalf("unexpected step statuses: %+v", decoded.Steps)
	}
}

func TestLoopbackProbe(t *testing.T) {
	ln, stop, err := startLoopbackListener("127.0.0.1:0")
	if err != nil {
		t.Fatalf("startLoopbackListener: %v", err)
	}
	defer stop()

	okRes := probeTCP(ln.Addr().String(), 500*time.Millisecond)
	if !okRes.Allowed {
		t.Fatalf("expected probeTCP to succeed against %s, got error %q", ln.Addr(), okRes.Error)
	}

	// Probe an unbound closed port on loopback (pick an ephemeral port and close it first).
	tmp, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	closedAddr := tmp.Addr().String()
	_ = tmp.Close()

	failRes := probeTCP(closedAddr, 500*time.Millisecond)
	if failRes.Allowed {
		t.Fatalf("expected probeTCP to fail against closed %s", closedAddr)
	}
}
