// Package stop manages the local emergency stop file (<StateDir>/stop.json)
// (docs/spec/03-architecture.md K10, docs/spec/05-design.md 2.2/3.2/3.3/5.1, E27-S03).
package stop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

const (
	ScopeNode = "node"
	FileName  = "stop.json"
)

type Record struct {
	Scope        string    `json:"scope"`
	SetBy        string    `json:"set_by"`
	SetAt        time.Time `json:"set_at"`
	KillInflight bool      `json:"kill_inflight"`
}

type Status struct {
	Local        bool       `json:"local"`
	Fleet        bool       `json:"fleet"`
	Scope        string     `json:"scope,omitempty"`
	Since        *time.Time `json:"since,omitempty"`
	By           string     `json:"by,omitempty"`
	KillInflight bool       `json:"kill_inflight"`
}

type Config struct {
	StateDir string
	Ledger   *ledger.Writer
	Now      func() time.Time
}

type Store struct {
	mu       sync.Mutex
	stateDir string
	path     string
	ledger   *ledger.Writer
	nowFn    func() time.Time
}

func NewStore(cfg Config) (*Store, error) {
	dir := filepath.Clean(strings.TrimSpace(cfg.StateDir))
	if dir == "" || (dir == "." && strings.TrimSpace(cfg.StateDir) == "") {
		return nil, errs.New(errs.E_BAD_REQUEST, "stop: state_dir must not be empty")
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	return &Store{
		stateDir: dir,
		path:     filepath.Join(dir, FileName),
		ledger:   cfg.Ledger,
		nowFn:    nowFn,
	}, nil
}

func (s *Store) Path() string { return s.path }

func (s *Store) Status() (Status, error) {
	raw, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Status{}, nil
		}
		return Status{}, fmt.Errorf("stop: read %q: %w", s.path, err)
	}
	var rec Record
	if err := json.Unmarshal(raw, &rec); err != nil {
		return Status{}, fmt.Errorf("stop: decode %q: %w", s.path, err)
	}
	t := rec.SetAt.UTC()
	return Status{Local: true, Scope: rec.Scope, Since: &t, By: rec.SetBy, KillInflight: rec.KillInflight}, nil
}

func (s *Store) Guard() error {
	if s == nil {
		return nil
	}
	st, err := s.Status()
	if err != nil {
		return errs.New(errs.E_STOPPED, fmt.Sprintf("stop: state unreadable: %v", err))
	}
	if st.Local || st.Fleet {
		return errs.New(errs.E_STOPPED, fmt.Sprintf("emergency stop active (scope=%s by=%s)", st.Scope, st.By))
	}
	return nil
}

func (s *Store) Set(ctx context.Context, by string, killInflight bool) error {
	if strings.TrimSpace(by) == "" {
		by = "admin"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec := Record{Scope: ScopeNode, SetBy: by, SetAt: s.nowFn().UTC(), KillInflight: killInflight}
	raw, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return fmt.Errorf("stop: encode record: %w", err)
	}
	if err := writeStopFile(s.path, append(raw, '\n')); err != nil {
		return err
	}
	return s.appendEvent(ctx, events.KindStopSet, by, killInflight)
}

func (s *Store) Clear(ctx context.Context, by string) error {
	if strings.TrimSpace(by) == "" {
		by = "admin"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	prev, prevErr := s.Status()
	if err := os.Remove(s.path); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("stop: remove %q: %w", s.path, err)
	}
	killInflight := prevErr == nil && prev.KillInflight
	return s.appendEvent(ctx, events.KindStopCleared, by, killInflight)
}

func (s *Store) Watch(ctx context.Context, interval time.Duration, onChange func(Status)) error {
	prev, prevErr := s.Status()
	return s.WatchFrom(ctx, interval, prev, prevErr, onChange)
}

// WatchFrom is Watch with a baseline the caller read synchronously, so a stop
// written between that read and the watcher goroutine starting is not missed.
func (s *Store) WatchFrom(ctx context.Context, interval time.Duration, prev Status, prevErr error, onChange func(Status)) error {
	if interval <= 0 {
		interval = 200 * time.Millisecond
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
			cur, err := s.Status()
			if err != nil {
				continue
			}
			if prevErr != nil || !statusEqual(prev, cur) {
				prev, prevErr = cur, nil
				if onChange != nil {
					onChange(cur)
				}
			}
		}
	}
}

func statusEqual(a, b Status) bool {
	if a.Local != b.Local || a.Fleet != b.Fleet || a.Scope != b.Scope || a.By != b.By || a.KillInflight != b.KillInflight {
		return false
	}
	if (a.Since == nil) != (b.Since == nil) {
		return false
	}
	return a.Since == nil || a.Since.Equal(*b.Since)
}

func (s *Store) appendEvent(ctx context.Context, kind, by string, killInflight bool) error {
	if s.ledger == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	raw, err := json.Marshal(map[string]any{"scope": ScopeNode, "by": by, "kill_inflight": killInflight})
	if err != nil {
		return err
	}
	canon, err := jcs.Transform(raw)
	if err != nil {
		return err
	}
	_, err = s.ledger.Append(ctx, []ledger.Event{{
		Kind:        kind,
		Principal:   by,
		Sensitivity: ledger.SensitivityInternal,
		Payload:     canon,
	}})
	return err
}
