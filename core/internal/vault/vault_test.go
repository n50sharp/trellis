package vault

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

var secretVal = []byte("sk-ant-TESTVALUE-0123456789abcdef")

func openT(t *testing.T, dir string) *Vault {
	t.Helper()
	v, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	return v
}

func errCode(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func TestRoundTripAndFiles(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "core")
	v := openT(t, dir)
	if err := v.Put(ScopeNode, "anthropic", secretVal, "admin"); err != nil {
		t.Fatal(err)
	}
	got, err := v.Use(ScopeNode, "anthropic", "agent:coder", "model call", "anthropic")
	if err != nil || !bytes.Equal(got, secretVal) {
		t.Fatalf("Use = %q, %v", got, err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, FileName))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, secretVal) {
		t.Fatal("vault.json holds the plaintext value")
	}
	var st struct {
		Version int                        `json:"version"`
		Secrets map[string]json.RawMessage `json:"secrets"`
	}
	if err := json.Unmarshal(raw, &st); err != nil || st.Version != 1 || st.Secrets["node/anthropic"] == nil {
		t.Fatalf("vault.json shape: %s (%v)", raw, err)
	}
	key, err := os.ReadFile(filepath.Join(dir, KeyFile))
	if err != nil || len(key) == 0 {
		t.Fatalf("vault.key: %v", err)
	}
	// A fresh instance (another process) reads the same data.
	v2 := openT(t, dir)
	got, err = v2.Use(ScopeNode, "anthropic", "aux", "test", "")
	if err != nil || !bytes.Equal(got, secretVal) {
		t.Fatalf("second instance Use = %q, %v", got, err)
	}
	m := v2.List("")
	if len(m) != 1 || m[0].LastUsed == nil || m[0].Created.IsZero() || m[0].Rotated != nil || m[0].Revoked != nil {
		t.Fatalf("List = %+v", m)
	}
}

func TestRotateRevokeAndPutConflict(t *testing.T) {
	v := openT(t, t.TempDir())
	if err := v.Put(ScopeNode, "k", []byte("one"), "admin"); err != nil {
		t.Fatal(err)
	}
	if err := v.Put(ScopeNode, "k", []byte("two"), "admin"); errCode(err) != errs.E_CONFLICT {
		t.Fatalf("Put existing: %v", err)
	}
	if err := v.Rotate(ScopeNode, "missing", []byte("x"), "admin"); errCode(err) != errs.E_NOT_FOUND {
		t.Fatalf("Rotate missing: %v", err)
	}
	if err := v.Rotate(ScopeNode, "k", []byte("two"), "admin"); err != nil {
		t.Fatal(err)
	}
	got, err := v.Use(ScopeNode, "k", "aux", "t", "")
	if err != nil || string(got) != "two" {
		t.Fatalf("after rotate Use = %q, %v", got, err)
	}
	if m := v.List(ScopeNode); len(m) != 1 || m[0].Rotated == nil {
		t.Fatalf("rotated not set: %+v", m)
	}
	if err := v.Revoke(ScopeNode, "k", "admin"); err != nil {
		t.Fatal(err)
	}
	if _, err := v.Use(ScopeNode, "k", "aux", "t", ""); errCode(err) != errs.E_FORBIDDEN {
		t.Fatalf("Use revoked: %v", err)
	}
	m := v.List("")
	if len(m) != 1 || m[0].Revoked == nil {
		t.Fatalf("revoked record not kept: %+v", m)
	}
	if r := v.st.Secrets["node/k"]; len(r.CT) != 0 || len(r.Nonce) != 0 {
		t.Fatalf("revoke kept ciphertext: %+v", r)
	}
	if len(v.Values()) != 0 {
		t.Fatal("Values returned a revoked secret")
	}
	// Put on a revoked name starts a fresh record.
	if err := v.Put(ScopeNode, "k", []byte("three"), "admin"); err != nil {
		t.Fatal(err)
	}
	if vals := v.Values(); len(vals) != 1 || string(vals[0]) != "three" {
		t.Fatalf("Values = %q", vals)
	}
}

func TestValidation(t *testing.T) {
	v := openT(t, t.TempDir())
	for _, c := range []struct{ scope, name string }{
		{ScopeNode, "Upper"}, {ScopeNode, "-lead"}, {ScopeNode, ""}, {ScopeNode, strings.Repeat("a", 64)},
		{ScopeNode, "a/b"}, {"plugin:x", "ok"}, {"agent:", "ok"}, {"agent:Bad", "ok"}, {"", "ok"},
	} {
		if err := v.Put(c.scope, c.name, []byte("x"), "admin"); errCode(err) != errs.E_BAD_REQUEST {
			t.Errorf("Put(%q,%q) = %v, want E_BAD_REQUEST", c.scope, c.name, err)
		}
	}
	if err := v.Put(ScopeNode, "ok", nil, "admin"); errCode(err) != errs.E_BAD_REQUEST {
		t.Errorf("empty value: %v", err)
	}
	if err := v.Put(ScopeNode, "ok", []byte("x"), "admin", "Bad Agent"); errCode(err) != errs.E_BAD_REQUEST {
		t.Errorf("bad agent allow-list: %v", err)
	}
	if err := v.Put("agent:coder", "a.b_c-9", []byte("x"), "admin"); err != nil {
		t.Errorf("valid name refused: %v", err)
	}
}

