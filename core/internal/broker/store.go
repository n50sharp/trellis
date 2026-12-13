package broker

// Durable parked requests (plan decision 3): pending escalations survive a core restart until their TTL;
// silence never approves.

import (
	"encoding/json"
	"sort"
	"sync"
	"time"

	"trellis.dev/core/internal/errs"
)

// TTL bounds for parked requests.
const (
	DefaultTTL = 15 * time.Minute
	MaxTTL     = 24 * time.Hour
	// keepDone is how long decided requests stay queryable through escalation.status / approvals.show.
	keepDone = 7 * 24 * time.Hour
)

// Request states.
const (
	StatePending  = "pending"  // parked, waiting for the owner
	StateApproved = "approved" // grant issued, running
	StateDenied   = "denied"   // owner denied or policy forbid
	StateExpired  = "expired"  // TTL passed without a decision
	StateDone     = "done"     // ran, exit code 0
	StateFailed   = "failed"   // ran with a non-zero exit, or could not run
	StateRefused  = "refused"  // untrusted provenance only; never parked
)

// Terminal reports whether state is final.
func Terminal(state string) bool {
	switch state {
	case StateDenied, StateExpired, StateDone, StateFailed, StateRefused:
		return true
	}
	return false
}

// Provenance names a source the justification came from (a tool result id or web content id) and whether
// that source is trusted ("trusted" or "untrusted"; E10-S06).
type Provenance struct {
	ID    string `json:"id"`
	Trust string `json:"trust"`
}

// Result is the outcome of a run.
type Result struct {
	ExitCode      int    `json:"exit_code"`
	StdoutRef     string `json:"stdout_ref,omitempty"`
	StderrRef     string `json:"stderr_ref,omitempty"`
	TranscriptRef string `json:"transcript_ref,omitempty"`
	Error         string `json:"error,omitempty"`
}

// Request is one escalation as stored.
type Request struct {
	ID            string          `json:"id"`
	Op            Op              `json:"op"`
	Args          json.RawMessage `json:"args"`
	Cwd           string          `json:"cwd"`
	Binary        string          `json:"binary"`
	BinarySHA256  string          `json:"binary_sha256"`
	Digest        string          `json:"digest"`
	Risk          string          `json:"risk"`
	Justification string          `json:"justification"`
	Provenance    []Provenance    `json:"provenance,omitempty"`
	Principal     string          `json:"principal"`
	Agent         string          `json:"agent,omitempty"`
	Session       string          `json:"session,omitempty"`
	Created       time.Time       `json:"created"`
	Expires       time.Time       `json:"expires"`
	State         string          `json:"state"`
	Approver      string          `json:"approver,omitempty"`
	Reason        string          `json:"reason,omitempty"`
	DecidedAt     *time.Time      `json:"decided_at,omitempty"`
	GrantID       string          `json:"grant_id,omitempty"`
	Result        *Result         `json:"result,omitempty"`
}

// Action returns the action the request authorises.
func (r Request) Action() Action {
	return Action{Op: r.Op, Binary: r.Binary, BinarySHA256: r.BinarySHA256, Args: r.Args, Cwd: r.Cwd}
}

// Store keeps requests in one JSON file, rewritten atomically on every change.
type Store struct {
	mu   sync.Mutex
	path string
	reqs map[string]*Request
}

// OpenStore loads (or creates) the request store at path.
func OpenStore(path string) (*Store, error) {
	s := &Store{path: path, reqs: map[string]*Request{}}
	if err := readJSON(path, &s.reqs); err != nil {
		return nil, err
	}
	if s.reqs == nil {
		s.reqs = map[string]*Request{}
	}
	return s, nil
}

// TTL returns the effective TTL for ttlS seconds (0 = default) or E_BAD_REQUEST past the maximum.
func TTL(ttlS int) (time.Duration, error) {
	switch {
	case ttlS == 0:
		return DefaultTTL, nil
	case ttlS < 0 || time.Duration(ttlS)*time.Second > MaxTTL:
		return 0, errs.New(errs.E_BAD_REQUEST, "broker: ttl_s must be between 1 and 86400")
	}
	return time.Duration(ttlS) * time.Second, nil
}

func (s *Store) saveLocked(next map[string]*Request) error {
	if err := writeJSON(s.path, next); err != nil {
		return err
	}
	s.reqs = next
	return nil
}

