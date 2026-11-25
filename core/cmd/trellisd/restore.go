// Spec 013: trellisd restore.
package main

import (
	"context"
	"fmt"
	"io"
)

// runRestore is the `trellisd restore` entry. STUB(T180)
func runRestore(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fmt.Fprintln(stderr, "trellisd restore: not implemented yet")
	return 1
}
