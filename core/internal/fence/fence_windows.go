//go:build windows

// Windows WFP implementation for package fence (docs/spec/01-prd.md E05-S10,
// docs/spec/03-architecture.md section 3.4, docs/spikes/W1-windows-fence.md).
package fence

import (
	"fmt"
	"strings"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
)

func applyOS(users []UserRange, base int) error {
	wanted, err := BuildWantedFilters(users, base)
	if err != nil {
		return err
	}
	return applyWFP(wanted)
}

func checkOS(expectedUsers []UserRange, base int, checkUsers bool) (Status, error) {
	if checkUsers {
		if _, err := BuildWantedFilters(expectedUsers, base); err != nil {
			return Status{}, err
		}
	}
	obs, err := readObservedWFPState()
	if err != nil {
		return Status{TablePresent: false, Reason: err.Error()}, err
	}
	return EvaluateWFPState(obs, expectedUsers, base, checkUsers)
}

func removeOS() error {
	return removeWFP()
}

func lookupUserSIDOS(osUser string) (string, error) {
	if strings.TrimSpace(osUser) == "" {
		return "", errs.New(errs.E_BAD_REQUEST, "fence: empty Windows account name")
	}
	sid, _, _, err := windows.LookupSID("", osUser)
	if err != nil {
		return "", fmt.Errorf("fence: LookupSID(%q): %w", osUser, err)
	}
	return sid.String(), nil
}
