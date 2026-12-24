//go:build !windows

package claudebridge

// System is the bridge of this install: the claude on PATH.
func System(workDir string) *Bridge { return New("claude", workDir) }
