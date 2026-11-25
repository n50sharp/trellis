package main

import (
	"errors"
	"strings"
	"testing"
)

func TestCheckSignature(t *testing.T) {
	signed := checkSignature("x.exe", func(string) (string, error) { return "Example Test Ltd", nil })
	if !signed.OK || !strings.Contains(signed.Detail, "Example Test Ltd") || signed.Fix != "" {
		t.Fatalf("signed: %+v", signed)
	}
	for name, e := range map[string]error{"unsigned": errors.New("no signature"), "untrusted": errors.New("untrusted chain")} {
		c := checkSignature("x.exe", func(string) (string, error) { return "", e })
		if c.OK || c.Fix != signFix || !strings.Contains(c.Detail, e.Error()) {
			t.Fatalf("%s: %+v", name, c)
		}
	}
	na := checkSignature("x", func(string) (string, error) { return "", errSignNA })
	if !na.OK || na.Detail != "not applicable on this OS" {
		t.Fatalf("na: %+v", na)
	}
}
