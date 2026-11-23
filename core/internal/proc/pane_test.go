package proc

import (
	"context"
	"strings"
	"testing"

	"trellis.dev/core/internal/errs"
)

// Spec 008 O8e: kind pane reaches the pane stubs, which refuse clearly until T086.
func TestPaneKindNotImplementedYet(t *testing.T) {
	s := &Service{}
	_, e := s.Launch(context.Background(), LaunchParams{Kind: KindPane, OwnerAgent: "coder",
		AppOrigin: "https://shop.example", Viewport: &Viewport{W: 1280, H: 800}})
	if e == nil || e.Code != errs.E_UNAVAILABLE || !strings.Contains(e.Message, "not implemented") {
		t.Fatalf("Launch kind pane = %v, want E_UNAVAILABLE not implemented", e)
	}
	if _, e := s.launchPane(nil); e == nil {
		t.Fatal("launchPane stub must refuse")
	}
	_, e = s.Launch(context.Background(), LaunchParams{Kind: "browser", OwnerAgent: "coder"})
	if e == nil || e.Code != errs.E_BAD_REQUEST {
		t.Fatalf("other kinds keep the M1 refusal, got %v", e)
	}
}
