//go:build !windows

package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "w1-winfence: Windows-only spike (build with GOOS=windows)")
	os.Exit(1)
}
