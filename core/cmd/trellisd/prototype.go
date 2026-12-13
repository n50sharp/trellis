// Prototype open mode config: core.toml `[prototype] open = true` and
// `[egress] upstream_proxy = "http://host:port"`. Open mode is for demo fleets only; default false.
package main

import (
	"fmt"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/egress"
)

func loadPrototype(path string) (egress.Prototype, error) {
	data, err := budget.ReadCore(path)
	if err != nil {
		return egress.Prototype{}, err
	}
	return parsePrototype(data)
}

func parsePrototype(data []byte) (egress.Prototype, error) {
	return prototypeTables(budget.ParseCore(data))
}

// prototypeTables reads [prototype] and [egress] from an already parsed core config.
func prototypeTables(doc budget.CoreDoc) (egress.Prototype, error) {
	var p egress.Prototype
	err := doc.Each("prototype", "[prototype] ", func(e budget.CoreEntry) (err error) {
		if e.Key != "open" {
			return fmt.Errorf("unknown key %q", e.Key)
		}
		p.Open, err = e.Bool()
		return err
	})
	if err != nil {
		return egress.Prototype{}, err
	}
	err = doc.Each("egress", "[egress] ", func(e budget.CoreEntry) error {
		if e.Key != "upstream_proxy" {
			return fmt.Errorf("unknown key %q", e.Key)
		}
		s, err := e.Str()
		if err == nil {
			p.UpstreamProxy, err = egress.ParseUpstreamProxy(s)
		}
		return err
	})
	if err != nil {
		return egress.Prototype{}, err
	}
	return p, nil
}