func TestWrongKeyFailsClosed(t *testing.T) {
	dir := t.TempDir()
	v := openT(t, dir)
	if err := v.Put(ScopeNode, "k", secretVal, "admin"); err != nil {
		t.Fatal(err)
	}
	other := bytes.Repeat([]byte{7}, 32)
	blob, err := protectKey(other)
	if err != nil {
		t.Fatal(err)
	}
	if err := writeAtomic(filepath.Join(dir, KeyFile), blob); err != nil {
		t.Fatal(err)
	}
	v2 := openT(t, dir)
	got, err := v2.Use(ScopeNode, "k", "aux", "t", "")
	if got != nil || errCode(err) != errs.E_INTERNAL {
		t.Fatalf("wrong key Use = %q, %v; want nil, E_INTERNAL", got, err)
	}
	if strings.Contains(err.Error(), string(secretVal)) {
		t.Fatal("error carries the value")
	}
	if len(v2.Values()) != 0 {
		t.Fatal("Values decrypted with the wrong key")
	}
	// A key file of the wrong size is refused at Open.
	blob, _ = protectKey([]byte("short"))
	if err := writeAtomic(filepath.Join(dir, KeyFile), blob); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(dir); errCode(err) != errs.E_INTERNAL {
		t.Fatalf("short key Open: %v", err)
	}
}

func TestAADSwapDetected(t *testing.T) {
	dir := t.TempDir()
	v := openT(t, dir)
	if err := v.Put(ScopeNode, "a", []byte("value-a"), "admin"); err != nil {
		t.Fatal(err)
	}
	if err := v.Put(ScopeNode, "b", []byte("value-b"), "admin"); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(dir, FileName)
	raw, _ := os.ReadFile(p)
	var st map[string]any
	if err := json.Unmarshal(raw, &st); err != nil {
		t.Fatal(err)
	}
	secs := st["secrets"].(map[string]any)
	a, b := secs["node/a"].(map[string]any), secs["node/b"].(map[string]any)
	b["nonce"], b["ct"] = a["nonce"], a["ct"]
	raw, _ = json.Marshal(st)
	if err := writeAtomic(p, raw); err != nil {
		t.Fatal(err)
	}
	v2 := openT(t, dir)
	got, err := v2.Use(ScopeNode, "b", "aux", "t", "")
	if got != nil || errCode(err) != errs.E_INTERNAL {
		t.Fatalf("swapped record Use = %q, %v", got, err)
	}
	if got, err := v2.Use(ScopeNode, "a", "aux", "t", ""); err != nil || string(got) != "value-a" {
		t.Fatalf("untouched record: %q, %v", got, err)
	}
}

func TestListNeverHoldsValues(t *testing.T) {
	v := openT(t, t.TempDir())
	if err := v.Put(ScopeNode, "anthropic", secretVal, "admin", "coder"); err != nil {
		t.Fatal(err)
	}
	if err := v.Put("agent:coder", "gh", []byte("ghp_ZZZZsecretZZZZ"), "admin"); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(v.List(""))
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range [][]byte{secretVal, []byte("ghp_ZZZZsecretZZZZ"), []byte(`"ct"`), []byte(`"nonce"`)} {
		if bytes.Contains(raw, s) {
			t.Fatalf("List JSON contains %q: %s", s, raw)
		}
	}
	if s := fmt.Sprintf("%+v", v.List("")); strings.Contains(s, string(secretVal)) {
		t.Fatal("List formatted output contains value")
	}
	if m := v.List("agent:coder"); len(m) != 1 || m[0].Name != "gh" {
		t.Fatalf("List(scope) = %+v", m)
	}
}

