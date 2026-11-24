// Change guard (spec 011 T135 stub): T136 refuses T2/T3, missing or unknown tiers here.
package fleetd

// CheckChange vets a change_proposed / change_decided / change.propose payload; nil allows it.
func CheckChange(kind string, payload []byte) error { return nil }
