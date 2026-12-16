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
	"cmp"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/tomlsub"
)

// DefaultTimeoutS is the per-request timeout when a profile sets no timeout_s; a claude-bridge profile gets
// bridgeTimeoutS, because one Claude Code turn routinely runs for minutes.
const (
	DefaultTimeoutS = 600
	bridgeTimeoutS  = 900
)

// Profile is one [profile.<name>] table of egress.toml.
type Profile struct {
	Name     string
	BaseURL  *url.URL
	Secret   string   // secret name injected by the core ("" = no injection)
	Header   string   // header that carries the secret, for example "x-api-key"
	Scheme   string   // value prefix, for example "Bearer" ("" = the bare value)
	TimeoutS int      // whole-request timeout including the streamed body
	Agents   []string // agent ids (or full principals) allowed to use the profile; "*" = any
	// Bridge is kind = "claude-bridge": a model profile answered in process by the owner's Claude Code, with no
	// base_url and no secret. BaseURL is the pseudo-host the policy decides on.
	Bridge bool

	// A model profile is gated by the budget; Pool lists the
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

// Parse parses egress.toml: [profile.<name>] tables with string, whole number, boolean and string
// array values (the tomlsub subset).
func Parse(data []byte) (map[string]*Profile, error) {
	doc, err := tomlsub.Parse(data, "egress.toml")
	if err != nil {
		return nil, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	bad := func(n int, f string, a ...any) error {
		return errs.New(errs.E_BAD_REQUEST, doc.Errorf(n, f, a...).Error())
	}
	if root := doc.Tables[0].Entries; len(root) > 0 {
		return nil, bad(root[0].Line, "key outside a [profile.<name>] table")
	}
	out := map[string]*Profile{}
	for _, t := range doc.Tables[1:] {
		name, ok := strings.CutPrefix(t.Name, "profile.")
		if !ok || !profileName.MatchString(name) {
			return nil, bad(t.Line, "unsupported table [%s] (want [profile.<name>])", t.Name)
		}
		if out[name] != nil {
			return nil, bad(t.Line, "duplicate profile %q", name)
		}
		cur := &Profile{Name: name}
		out[name] = cur
		for _, e := range t.Entries {
			if err := cur.set(e); err != nil {
				return nil, bad(e.Line, "%v", err)
			}
		}
	}
	for name, p := range out {
		timeout := DefaultTimeoutS
		if p.Bridge {
			if p.BaseURL != nil || p.Secret != "" {
				return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("egress.toml profile %q: a claude-bridge profile takes no base_url or secret", name))
			}
			p.BaseURL, p.Model, timeout = &url.URL{Scheme: "https", Host: "claude-cli"}, true, bridgeTimeoutS
		}
		p.TimeoutS = cmp.Or(p.TimeoutS, timeout) // timeout_s is at least 1, so 0 is unset
		if p.BaseURL == nil {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("egress.toml profile %q: base_url is required", name))
		}
		if len(p.Pool) > 0 && p.Secret == "" {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("egress.toml profile %q: pool needs a secret", name))
		}
		if p.Secret != "" && p.Header == "" {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("egress.toml profile %q: secret needs a header", name))
		}
	}
	return out, nil
}

// set applies one line of a [profile.<name>] table.
func (cur *Profile) set(e tomlsub.Entry) error {
	var err error
	switch e.Key {
	case "kind":
		var s string
		if s, err = e.Str(); err == nil && s != "claude-bridge" {
			err = fmt.Errorf("kind %q must be \"claude-bridge\"", s)
		}
		cur.Bridge = true
	case "base_url":
		var s string
		if s, err = e.Str(); err == nil {
			cur.BaseURL, err = url.Parse(s)
			if err == nil && ((cur.BaseURL.Scheme != "https" && cur.BaseURL.Scheme != "http") ||
				cur.BaseURL.Host == "" || cur.BaseURL.User != nil || cur.BaseURL.RawQuery != "" || cur.BaseURL.Fragment != "") {
				err = fmt.Errorf("base_url %q must be http(s)://host[:port][/path]", s)
			}
		}
	case "secret":
		cur.Secret, err = e.Str()
	case "header":
		cur.Header, err = e.Str()
	case "scheme":
		cur.Scheme, err = e.Str()
	case "timeout_s":
		cur.TimeoutS, err = e.Int()
		if err == nil && (cur.TimeoutS < 1 || cur.TimeoutS > 86400) {
			err = fmt.Errorf("timeout_s %d out of range 1..86400", cur.TimeoutS)
		}
	case "agents":
		cur.Agents, err = e.Strings()
	case "model":
		cur.Model, err = e.Bool()
	case "provider":
		cur.Provider, err = e.Str()
	case "pool":
		if cur.Pool, err = e.Strings(); err == nil {
			for _, l := range cur.Pool {
				if !poolLabel.MatchString(l) {
					err = fmt.Errorf("pool label %q must match %s", l, poolLabel)
					break
				}
			}
		}
	default:
		err = fmt.Errorf("unknown key %q", e.Key)
	}
	return err
}

// UpsertProfile writes or replaces the [profile.<p.Name>] section of the file at path atomically (temp
// file, rename) and keeps every other line byte for byte. The file is created when missing.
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
	timeout := p.TimeoutS
	if timeout <= 0 {
		if p.Bridge {
			timeout = bridgeTimeoutS
		} else {
			timeout = DefaultTimeoutS
		}
	}
	agents := make([]string, len(p.Agents))
	for i, a := range p.Agents {
		agents[i] = strconv.Quote(a)
	}
	if len(agents) == 0 {
		agents = []string{strconv.Quote("*")}
	}
	q := strconv.Quote
	var sec string
	if p.Bridge {
		sec = head + "\nkind = \"claude-bridge\"\nmodel = true\n"
		if p.Provider != "" {
			sec += "provider = " + q(p.Provider) + "\n"
		}
		sec += "agents = [" + strings.Join(agents, ", ") + "]\ntimeout_s = " + strconv.Itoa(timeout) + "\n"
	} else {
		baseURL := ""
		if p.BaseURL != nil {
			baseURL = p.BaseURL.String()
		}
		sec = head + "\nbase_url = " + q(baseURL) + "\nsecret = " + q(p.Secret) + "\nheader = " + q(p.Header) + "\n"
		if p.Scheme != "" {
			sec += "scheme = " + q(p.Scheme) + "\n"
		}
		sec += "model = " + strconv.FormatBool(p.Model) + "\nprovider = " + q(p.Provider) + "\nagents = [" + strings.Join(agents, ", ") + "]\ntimeout_s = " + strconv.Itoa(timeout) + "\n"
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(body+sec), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
