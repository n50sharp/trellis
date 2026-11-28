//go:build !linux && !windows

package main

import (
	"context"
	"fmt"
	"io"
)

func runServe(_ context.Context, _ common, stderr io.Writer) int {
	fmt.Fprintln(stderr, "trellis-priv serve: only Linux and Windows are supported")
	return 1
}
