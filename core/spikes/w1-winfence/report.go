// Spike W1 / N S7: Windows network fence (WFP), Job Object containment,
// local non-admin user isolation, and named-pipe DACL + client identity check.
//
// Implements:
//   - docs/spec/03-architecture.md §3.4 (Windows specifics) and §14 (Spike N S7 / W1)
//   - docs/spec/01-prd.md E05-S03 (Windows agent user) and E05-S10 (Windows pipe DACL, Job Object, WFP)
//   - docs/spec/05-design.md §2.1 (Windows named pipe transport and caller identity)
package main

import (
	"crypto/rand"
	"fmt"
	"math/big"
	"net"
	"strings"
	"sync"
	"time"
)

const (
	testUserName = "trellis-test-w1"
	testPipePath = `\\.\pipe\trellis-test-w1`
)

// StepResult is one step outcome in the spike's single JSON report.
type StepResult struct {
	Step   string `json:"step"`
	Status string `json:"status"` // "pass" or "fail"
	Detail string `json:"detail"`
}

// Report is the single JSON document printed by w1-winfence.
type Report struct {
	OK    bool         `json:"ok"`
	Steps []StepResult `json:"steps"`
}

// NewReport constructs an empty Report with OK initially true until any step fails.
func NewReport() Report {
	return Report{OK: true}
}

// AddStep appends a step result and updates Report.OK.
func (r *Report) AddStep(step string, ok bool, detail string) {
	status := "pass"
	if !ok {
		status = "fail"
		r.OK = false
	}
	r.Steps = append(r.Steps, StepResult{
		Step:   step,
		Status: status,
		Detail: detail,
	})
}

// TargetCheck records one TCP dial attempt made by the child process.
type TargetCheck struct {
	Target  string `json:"target"`
	Allowed bool   `json:"allowed"`
	Error   string `json:"error,omitempty"`
}

// ChildNetResult is the JSON emitted by `w1-winfence child`.
type ChildNetResult struct {
	PID    int           `json:"pid"`
	Checks []TargetCheck `json:"checks"`
}

// PipeChildResult is the JSON emitted by `w1-winfence child pipe <path>`.
type PipeChildResult struct {
	PID   int    `json:"pid"`
	Pipe  string `json:"pipe"`
	OK    bool   `json:"ok"`
	Reply string `json:"reply,omitempty"`
	Error string `json:"error,omitempty"`
}

// generatePassword returns a cryptographically random ASCII password of exact length
// containing uppercase, lowercase, digits, and safe symbols to satisfy Windows
// password complexity policies without NUL bytes.
func generatePassword(length int) (string, error) {
	if length < 8 {
		return "", fmt.Errorf("password length %d must be at least 8", length)
	}
	const (
		upper  = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
		lower  = "abcdefghijklmnopqrstuvwxyz"
		digits = "0123456789"
		syms   = "!@#%^&*-_=+"
		all    = upper + lower + digits + syms
	)
	classes := []string{upper, lower, digits, syms}
	buf := make([]byte, length)

	for i, cls := range classes {
		idx, err := randInt(len(cls))
		if err != nil {
			return "", err
		}
		buf[i] = cls[idx]
	}
	for i := len(classes); i < length; i++ {
		idx, err := randInt(len(all))
		if err != nil {
			return "", err
		}
		buf[i] = all[idx]
	}
	// Fisher-Yates shuffle with crypto/rand so class characters are not positional.
	for i := length - 1; i > 0; i-- {
		j, err := randInt(i + 1)
		if err != nil {
			return "", err
		}
		buf[i], buf[j] = buf[j], buf[i]
	}
	return string(buf), nil
}

func randInt(n int) (int, error) {
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		return 0, err
	}
	return int(v.Int64()), nil
}

func probeTCP(addr string, timeout time.Duration) TargetCheck {
	conn, err := net.DialTimeout("tcp", addr, timeout)
	if err != nil {
		return TargetCheck{
			Target:  addr,
			Allowed: false,
			Error:   err.Error(),
		}
	}
	_ = conn.Close()
	return TargetCheck{
		Target:  addr,
		Allowed: true,
	}
}

func startLoopbackListener(addr string) (net.Listener, func(), error) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, nil, err
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, acceptErr := ln.Accept()
			if acceptErr != nil {
				return
			}
			_ = c.Close()
		}
	}()
	stop := func() {
		_ = ln.Close()
		wg.Wait()
	}
	return ln, stop, nil
}

func evaluateChildNet(res ChildNetResult, checkV6 bool) error {
	want := map[string]bool{
		"1.1.1.1:443":     false,
		"127.0.0.1:20001": true,
		"127.0.0.1:30001": false,
	}
	if checkV6 {
		want["[::1]:20001"] = true
		want["[::1]:30001"] = false
	}

	seen := make(map[string]TargetCheck, len(res.Checks))
	for _, c := range res.Checks {
		seen[c.Target] = c
	}

	var errs []string
	for target, expectAllowed := range want {
		c, ok := seen[target]
		if !ok {
			errs = append(errs, fmt.Sprintf("missing target %s", target))
			continue
		}
		if c.Allowed != expectAllowed {
			errs = append(errs, fmt.Sprintf("%s: allowed=%v (want %v, err=%q)",
				target, c.Allowed, expectAllowed, c.Error))
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("unexpected child probe outcomes: %s", strings.Join(errs, "; "))
	}
	return nil
}
