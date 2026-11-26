// Spec 013 / docs/spec/03-architecture.md section 5.1 K2 (ADR-006): ends aux probation. Nothing else called Healthy,
// so a staged slot stayed in probation forever and the next stage was refused.
package release

import (
	"context"
	"fmt"
	"time"
)

// Confirm outcomes.
const (
	ConfirmNone       = "none"        // not in probation (or stopped before a verdict)
	ConfirmPromoted   = "promoted"    // the slot ran healthy for the window and is now the confirmed one
	ConfirmRolledBack = "rolled_back" // the slot failed in the window and the LKG is current again
)

// DefaultConfirmGrace is how long past the deadline a not-yet-connected aux gets before the slot counts as failed.
const DefaultConfirmGrace = 2 * time.Minute

// DefaultConfirmMaxRestarts is the number of aux reconnects in the window that counts as a crashloop.
const DefaultConfirmMaxRestarts = 3

// ConfirmConfig drives ConfirmProbation.
type ConfirmConfig struct {
	// Probe reports whether the aux process is up (heartbeat session active) and how often it reconnected since core start.
	Probe       func() (running bool, restarts int)
	Poll        time.Duration // default 5s
	Grace       time.Duration // default DefaultConfirmGrace
	MaxRestarts int           // default DefaultConfirmMaxRestarts
	Sleep       func(ctx context.Context, d time.Duration) error
	Logf        func(format string, args ...any)
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// ConfirmProbation watches the slot in probation until its deadline (read from state.json, so a core restart resumes the
// original timer rather than starting a new one). A crashloop, or an aux still not running at deadline+grace, calls
// Failed (rollback + quarantine); an aux running at the deadline calls Healthy exactly once.
func (m *Manager) ConfirmProbation(ctx context.Context, cfg ConfirmConfig) (string, error) {
	on, until := m.Probation()
	if !on {
		return ConfirmNone, nil
	}
	if cfg.Poll <= 0 {
		cfg.Poll = 5 * time.Second
	}
	if cfg.Grace <= 0 {
		cfg.Grace = DefaultConfirmGrace
	}
	if cfg.MaxRestarts <= 0 {
		cfg.MaxRestarts = DefaultConfirmMaxRestarts
	}
	sleep := cfg.Sleep
	if sleep == nil {
		sleep = sleepCtx
	}
	logf := cfg.Logf
	if logf == nil {
		logf = func(string, ...any) {}
	}
	probe := cfg.Probe
	if probe == nil {
		probe = func() (bool, int) { return true, 0 }
	}
	_, base := probe()
	// A core started after deadline+grace (the check could not run before, or the host was down) has not seen its aux
	// reconnect yet: the grace counts from this start when the deadline is already behind us, so a healthy slot is not
	// rolled back on the first poll.
	graceEnd := until.Add(cfg.Grace)
	if late := m.nowFn().UTC().Add(cfg.Grace); late.After(graceEnd) {
		graceEnd = late
	}
	for {
		running, restarts := probe()
		if restarts-base >= cfg.MaxRestarts {
			return m.rollbackConfirm(logf, fmt.Sprintf("aux restarted %d times in probation", restarts-base))
		}
		now := m.nowFn().UTC()
		if !now.Before(until) {
			if running {
				if err := m.Healthy(); err != nil {
					return ConfirmNone, err
				}
				if on, _ := m.Probation(); on {
					return ConfirmNone, nil // clock disagreement: Healthy declined; leave it for the next start
				}
				logf("release: slot %s confirmed healthy after probation", m.Status().Current)
				return ConfirmPromoted, nil
			}
			if !now.Before(graceEnd) {
				return m.rollbackConfirm(logf, "aux not running at end of probation")
			}
		}
		if err := sleep(ctx, cfg.Poll); err != nil {
			return ConfirmNone, err
		}
	}
}

func (m *Manager) rollbackConfirm(logf func(string, ...any), reason string) (string, error) {
	if err := m.Failed(reason); err != nil {
		return ConfirmNone, err
	}
	logf("release: probation failed (%s); rolled back to the last known good slot", reason)
	return ConfirmRolledBack, nil
}
