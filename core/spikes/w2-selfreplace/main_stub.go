//go:build !windows

// Stub main for non-Windows platforms; spike W2 exercises Windows executable locking and Defender behavior.
package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "w2-selfreplace: Windows only")
	os.Exit(1)
}
