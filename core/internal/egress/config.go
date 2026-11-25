// Package egress is the core egress proxy (K6): net.request over HTTP/1.1 on the core endpoint,
// profiles from egress.toml, policy check, secret injection, streamed responses and redaction.
//
// Specification references:
//   - docs/spec/05-design.md section 2.1 (HTTP/1.1 on the same endpoint for net.request)
//   - docs/spec/05-design.md section 2.2 row net.request, section 2.3 (egress profiles)
//   - docs/spec/03-architecture.md K6 (vault and egress proxy), K7 (core API server)
//   - docs/spec/01-prd.md stories E19-S02 (key injected by the core, streamed), E19-S04 (redaction)
package egress

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"

	"trellis.dev/core/internal/errs"
)

// DefaultTimeoutS is the per-request timeout when a profile sets no timeout_s.
const DefaultTimeoutS = 600

// Profile is one [profile.<name>] table of egress.toml.
type Profile struct {
	Name     string
	BaseURL  *url.URL
	Secret   string   // secret name injected by the core ("" = no injection)
	Header   string   // header that carries the secret, for example "x-api-key"
	Scheme   string   // value prefix, for example "Bearer" ("" = the bare value)
	TimeoutS int      // whole-request timeout including the streamed body
	Agents   []string // agent ids (or full principals) allowed to use the profile; "*" = any

	// T041 (plan 005 decisions 6 and 7): a model profile is gated by the budget; Pool lists the
	// credential labels of the provider, secrets named <secret>.<label> in the vault, used round robin.
	Model    bool
	Provider string   // pool key ("" = the profile name)
	Pool     []string // labels; empty = the single secret
}

// Credentials are the vault secret names the profile injects, in round robin order.
func (p *Profile) Credentials() []string {
	if len(p.Pool) == 0 {
		return []string{p.Secret}
	}
	out := make([]string, len(p.Pool))
	for i, l := range p.Pool {
		out[i] = p.Secret + "." + l
	}
	return out
}

// ProviderKey is the key the credential pool keeps its rotation and cooldowns under.
func (p *Profile) ProviderKey() string {
	if p.Provider != "" {
		return p.Provider
	}
	return p.Name
}

// DefaultPath is where trellisd serve reads egress.toml when --egress is not given.
func DefaultPath() string {
	if runtime.GOOS == "windows" {
		return `C:\ProgramData\Trellis\config\egress.toml`
	}
	return "/etc/trellis/egress.toml"
}

// Load reads egress.toml from path. A missing file means no profiles (every request is E_NOT_FOUND).
func Load(path string) (map[string]*Profile, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return map[string]*Profile{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read egress config %q: %w", path, err)
	}
	return Parse(data)
}

