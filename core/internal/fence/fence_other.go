//go:build !linux && !windows

// Unsupported-OS stub for package fence (Linux uses nftables; Windows uses WFP).
package fence

import "trellis.dev/core/internal/errs"

func applyOS(_ []UserRange, _ int) error {
	return errs.New(errs.E_UNAVAILABLE, "fence: network fence is only available on Linux and Windows")
}

func checkOS(_ []UserRange, _ int, _ bool) (Status, error) {
	err := errs.New(errs.E_UNAVAILABLE, "fence: network fence is only available on Linux and Windows")
	return Status{TablePresent: false, Reason: err.Error()}, err
}

func removeOS() error {
	return errs.New(errs.E_UNAVAILABLE, "fence: network fence is only available on Linux and Windows")
}

func lookupUserSIDOS(_ string) (string, error) {
	return "", errs.New(errs.E_UNAVAILABLE, "fence: Windows SID lookup is only available on Windows")
}
