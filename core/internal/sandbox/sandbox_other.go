//go:build !linux

// Non-Linux stub for package sandbox (docs/spec/03-architecture.md section 3.4).
package sandbox

import (
	"io"
	"os"
	"os/exec"

	"trellis.dev/core/internal/errs"
)

func probeOS(_ Mode) Mechanism {
	return Mechanism{
		Name:   ModeNone,
		Reason: "E_UNAVAILABLE: linux sandbox (bwrap/landlock) is unavailable on this OS",
	}
}

func wrapOS(_ Mechanism, _ View, _ string, _ []string) (string, []string, error) {
	return "", nil, errs.New(errs.E_UNAVAILABLE, "sandbox: linux sandbox is unavailable on this OS")
}

func wrapCommandOS(_ Mechanism, _ View, _ string, _ []string) (*exec.Cmd, io.Closer, error) {
	return nil, nil, errs.New(errs.E_UNAVAILABLE, "sandbox: linux sandbox is unavailable on this OS")
}

// SeccompBPF returns E_UNAVAILABLE on non-Linux hosts.
func SeccompBPF() ([]byte, error) {
	return nil, errs.New(errs.E_UNAVAILABLE, "sandbox: seccomp is only available on Linux")
}

// SeccompFilterPipe returns E_UNAVAILABLE on non-Linux hosts.
func SeccompFilterPipe() (*os.File, error) {
	return nil, errs.New(errs.E_UNAVAILABLE, "sandbox: seccomp is only available on Linux")
}

// ApplySeccomp returns E_UNAVAILABLE on non-Linux hosts.
func ApplySeccomp() error {
	return errs.New(errs.E_UNAVAILABLE, "sandbox: seccomp is only available on Linux")
}

// LandlockABI returns E_UNAVAILABLE on non-Linux hosts.
func LandlockABI() (int, error) {
	return 0, errs.New(errs.E_UNAVAILABLE, "sandbox: landlock is only available on Linux")
}

// ApplyLandlock returns E_UNAVAILABLE on non-Linux hosts.
func ApplyLandlock(_ View) error {
	return errs.New(errs.E_UNAVAILABLE, "sandbox: landlock is only available on Linux")
}

// ExecLandlock returns E_UNAVAILABLE on non-Linux hosts.
func ExecLandlock(_ []string) error {
	return errs.New(errs.E_UNAVAILABLE, "sandbox: landlock is only available on Linux")
}