var poolLabel = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,15}$`)

var profileName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// Parse parses the TOML subset of egress.toml (same subset style as sandbox.toml): [profile.<name>]
// tables with string, integer and single-line string-array values, and # comments.
func Parse(data []byte) (map[string]*Profile, error) {
	out := map[string]*Profile{}
	var cur *Profile
	bad := func(n int, f string, a ...any) error {
		return errs.New(errs.EBadRequest, fmt.Sprintf("egress.toml line %d: ", n)+fmt.Sprintf(f, a...))
	}
	for i, raw := range strings.Split(string(data), "\n") {
		n := i + 1
		line := strings.TrimSpace(stripComment(raw))
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			sec := strings.TrimSpace(line[1 : len(line)-1])
			name, ok := strings.CutPrefix(sec, "profile.")
			if !ok || !profileName.MatchString(name) {
				return nil, bad(n, "unsupported table [%s] (want [profile.<name>])", sec)
			}
			if out[name] != nil {
				return nil, bad(n, "duplicate profile %q", name)
			}
			cur = &Profile{Name: name, TimeoutS: DefaultTimeoutS}
			out[name] = cur
			continue
		}
		key, val, ok := strings.Cut(line, "=")
		if !ok {
			return nil, bad(n, "expected key = value")
		}
		if cur == nil {
			return nil, bad(n, "key outside a [profile.<name>] table")
		}
		key, val = strings.TrimSpace(key), strings.TrimSpace(val)
		var err error
		switch key {
		case "base_url":
			var s string
			if s, err = unquote(val); err == nil {
				cur.BaseURL, err = url.Parse(s)
				if err == nil && ((cur.BaseURL.Scheme != "https" && cur.BaseURL.Scheme != "http") ||
					cur.BaseURL.Host == "" || cur.BaseURL.User != nil || cur.BaseURL.RawQuery != "" || cur.BaseURL.Fragment != "") {
					err = fmt.Errorf("base_url %q must be http(s)://host[:port][/path]", s)
				}
			}
		case "secret":
			cur.Secret, err = unquote(val)
		case "header":
			cur.Header, err = unquote(val)
		case "scheme":
			cur.Scheme, err = unquote(val)
		case "timeout_s":
			cur.TimeoutS, err = strconv.Atoi(val)
			if err == nil && (cur.TimeoutS < 1 || cur.TimeoutS > 86400) {
				err = fmt.Errorf("timeout_s %d out of range 1..86400", cur.TimeoutS)
			}
		case "agents":
			cur.Agents, err = parseStringArray(val)
		case "model":
			cur.Model, err = strconv.ParseBool(val)
		case "provider":
			cur.Provider, err = unquote(val)
		case "pool":
			if cur.Pool, err = parseStringArray(val); err == nil {
				for _, l := range cur.Pool {
					if !poolLabel.MatchString(l) {
						err = fmt.Errorf("pool label %q must match %s", l, poolLabel)
						break
					}
				}
			}
		default:
			err = fmt.Errorf("unknown key %q", key)
		}
		if err != nil {
			return nil, bad(n, "%v", err)
		}
	}
	for name, p := range out {
		if p.BaseURL == nil {
			return nil, errs.New(errs.EBadRequest, fmt.Sprintf("egress.toml profile %q: base_url is required", name))
		}
		if len(p.Pool) > 0 && p.Secret == "" {
			return nil, errs.New(errs.EBadRequest, fmt.Sprintf("egress.toml profile %q: pool needs a secret", name))
		}
		if p.Secret != "" && p.Header == "" {
			return nil, errs.New(errs.EBadRequest, fmt.Sprintf("egress.toml profile %q: secret needs a header", name))
		}
	}
	return out, nil
}

func parseStringArray(s string) ([]string, error) {
	if len(s) < 2 || s[0] != '[' || s[len(s)-1] != ']' {
		return nil, fmt.Errorf("expected [\"...\", ...], got %q", s)
	}
	out := []string{}
	for _, part := range strings.Split(s[1:len(s)-1], ",") {
		if part = strings.TrimSpace(part); part == "" {
			continue
		}
		v, err := unquote(part)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, nil
}

func stripComment(s string) string {
	var q byte
	for i := 0; i < len(s); i++ {
		switch c := s[i]; {
		case q != 0 && c == '\\' && q == '"':
			i++
		case q != 0 && c == q:
			q = 0
		case q == 0 && (c == '"' || c == '\''):
			q = c
		case q == 0 && c == '#':
			return s[:i]
		}
	}
	return s
}

func unquote(s string) (string, error) {
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		return strconv.Unquote(s)
	}
	if len(s) >= 2 && s[0] == '\'' && s[len(s)-1] == '\'' {
		return s[1 : len(s)-1], nil
	}
	return "", fmt.Errorf("expected quoted string, got %q", s)
}

// UpsertProfile writes or replaces the [profile.<p.Name>] section of the file at path atomically (temp
// file, rename) and keeps every other line byte for byte (T193). The file is created when missing.
func UpsertProfile(path string, p *Profile) error {
	old, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	head := "[profile." + p.Name + "]"
	var kept []string
	skip := false
	for _, ln := range strings.SplitAfter(string(old), "\n") {
		if t := strings.TrimSpace(ln); strings.HasPrefix(t, "[") {
			skip = t == head
		}
		if !skip && ln != "" {
			kept = append(kept, ln)
		}
	}
	body := strings.TrimRight(strings.Join(kept, ""), "\n")
	if body != "" {
		body += "\n\n"
	}
	q := strconv.Quote
	sec := head + "\nbase_url = " + q(p.BaseURL.String()) + "\nsecret = " + q(p.Secret) + "\nheader = " + q(p.Header) + "\n"
	if p.Scheme != "" {
		sec += "scheme = " + q(p.Scheme) + "\n"
	}
	sec += "model = " + strconv.FormatBool(p.Model) + "\nprovider = " + q(p.Provider) + "\nagents = [" + q("*") + "]\ntimeout_s = " + strconv.Itoa(p.TimeoutS) + "\n"
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(body+sec), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
