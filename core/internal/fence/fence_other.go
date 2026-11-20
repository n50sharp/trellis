//go:build !linux

// Non-Linux stub for package fence; Windows WFP fencing is implemented in T015
// (docs/spec/03-architecture.md section 3.4).
package fence

import "trellis.dev/core/internal/errs"

func applyOS(_ []UserRange, _ int) error {
	return errs.New(errs.EUnavailable, "fence: nftables fence is only available on Linux")
}

func checkOS(_ []UserRange, _ int, _ bool) (Status, error) {
	err := errs.New(errs.EUnavailable, "fence: nftables fence is only available on Linux")
	return Status{TablePresent: false, Reason: err.Error()}, err
}

func removeOS() error {
	return errs.New(errs.EUnavailable, "fence: nftables fence is only available on Linux")
}
