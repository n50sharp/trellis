// trellisd setup: first-run setup on the overlord (specs/010-ops-setup/spec.md design decision 2).
// T121 stub; T123 mints the one-time claim token and prints the /setup/claim link.
package main

import (
	"context"
	"fmt"
	"io"
)

func runSetup(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fmt.Fprintln(stderr, "trellisd setup: T123")
	return 2
}
