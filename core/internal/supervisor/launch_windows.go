//go:build windows

package supervisor

import (
	"context"

	"trellis.dev/core/internal/errs"
)

const defaultCgroupRoot = ""

type platformHandle struct{}

func platformLaunch(_ context.Context, _ Spec, _ string) (*platformHandle, int, AppliedCaps, error) {
	return nil, 0, AppliedCaps{}, errs.New(errs.E_UNAVAILABLE, "supervisor: windows process launch not implemented (T013)")
}

func platformVerifyIdentity(_ *platformHandle) bool {
	return false
}

func platformSignal(_ *platformHandle, _ Signal) error {
	return errs.New(errs.E_UNAVAILABLE, "supervisor: windows process signal not implemented (T013)")
}

func platformWait(_ *platformHandle) (int, string, error) {
	return -1, "", errs.New(errs.E_UNAVAILABLE, "supervisor: windows process wait not implemented (T013)")
}

func platformClose(_ *platformHandle) {}