// update applies fn to a copy of the table and persists it; the in-memory table changes only on success.
func (s *Store) update(fn func(m map[string]*Request) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := make(map[string]*Request, len(s.reqs)+1)
	for k, v := range s.reqs {
		c := *v
		next[k] = &c
	}
	if err := fn(next); err != nil {
		return err
	}
	return s.saveLocked(next)
}

// Put inserts or replaces r (and prunes terminal requests older than a week).
func (s *Store) Put(r Request, now time.Time) error {
	return s.update(func(m map[string]*Request) error {
		for id, old := range m {
			if Terminal(old.State) && old.DecidedAt != nil && now.Sub(*old.DecidedAt) > keepDone {
				delete(m, id)
			}
		}
		c := r
		m[r.ID] = &c
		return nil
	})
}

// Park stores a new pending request. Its id must be new.
func (s *Store) Park(r Request) error {
	r.State = StatePending
	return s.update(func(m map[string]*Request) error {
		if _, dup := m[r.ID]; dup {
			return errs.New(errs.E_CONFLICT, "broker: request "+r.ID+" exists")
		}
		c := r
		m[r.ID] = &c
		return nil
	})
}

// Get returns a copy of request id.
func (s *Store) Get(id string) (Request, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.reqs[id]
	if !ok {
		return Request{}, false
	}
	return *r, true
}

// List returns requests (all, or only those in state when non-empty), oldest first.
func (s *Store) List(state string) []Request {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Request, 0, len(s.reqs))
	for _, r := range s.reqs {
		if state == "" || r.State == state {
			out = append(out, *r)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Created.Equal(out[j].Created) {
			return out[i].Created.Before(out[j].Created)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// Decide moves a pending request to approved or denied. A request that is not pending returns E_CONFLICT
// (a second decision); one past its TTL is marked expired and returns E_EXPIRED.
func (s *Store) Decide(id string, approve bool, approver, reason string, now time.Time) (Request, error) {
	var out Request
	var expired bool
	err := s.update(func(m map[string]*Request) error {
		r, ok := m[id]
		switch {
		case !ok:
			return errs.New(errs.E_NOT_FOUND, "broker: no request "+id)
		case r.State != StatePending:
			return errs.New(errs.E_CONFLICT, "broker: request "+id+" is already "+r.State)
		}
		t := now
		r.DecidedAt = &t
		if !now.Before(r.Expires) {
			r.State, r.Reason, expired = StateExpired, "ttl elapsed", true
			out = *r
			return nil
		}
		r.Approver, r.Reason = approver, reason
		if approve {
			r.State = StateApproved
		} else {
			r.State = StateDenied
		}
		out = *r
		return nil
	})
	if err != nil {
		return Request{}, err
	}
	if expired {
		return out, errs.New(errs.E_EXPIRED, "broker: request "+id+" expired at "+out.Expires.UTC().Format(time.RFC3339))
	}
	return out, nil
}

// Expire marks every pending request whose TTL has passed as expired and returns them.
func (s *Store) Expire(now time.Time) ([]Request, error) {
	var out []Request
	err := s.update(func(m map[string]*Request) error {
		for _, r := range m {
			if r.State == StatePending && !now.Before(r.Expires) {
				t := now
				r.State, r.Reason, r.DecidedAt = StateExpired, "ttl elapsed", &t
				out = append(out, *r)
			}
		}
		if len(out) == 0 {
			return errNoChange
		}
		return nil
	})
	if err == errNoChange {
		return nil, nil
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, err
}

// Finish records the outcome of an approved request.
func (s *Store) Finish(id, state, grantID string, res *Result, now time.Time) (Request, error) {
	var out Request
	err := s.update(func(m map[string]*Request) error {
		r, ok := m[id]
		if !ok {
			return errs.New(errs.E_NOT_FOUND, "broker: no request "+id)
		}
		if Terminal(r.State) {
			return errs.New(errs.E_CONFLICT, "broker: request "+id+" is already "+r.State)
		}
		t := now
		r.State, r.GrantID, r.Result, r.DecidedAt = state, grantID, res, &t
		out = *r
		return nil
	})
	return out, err
}

var errNoChange = errs.New(errs.E_INTERNAL, "broker: no change")
