// Prototype open mode config (card t_281b2e99): core.toml `[prototype] open = true` and
// `[egress] upstream_proxy = "http://host:port"`. Open mode is for demo fleets only; default false.
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/errs"
)

func loadPrototype(path string) (egress.Prototype, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return egress.Prototype{}, nil
	}
	if err != nil {
		return egress.Prototype{}, fmt.Errorf("read core config %q: %w", path, err)
	}
	return parsePrototype(data)
}

func parsePrototype(data []byte) (egress.Prototype, error) {
	var p egress.Prototype
	sec := ""
	for i, raw := range strings.Split(string(data), "\n") {
		if idx := strings.IndexByte(raw, '#'); idx >= 0 && !strings.Contains(raw[:idx], `"`) {
			raw = raw[:idx]
		}
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			sec = strings.TrimSpace(line[1 : len(line)-1])
			continue
		}
		if sec != "prototype" && sec != "egress" {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		var err error
		switch {
		case !ok:
			err = fmt.Errorf("expected key = value")
		case sec == "prototype" && k == "open":
			p.Open, err = strconv.ParseBool(v)
		case sec == "egress" && k == "upstream_proxy":
			var s string
			if s, err = strconv.Unquote(v); err == nil {
				p.UpstreamProxy, err = egress.ParseUpstreamProxy(s)
			}
		default:
			err = fmt.Errorf("unknown key %q", k)
		}
		if err != nil {
			return egress.Prototype{}, errs.New(errs.EBadRequest, fmt.Sprintf("core config line %d: [%s] %v", i+1, sec, err))
		}
	}
	return p, nil
}
