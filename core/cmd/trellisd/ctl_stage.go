// Spec 013: trellisd ctl stage.
package main

import (
	"context"
	"fmt"
	"io"
)

// runCtlStage is the `trellisd ctl stage` entry. STUB(T178)
func runCtlStage(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fmt.Fprintln(stderr, "trellisd ctl stage: not implemented yet")
	return 1
}
