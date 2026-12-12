//go:build e2e && privileged && linux

// The Linux temp root of e2e005 is the shared harness one (the Windows one keeps its protected SDDL).
package e2e005_test

import "trellis.dev/core/e2e/e2ekit"

var makeTempRoot = e2ekit.MakeTempRoot
