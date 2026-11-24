// Package gate is the core-owned gate service (spec 011 design decision 3, docs/spec/03-architecture.md K11/6.4):
// it serves the gate files for gate.run and records gate.report as a gate_report ledger event.
package gate

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/gowebpki/jcs"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

//go:embed defaults/*.json
var defaults embed.FS

var names = []string{"lint.json", "prompt_snapshots.json", "cases.json"}

// Service implements api.GateService.
type Service struct {
	Dir    string // <state>/gate
	Ledger *ledger.Writer
	mu     sync.Mutex
	runs   map[string]run
}

type run struct {
	kind string
	at   time.Time
	done bool
}

// New seeds missing gate files under dir and returns the service.
func New(dir string, w *ledger.Writer) (*Service, error) {
	s := &Service{Dir: dir, Ledger: w, runs: map[string]run{}}
	return s, s.seed()
}

func (s *Service) seed() error {
	if err := os.MkdirAll(filepath.Join(s.Dir, "reports"), 0o755); err != nil {
		return err
	}
	for _, n := range names {
		p := filepath.Join(s.Dir, n)
		if _, err := os.Stat(p); err == nil {
			continue
		}
		b, _ := defaults.ReadFile("defaults/" + n)
		if err := os.WriteFile(p, b, 0o644); err != nil {
			return err
		}
	}
	return nil
}

// Run returns the gate files and remembers the run for one hour.
func (s *Service) Run(_ context.Context, kind, _ string) (api.GateRunResult, error) {
	if err := s.seed(); err != nil {
		return api.GateRunResult{}, errs.New(errs.EInternal, "gate: "+err.Error())
	}
	res := api.GateRunResult{RunID: envelope.NewULID(), Kind: kind}
	for _, n := range names {
		b, err := os.ReadFile(filepath.Join(s.Dir, n))
		if err != nil {
			return res, errs.New(errs.EInternal, "gate: "+err.Error())
		}
		h := sha256.Sum256(b)
		res.Files = append(res.Files, api.GateFile{Name: n, Content: string(b), SHA256: hex.EncodeToString(h[:])})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, r := range s.runs {
		if time.Since(r.at) > time.Hour {
			delete(s.runs, id)
		}
	}
	s.runs[res.RunID] = run{kind: kind, at: time.Now()}
	return res, nil
}

// Report records the verdict of a known run once.
func (s *Service) Report(ctx context.Context, r api.GateReport) error {
	if r.Result != "pass" && r.Result != "fail" {
		return errs.New(errs.EBadRequest, "gate: result must be pass or fail")
	}
	if len(r.CandidateHash) != 64 {
		return errs.New(errs.EBadRequest, "gate: candidate_hash must be sha256 hex")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	run, ok := s.runs[r.RunID]
	if !ok || time.Since(run.at) > time.Hour {
		return errs.New(errs.ENotFound, "gate: unknown run")
	}
	if run.done {
		return errs.New(errs.EConflict, "gate: run already reported")
	}
	raw, err := json.Marshal(map[string]any{"run_id": r.RunID, "kind": run.kind, "candidate_hash": r.CandidateHash, "result": r.Result, "checks": r.Checks})
	if err == nil {
		raw, err = jcs.Transform(raw)
	}
	if err != nil {
		return errs.New(errs.EInternal, "gate: encode report")
	}
	if s.Ledger == nil {
		return errs.New(errs.EUnavailable, "gate: no ledger")
	}
	if _, err := s.Ledger.Append(ctx, []ledger.Event{{Kind: events.KindGateReport, Principal: "core", Sensitivity: ledger.SensitivityInternal, Payload: raw}}); err != nil {
		return err
	}
	run.done = true
	s.runs[r.RunID] = run
	_ = os.WriteFile(filepath.Join(s.Dir, "reports", r.RunID+".json"), raw, 0o644)
	return nil
}
