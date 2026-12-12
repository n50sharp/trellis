//go:build e2e && privileged

// Scripted fake Anthropic SSE model upstream for e2e008, running on the host's LXD bridge IP so
// LXD minion containers reach it through core egress + Cedar policy without external network access.
package e2e008_test

import (
	"regexp"
	"strings"
)

var e8MarkerRE = regexp.MustCompile(`E8\[([a-z0-9_-]+)\]`)

// extractLastSnapshotRef is extractSnapshotRef but returns the LAST matching ref (the freshest snapshot in the
// conversation text).
func extractLastSnapshotRef(text string, mustContain ...string) string {
	lines := strings.Split(text, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if r := extractSnapshotRef(lines[i], mustContain...); r != "" {
			return r
		}
	}
	return ""
}
