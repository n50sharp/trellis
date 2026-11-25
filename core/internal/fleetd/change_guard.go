// Change guard (spec 011 T136, E14-S01, architecture 6.4): the core refuses T3 (and, this release, T2) changes.
package fleetd

import (
	"encoding/json"

	"trellis.dev/core/internal/errs"
)

// CheckChange vets a change_proposed / change_decided / change.propose payload; nil allows it.
// Only T0 and T1 pass; approval fields in the payload never matter. Other kinds pass untouched.
func CheckChange(kind string, payload []byte) error {
	switch kind {
	case "change.propose", "change_proposed", "change_decided":
	default:
		return nil
	}
	var p struct {
		Tier string `json:"tier"`
	}
	_ = json.Unmarshal(payload, &p)
	switch p.Tier {
	case "T0", "T1":
		return nil
	case "T3":
		return errs.New(errs.E_FORBIDDEN, "T3 (core) changes are never accepted from an agent")
	case "T2":
		return errs.New(errs.E_FORBIDDEN, "T2 changes arrive with release 2")
	}
	return errs.New(errs.E_BAD_REQUEST, "change tier missing or unclassified (want T0, T1, T2 or T3)")
}
