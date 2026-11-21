package egress

// Redaction filter (E19-S04, design 2.3): every known secret value, and its base64 and URL-encoded
// forms, is replaced by "[redacted:<name>]" in proxied response bodies, upstream error text, core log
// lines and flight recorder snapshots.

import (
	"bytes"
	"encoding/base64"
	"net/url"
	"slices"
	"sort"
	"sync"
)

// MinRedactLen is the shortest secret value that is redacted; shorter values would mangle normal text.
const MinRedactLen = 6

type rule struct{ pat, repl []byte }

// Redactor replaces secret values in byte streams. The zero value redacts nothing; Set loads values.
type Redactor struct {
	mu    sync.RWMutex
	rules []rule // longest pattern first
}

// Set replaces the known secrets (name -> value).
func (r *Redactor) Set(named map[string][]byte) {
	seen := map[string]bool{}
	var rules []rule
	for name, v := range named {
		if len(v) < MinRedactLen {
			continue
		}
		repl := []byte("[redacted:" + name + "]")
		s := string(v)
		for _, form := range []string{s, base64.RawStdEncoding.EncodeToString(v), base64.RawURLEncoding.EncodeToString(v),
			url.QueryEscape(s), url.PathEscape(s)} {
			if !seen[form] {
				seen[form] = true
				rules = append(rules, rule{[]byte(form), repl})
			}
		}
	}
	sort.SliceStable(rules, func(i, j int) bool { return len(rules[i].pat) > len(rules[j].pat) })
	r.mu.Lock()
	r.rules = rules
	r.mu.Unlock()
}

func (r *Redactor) snapshot() []rule {
	if r == nil {
		return nil
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.rules
}

func (r *Redactor) knows(v string) bool {
	return len(v) < MinRedactLen || slices.ContainsFunc(r.snapshot(), func(ru rule) bool { return string(ru.pat) == v })
}

// Redact returns b with every secret occurrence replaced. b is returned unchanged if nothing matches.
func (r *Redactor) Redact(b []byte) []byte {
	rules := r.snapshot()
	if len(rules) == 0 {
		return b
	}
	out, _ := apply(rules, b, len(b))
	return out
}

// RedactString is Redact for strings.
func (r *Redactor) RedactString(s string) string { return string(r.Redact([]byte(s))) }

// std is the process-wide redactor that Handler.Refresh keeps current.
var std Redactor

// Redact redacts b with the process-wide secret set (refreshed by Handler.Refresh).
func Redact(b []byte) []byte { return std.Redact(b) }

// apply replaces matches that start before cut; a match that starts before cut may end after it.
// It returns the output and how many bytes of b it consumed (at least cut).
func apply(rules []rule, b []byte, cut int) ([]byte, int) {
	var out []byte
	pos := 0
	for {
		best, bi := -1, 0
		for i, ru := range rules {
			if j := bytes.Index(b[pos:], ru.pat); j >= 0 && (best < 0 || pos+j < best) {
				best, bi = pos+j, i // rules are longest first, so ties keep the longest
			}
		}
		if best < 0 || best >= cut {
			if pos == 0 && cut == len(b) {
				return b, cut
			}
			if pos < cut {
				out = append(out, b[pos:cut]...)
				pos = cut
			}
			return out, pos
		}
		out = append(append(out, b[pos:best]...), rules[bi].repl...)
		pos = best + len(rules[bi].pat)
	}
}

// stream redacts a body delivered in chunks: a value split across two chunks is still caught, because
// a tail that could be the start of a secret form is held back until the next chunk (or the end).
type stream struct {
	rules   []rule
	pending []byte
}

func (s *stream) push(p []byte) []byte {
	if len(s.rules) == 0 {
		return p
	}
	buf := append(s.pending, p...)
	cut := len(buf) - partialSuffix(s.rules, buf)
	out, n := apply(s.rules, buf, cut)
	s.pending = append([]byte(nil), buf[n:]...)
	return out
}

func (s *stream) end() []byte {
	out, _ := apply(s.rules, s.pending, len(s.pending))
	s.pending = nil
	return out
}

// partialSuffix is the length of the longest suffix of b that is a proper prefix of some pattern.
func partialSuffix(rules []rule, b []byte) int {
	best := 0
	for _, ru := range rules {
		for k := min(len(ru.pat)-1, len(b)); k > best; k-- {
			if b[len(b)-k] == ru.pat[0] && bytes.Equal(b[len(b)-k:], ru.pat[:k]) {
				best = k
				break
			}
		}
	}
	return best
}
