// Sprint-8 core.toml fields, struct only (spec 008 O8e, decision A); card T096 parses and wires them.
package main

type paneConfig struct {
	Enabled                                         bool   // [pane] enabled (default false)
	OwnerLogin                                      string // [fleet] owner_login: the one login /canvas/ serves
	Browser, BrowserSHA256                          string // [pane] pinned chrome-headless-shell, checked at launch
	ReplayDays, ReplayIrreversibleDays, ReplayMaxGB int    // [pane] retention (design 10.8)
}
