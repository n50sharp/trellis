// Command trellis-boot is the Trellis core boot shim (K0) as specified in
// docs/spec/03-architecture.md section 5.1 (K0) and docs/spec/05-design.md section 6.3, 9.
package main

import (
	"fmt"
	"io"
	"os"
	"runtime"

	"trellis.dev/core/internal/version"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 1 && args[0] == "version" {
		fmt.Fprintf(stdout, "trellis-boot %s (%s) %s/%s\n", version.Version, version.Commit, runtime.GOOS, runtime.GOARCH)
		return 0
	}
	fmt.Fprintln(stderr, "usage: trellis-boot <command>\n\nCommands:\n  version    print version and exit")
	return 2
}