func TestConcurrentPutTwoInstances(t *testing.T) {
	dir := t.TempDir()
	v1, v2 := openT(t, dir), openT(t, dir)
	const n = 20
	var wg sync.WaitGroup
	errc := make(chan error, 2*n)
	for i := 0; i < n; i++ {
		wg.Add(2)
		go func(i int) {
			defer wg.Done()
			errc <- v1.Put(ScopeNode, fmt.Sprintf("one-%d", i), []byte("x"), "admin")
		}(i)
		go func(i int) {
			defer wg.Done()
			errc <- v2.Put(ScopeNode, fmt.Sprintf("two-%d", i), []byte("y"), "admin")
		}(i)
	}
	wg.Wait()
	close(errc)
	for err := range errc {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := len(openT(t, dir).List("")); got != 2*n {
		t.Fatalf("secrets kept = %d, want %d", got, 2*n)
	}
	// The other instance sees the change after a re-read.
	if got := len(v1.List("")); got != 2*n {
		t.Fatalf("v1 stale view: %d", got)
	}
}

func TestScopeRules(t *testing.T) {
	v := openT(t, t.TempDir())
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(v.Put(ScopeNode, "open", []byte("o"), "admin"))
	must(v.Put(ScopeNode, "restricted", []byte("r"), "admin", "coder", "writer"))
	must(v.Put("agent:coder", "own", []byte("c"), "admin"))
	cases := []struct {
		scope, name, principal string
		ok                     bool
	}{
		{ScopeNode, "open", "agent:coder", true},
		{ScopeNode, "open", "agent:other", true},
		{ScopeNode, "restricted", "agent:coder", true},
		{ScopeNode, "restricted", "agent:writer", true},
		{ScopeNode, "restricted", "agent:other", false},
		{ScopeNode, "restricted", "aux", false},
		{"agent:coder", "own", "agent:coder", true},
		{"agent:coder", "own", "agent:other", false},
		{"agent:coder", "own", "aux", false},
	}
	for _, c := range cases {
		_, err := v.Use(c.scope, c.name, c.principal, "t", "")
		if c.ok && err != nil {
			t.Errorf("Use(%s/%s) as %s: %v", c.scope, c.name, c.principal, err)
		}
		if !c.ok && errCode(err) != errs.E_FORBIDDEN {
			t.Errorf("Use(%s/%s) as %s = %v, want E_FORBIDDEN", c.scope, c.name, c.principal, err)
		}
	}
	if _, err := v.Use(ScopeNode, "nope", "aux", "t", ""); errCode(err) != errs.E_NOT_FOUND {
		t.Errorf("missing: %v", err)
	}
	var seen []string
	for _, m := range v.List("") {
		if Allowed(m, "agent:other") {
			seen = append(seen, m.Scope+"/"+m.Name)
		}
	}
	if strings.Join(seen, ",") != "node/open" {
		t.Errorf("visible to agent:other = %v", seen)
	}
}

func TestLedgerEventsCarryNoValue(t *testing.T) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	// ctl with the core running: no ledger, changes stay pending in vault.json.
	ctl := openT(t, dir)
	if err := ctl.Put(ScopeNode, "anthropic", secretVal, "admin"); err != nil {
		t.Fatal(err)
	}
	if err := ctl.Rotate(ScopeNode, "anthropic", append([]byte("rot-"), secretVal...), "admin"); err != nil {
		t.Fatal(err)
	}
	// The server holds the ledger: Flush drains pending, Use appends secret.used.
	srv := openT(t, dir)
	srv.Ledger = w
	if err := srv.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.Use(ScopeNode, "anthropic", "agent:coder", "model call", "anthropic"); err != nil {
		t.Fatal(err)
	}
	srv.Ledger = w
	if err := srv.Revoke(ScopeNode, "anthropic", "admin"); err != nil {
		t.Fatal(err)
	}
	if err := srv.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	evs, err := w.Read(1, 100)
	if err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, ev := range evs {
		kinds = append(kinds, ev.Kind)
		b, _ := json.Marshal(ev)
		if bytes.Contains(b, secretVal) || bytes.Contains(ev.Payload, secretVal) {
			t.Fatalf("event %s carries the value: %s", ev.Kind, b)
		}
		var p map[string]string
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			t.Fatal(err)
		}
		want := events.PayloadFields(ev.Kind)
		for _, f := range want {
			if f != "profile" && p[f] == "" {
				t.Errorf("%s payload missing %s: %v", ev.Kind, f, p)
			}
		}
		for k := range p {
			if !strings.Contains(strings.Join(want, ","), k) {
				t.Errorf("%s payload has extra field %s", ev.Kind, k)
			}
		}
	}
	got := strings.Join(kinds, ",")
	if got != "secret.changed,secret.changed,secret.used,secret.changed" {
		t.Fatalf("ledger kinds = %s", got)
	}
	if evs[2].Principal != "agent:coder" || evs[0].Principal != "admin" {
		t.Fatalf("principals: %q %q", evs[0].Principal, evs[2].Principal)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, FileName))
	if bytes.Contains(raw, []byte(`"pending"`)) {
		t.Fatalf("pending not drained: %s", raw)
	}
}

func TestReadValue(t *testing.T) {
	for in, want := range map[string]string{
		"abc\n": "abc", "abc\r\n": "abc", "abc\n\n": "abc\n", "abc": "abc", " sp \n": " sp ",
	} {
		got, err := ReadValue(strings.NewReader(in), &bytes.Buffer{})
		if err != nil || string(got) != want {
			t.Errorf("ReadValue(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"", "\n", "\r\n", strings.Repeat("x", MaxValue+1)} {
		if _, err := ReadValue(strings.NewReader(in), &bytes.Buffer{}); errCode(err) != errs.E_BAD_REQUEST {
			t.Errorf("ReadValue(len %d) = %v, want E_BAD_REQUEST", len(in), err)
		}
	}
}
