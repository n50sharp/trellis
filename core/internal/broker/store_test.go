package broker

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func parked(id string, now time.Time, ttl time.Duration) Request {
	return Request{ID: id, Op: OpPkgInstall, Args: json.RawMessage(`{"name":"jq"}`), Digest: "sha256:aa",
		Risk: "high", Justification: "need jq", Principal: "agent:coder", Agent: "coder", Session: "s1",
		Created: now, Expires: now.Add(ttl)}
}

func TestStoreParkReloadDecide(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	path := filepath.Join(t.TempDir(), "requests.json")
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Park(parked("r1", now, DefaultTTL)); err != nil {
		t.Fatal(err)
	}
	if err := s.Park(parked("r2", now.Add(time.Second), time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := s.Park(parked("r1", now, DefaultTTL)); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("duplicate park: %v", err)
	}

	// Restart: reopen and find both still pending, in order.
	s2, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	pend := s2.List(StatePending)
	if len(pend) != 2 || pend[0].ID != "r1" || pend[1].ID != "r2" || pend[0].Justification != "need jq" {
		t.Fatalf("after reopen: %+v", pend)
	}

	r, err := s2.Decide("r1", true, "admin", "ok", now.Add(time.Minute))
	if err != nil || r.State != StateApproved || r.Approver != "admin" {
		t.Fatalf("approve: %+v %v", r, err)
	}
	if _, err := s2.Decide("r1", false, "admin", "no", now.Add(time.Minute)); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("second decision: %v", err)
	}
	if _, err := s2.Decide("nope", true, "admin", "", now); codeOf(err) != errs.E_NOT_FOUND {
		t.Fatalf("unknown: %v", err)
	}
	// r2 has a one-minute TTL: deciding after it is refused and marks it expired.
	if r, err := s2.Decide("r2", true, "admin", "", now.Add(2*time.Minute)); codeOf(err) != errs.E_EXPIRED || r.State != StateExpired {
		t.Fatalf("late decision: %+v %v", r, err)
	}
	if got, _ := s2.Get("r2"); got.State != StateExpired {
		t.Fatalf("r2 state %s", got.State)
	}
	if _, err := s2.Finish("r1", StateDone, "g1", &Result{ExitCode: 0}, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	s3, _ := OpenStore(path)
	if got, _ := s3.Get("r1"); got.State != StateDone || got.GrantID != "g1" || got.Result == nil {
		t.Fatalf("finish not durable: %+v", got)
	}
}

func TestStoreExpire(t *testing.T) {
	now := time.Now().UTC()
	s, _ := OpenStore(filepath.Join(t.TempDir(), "requests.json"))
	_ = s.Park(parked("a", now, time.Minute))
	_ = s.Park(parked("b", now, time.Hour))
	if ex, err := s.Expire(now.Add(30 * time.Second)); err != nil || len(ex) != 0 {
		t.Fatalf("early expire: %v %v", ex, err)
	}
	ex, err := s.Expire(now.Add(time.Minute))
	if err != nil || len(ex) != 1 || ex[0].ID != "a" || ex[0].State != StateExpired {
		t.Fatalf("expire: %+v %v", ex, err)
	}
	if ex, _ := s.Expire(now.Add(time.Minute)); len(ex) != 0 {
		t.Fatal("expired twice")
	}
	if _, err := s.Decide("a", true, "admin", "", now); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("decide expired: %v", err)
	}
}

func TestTTLBounds(t *testing.T) {
	if d, _ := TTL(0); d != DefaultTTL {
		t.Fatal(d)
	}
	if d, _ := TTL(86400); d != MaxTTL {
		t.Fatal(d)
	}
	for _, v := range []int{-1, 86401} {
		if _, err := TTL(v); codeOf(err) != errs.E_BAD_REQUEST {
			t.Fatalf("ttl %d: %v", v, err)
		}
	}
}
