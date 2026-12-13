package gate

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

func newSvc(t *testing.T) (*Service, *ledger.Writer) {
	t.Helper()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test01")
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(filepath.Join(t.TempDir(), "gate"), w)
	if err != nil {
		t.Fatal(err)
	}
	return s, w
}

func TestRunReturnsFilesAndReseeds(t *testing.T) {
	s, _ := newSvc(t)
	r, err := s.Run(context.Background(), "t1", "ref")
	if err != nil || r.RunID == "" || len(r.Files) != 3 {
		t.Fatalf("run: %v %+v", err, r)
	}
	for _, f := range r.Files {
		if len(f.SHA256) != 64 || f.Content == "" {
			t.Fatalf("file %+v", f)
		}
	}
	os.Remove(filepath.Join(s.Dir, "lint.json"))
	r, err = s.Run(context.Background(), "t1", "ref")
	if err != nil || !strings.Contains(r.Files[0].Content, "name_re") {
		t.Fatalf("reseed: %v", err)
	}
}

func TestReportOnceAndUnknown(t *testing.T) {
	s, w := newSvc(t)
	ctx := context.Background()
	rep := api.GateReport{RunID: "nope", Result: "pass", CandidateHash: strings.Repeat("a", 64)}
	if err := s.Report(ctx, rep); code(err) != errs.E_NOT_FOUND {
		t.Fatalf("unknown: %v", err)
	}
	r, _ := s.Run(ctx, "t1", "")
	rep.RunID = r.RunID
	rep.Checks = []api.GateCheck{{Name: "lint", OK: true}}
	if err := s.Report(ctx, rep); err != nil {
		t.Fatal(err)
	}
	if err := s.Report(ctx, rep); code(err) != errs.E_CONFLICT {
		t.Fatalf("second: %v", err)
	}
	q, err := w.Query(ctx, ledger.QueryFilter{Types: []string{events.KindGateReport}})
	if err != nil || len(q.Events) != 1 {
		t.Fatalf("events: %v %d", err, len(q.Events))
	}
	if _, err := os.Stat(filepath.Join(s.Dir, "reports", r.RunID+".json")); err != nil {
		t.Fatal(err)
	}
}

func code(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}
