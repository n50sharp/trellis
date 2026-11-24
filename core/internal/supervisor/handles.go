// Package supervisor pure-Go handle-placeholder helpers for Windows ExtraFiles
// inheritance (specs/010-ops-setup/spec.md design decision 5, scenario 6).
package supervisor

import (
	"strconv"
	"strings"

	"trellis.dev/core/internal/errs"
)

// ExtraHandlesPlaceholder is emitted by pane.BuildArgv on Windows and replaced by
// the Windows launcher with the comma-separated decimal OS handle values of
// Spec.ExtraFiles once those handles are marked inheritable.
const ExtraHandlesPlaceholder = "__TRELLIS_EXTRA_HANDLES__"

// ResolveExtraHandleArgs returns a copy of args with ExtraHandlesPlaceholder
// replaced by the comma-separated decimal handle values in handles.
// It returns E_BAD_REQUEST if args contains the placeholder when handles is empty.
func ResolveExtraHandleArgs(args []string, handles []uintptr) ([]string, error) {
	joined := formatExtraHandles(handles)
	out := make([]string, len(args))
	for i, a := range args {
		if strings.Contains(a, ExtraHandlesPlaceholder) {
			if len(handles) == 0 {
				return nil, errs.New(errs.E_BAD_REQUEST, "supervisor: extra handle placeholder set without ExtraFiles")
			}
			out[i] = strings.ReplaceAll(a, ExtraHandlesPlaceholder, joined)
			continue
		}
		out[i] = a
	}
	return out, nil
}

func formatExtraHandles(handles []uintptr) string {
	if len(handles) == 0 {
		return ""
	}
	parts := make([]string, len(handles))
	for i, h := range handles {
		parts[i] = strconv.FormatUint(uint64(h), 10)
	}
	return strings.Join(parts, ",")
}
