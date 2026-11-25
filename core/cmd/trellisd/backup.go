// Spec 013: trellisd backup.
package main

import (
	"context"
	"fmt"
	"io"
)

// runBackup is the `trellisd backup` entry. STUB(T174)
func runBackup(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fmt.Fprintln(stderr, "trellisd backup: not implemented yet")
	return 1
}
