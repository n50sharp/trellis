// core.toml read once for runServe (v1.2.0 N2b; docs/spec/05-design.md section 2.3). [nous] is not here:
// nousauth reads it at every use, so that edits apply without a restart.
package main

import (
	"fmt"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/egress"
)

// coreConfig holds the typed tables runServe passes on.
type coreConfig struct {
	MemoryMB  int
	Prototype egress.Prototype // [prototype] open and [egress] upstream_proxy
	Budget    budget.Config
	Fleet     budget.FleetConfig
	Pane      paneConfig
	PaneErr   error // a bad [pane] table is reported by servePane and does not stop the core
}

// loadCoreConfig reads and parses path once. A missing file gives the defaults. A bad [core] value is only
// logged (a typo in an optional tuning key must not stop the core), as is every line that is not valid TOML.
func loadCoreConfig(path string, logf func(format string, a ...any)) (coreConfig, error) {
	var c coreConfig
	data, err := budget.ReadCore(path)
	if err != nil {
		return c, err
	}
	doc := budget.ParseCore(data)
	for _, msg := range doc.Bad {
		logf("%s", msg)
	}
	if c.MemoryMB, err = memoryLimitMB(doc); err != nil {
		logf("memory limit: %v; using the default", err)
	}
	if c.Prototype, err = prototypeTables(doc); err != nil {
		return c, err
	}
	if c.Budget, err = budget.ConfigTable(doc); err != nil {
		return c, fmt.Errorf("budget: %w", err)
	}
	if c.Fleet, err = budget.FleetTable(doc); err != nil {
		return c, fmt.Errorf("fleet: %w", err)
	}
	c.Pane, c.PaneErr = paneTable(doc)
	return c, nil
}
