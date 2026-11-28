package main

import (
	"testing"

	"trellis.dev/core/internal/accounts"
)

func TestResolveAgentMode(t *testing.T) {
	cases := []struct {
		iso          string
		helper, priv bool
		want         accounts.Mode
		wantErr      bool
	}{
		{"", false, false, accounts.ModeSameUser, false},
		{"auto", false, true, accounts.ModeIsolated, false},
		{"auto", true, false, accounts.ModeIsolated, false},
		{"off", false, true, accounts.ModeSameUser, false},
		{"on", false, false, "", true},
		{"on", true, false, accounts.ModeIsolated, false},
		{"bogus", false, false, "", true},
	}
	for _, c := range cases {
		got, why, err := resolveAgentModeWith(c.iso, c.helper, c.priv)
		if (err != nil) != c.wantErr || got != c.want || (err == nil && why == "") {
			t.Errorf("%+v: got %q %q %v", c, got, why, err)
		}
	}
}
