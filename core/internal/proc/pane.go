// Kind pane of proc.launch: stubs for card T086 (spec 008 O8e; design 2.2 row proc.launch).
package proc

import "trellis.dev/core/internal/errs"

// KindPane is the proc.launch kind of an App Canvas pane; Viewport is its size in CSS px.
const KindPane = "pane"

type Viewport struct {
	W int `json:"w"`
	H int `json:"h"`
}

var errPaneTODO = errs.New(errs.E_UNAVAILABLE, "proc: kind pane is not implemented yet (spec 008 T086)")

func (s *Service) validatePane(LaunchParams) (*launchPlan, *errs.Error) { return nil, errPaneTODO }
func (s *Service) launchPane(*launchPlan) (*LaunchResult, *errs.Error)  { return nil, errPaneTODO }
