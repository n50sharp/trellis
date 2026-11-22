// Package netpolicy provides the shipped tailnet policy template, policy checker,
// and live reachability probe for `trellisd doctor` (specs/006-m2-the-fleet/spec.md
// scenario 11, docs/spec/03-architecture.md section 3.2 "Tailnet grants",
// docs/spec/01-prd.md E09-S03).
package netpolicy

import (
	"bytes"
	_ "embed"
	"errors"
)

//go:embed policy-template.hujson
var policyTemplate string

// RequiredTags are the tailnet ACL tags required by Trellis fleet nodes.
var RequiredTags = []string{
	"tag:trellis-overlord",
	"tag:trellis-minion",
	"tag:trellis-pending",
}

// RequiredPorts are the TCP ports a minion or pending node may dial on the overlord.
var RequiredPorts = []int{443, 4443, 4222}

// Template returns the shipped HuJSON tailnet policy template.
func Template() string {
	return policyTemplate
}

// StripHuJSON strips // line comments, /* */ block comments, and trailing commas
// from HuJSON input, returning standard JSON bytes.
func StripHuJSON(src []byte) ([]byte, error) {
	out := make([]byte, 0, len(src))
	i := 0
	for i < len(src) {
		c := src[i]
		switch {
		case c == '"':
			end, err := scanStringEnd(src, i)
			if err != nil {
				return nil, err
			}
			out = append(out, src[i:end]...)
			i = end
		case c == '/' && i+1 < len(src) && src[i+1] == '/':
			i = skipLineComment(src, i)
		case c == '/' && i+1 < len(src) && src[i+1] == '*':
			next, nl, err := skipBlockComment(src, i)
			if err != nil {
				return nil, err
			}
			out = append(out, bytes.Repeat([]byte{'\n'}, nl)...)
			i = next
		case c == ',':
			next, err := skipWSAndComments(src, i+1)
			if err != nil {
				return nil, err
			}
			if next < len(src) && (src[next] == '}' || src[next] == ']') {
				i++
				continue
			}
			out = append(out, c)
			i++
		default:
			out = append(out, c)
			i++
		}
	}
	return out, nil
}

func scanStringEnd(src []byte, start int) (int, error) {
	i := start + 1
	for i < len(src) {
		if src[i] == '\\' {
			if i+1 >= len(src) {
				return 0, errors.New("netpolicy: unterminated string escape in HuJSON")
			}
			i += 2
			continue
		}
		if src[i] == '"' {
			return i + 1, nil
		}
		i++
	}
	return 0, errors.New("netpolicy: unterminated string in HuJSON")
}

func skipLineComment(src []byte, i int) int {
	i += 2
	for i < len(src) && src[i] != '\n' {
		i++
	}
	return i
}

func skipBlockComment(src []byte, i int) (next int, newlines int, err error) {
	i += 2
	for i+1 < len(src) {
		if src[i] == '\n' {
			newlines++
		}
		if src[i] == '*' && src[i+1] == '/' {
			return i + 2, newlines, nil
		}
		i++
	}
	return 0, 0, errors.New("netpolicy: unterminated block comment in HuJSON")
}

func skipWSAndComments(src []byte, i int) (int, error) {
	for i < len(src) {
		switch {
		case src[i] == ' ' || src[i] == '\t' || src[i] == '\r' || src[i] == '\n':
			i++
		case src[i] == '/' && i+1 < len(src) && src[i+1] == '/':
			i = skipLineComment(src, i)
		case src[i] == '/' && i+1 < len(src) && src[i+1] == '*':
			next, _, err := skipBlockComment(src, i)
			if err != nil {
				return 0, err
			}
			i = next
		default:
			return i, nil
		}
	}
	return i, nil
}
