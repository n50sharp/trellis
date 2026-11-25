// Spec 013: doctor check for neighbour services (coexist.json next to core.toml).
package main

// checkCoexist reports the neighbour services; shown=false keeps the check out of the JSON.
// STUB(T177): skipped (not shown) until the check exists.
func checkCoexist(coreConfig string) (c doctorCheck, shown bool) {
	return doctorCheck{Name: "coexist", OK: true, Detail: "skipped"}, false
}
