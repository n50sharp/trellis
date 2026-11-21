// `trellisd helper`: the privileged helper child of the core (T043; specs/005-m1-agent-works-unattended/plan.md
// design decision 4; architecture K5). It reads one broker.HelperRequest as JSON on stdin, re-verifies the
// grant and runs the typed op with broker.ExecRunner, and writes one broker.HelperResponse on stdout. The core
// starts it from its own executable (broker.HelperRunner) with a clean environment and a timeout.
package main

import (
	"context"
	"fmt"
	"io"
	"os"

	"trellis.dev/core/internal/broker"
)

var helperStdin io.Reader = os.Stdin

func runHelper(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) != 0 {
		fmt.Fprintln(stderr, "usage: trellisd helper (one JSON request on stdin)")
		return 2
	}
	return broker.ServeHelper(ctx, helperStdin, stdout)
}
