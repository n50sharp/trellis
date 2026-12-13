// Package sets provides dependency-free set-comparison helpers for internal tests.
// It is imported by testkit and by low-level packages (such as errs) that cannot
// import testkit directly without creating a package cycle.
package sets

// DiffSets returns items present in jsonItems but missing from goItems, and items in goItems but not jsonItems.
func DiffSets(goItems, jsonItems []string) (missingInGo, extraInGo []string) {
	goMap := make(map[string]struct{}, len(goItems))
	for _, item := range goItems {
		goMap[item] = struct{}{}
	}
	jsonMap := make(map[string]struct{}, len(jsonItems))
	for _, item := range jsonItems {
		jsonMap[item] = struct{}{}
		if _, ok := goMap[item]; !ok {
			missingInGo = append(missingInGo, item)
		}
	}
	for _, item := range goItems {
		if _, ok := jsonMap[item]; !ok {
			extraInGo = append(extraInGo, item)
		}
	}
	return missingInGo, extraInGo
}
