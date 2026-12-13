// Pane core.toml fields, struct only; pane.go parses and wires them.
package main

type paneConfig struct {
	Enabled                                         bool   // [pane] enabled (default false)
	OwnerLogin                                      string // [fleet] owner_login: the one login /canvas/ serves
	Browser, BrowserSHA256                          string // [pane] pinned chrome-headless-shell, checked at launch
	ReplayDays, ReplayIrreversibleDays, ReplayMaxGB int    // [pane] retention (design 10.8)
}
