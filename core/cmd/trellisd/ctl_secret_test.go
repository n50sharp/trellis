package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/vault"
)

const ctlSecretVal = "sk-ant-CTLTEST-9f8e7d6c5b4a"

func asAdmin(t *testing.T) {
	t.Helper()
	orig := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = orig })
}

func runSecret(t *testing.T, stdin string, args ...string) (int, string, string) {
	t.Helper()
	orig := ctlStdin
	ctlStdin = strings.NewReader(stdin)
	t.Cleanup(func() { ctlStdin = orig })
	var out, errb bytes.Buffer
	code := run(append([]string{"ctl", "secret"}, args...), &out, &errb)
	return code, out.String(), errb.String()
}

func readLedger(t *testing.T, path string) []ledger.Event {
	t.Helper()
	w, err := ledger.Open(path, "n-local")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	evs, err := w.Read(1, 1000)
	if err != nil {
		t.Fatal(err)
	}
	return evs
}

func TestCtlSecretLifecycleCoreStopped(t *testing.T) {
	asAdmin(t)
	dir := filepath.Join(t.TempDir(), "core")
	sd := []string{"--state-dir", dir}

	code, out, errOut := runSecret(t, ctlSecretVal+"\n", append([]string{"put", "anthropic", "--agents", "coder,writer"}, sd...)...)
	if code != 0 || !strings.Contains(out, "stored node/anthropic") {
		t.Fatalf("put: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, _, errOut = runSecret(t, "gh-value", append([]string{"put", "--scope", "agent:coder", "gh"}, sd...)...); code != 0 {
		t.Fatalf("put agent scope: %d %q", code, errOut)
	}
	if code, _, errOut = runSecret(t, "rotated-"+ctlSecretVal+"\r\n", append([]string{"rotate", "anthropic"}, sd...)...); code != 0 {
		t.Fatalf("rotate: %d %q", code, errOut)
	}
	v, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	got, err := v.Use(vault.ScopeNode, "anthropic", "agent:coder", "test", "")
	if err != nil || string(got) != "rotated-"+ctlSecretVal {
		t.Fatalf("stored value = %q, %v (one trailing newline stripped)", got, err)
	}

	code, out, _ = runSecret(t, "", append([]string{"list", "--json"}, sd...)...)
	if code != 0 {
		t.Fatalf("list: %d", code)
	}
	var list []map[string]any
	if err := json.Unmarshal([]byte(out), &list); err != nil || len(list) != 2 {
		t.Fatalf("list json: %v %s", err, out)
	}
	for _, k := range []string{"name", "scope", "created", "rotated", "last_used", "revoked"} {
		if _, ok := list[1][k]; !ok {
			t.Errorf("list entry missing %s: %v", k, list[1])
		}
	}
	if strings.Contains(out, ctlSecretVal) || strings.Contains(out, "gh-value") {
		t.Fatal("list output holds a value")
	}
	code, out, _ = runSecret(t, "", append([]string{"list", "--scope", "agent:coder"}, sd...)...)
	if code != 0 || !strings.Contains(out, "gh") || strings.Contains(out, "anthropic") {
		t.Fatalf("list --scope: %d %q", code, out)
	}

	if code, _, errOut = runSecret(t, "", append([]string{"revoke", "anthropic"}, sd...)...); code != 0 {
		t.Fatalf("revoke: %d %q", code, errOut)
	}
	if _, err := v.Use(vault.ScopeNode, "anthropic", "agent:coder", "test", ""); err == nil {
		t.Fatal("revoked secret still usable")
	}

	evs := readLedger(t, filepath.Join(dir, "ledger.db"))
	var ops []string
	for _, ev := range evs {
		raw, _ := json.Marshal(ev)
		if bytes.Contains(raw, []byte(ctlSecretVal)) || bytes.Contains(ev.Payload, []byte(ctlSecretVal)) || bytes.Contains(ev.Payload, []byte("gh-value")) {
			t.Fatalf("ledger event carries a value: %s", raw)
		}
		if ev.Kind != events.KindSecretChanged || ev.Principal != "admin" {
			t.Fatalf("unexpected event %s by %s", ev.Kind, ev.Principal)
		}
		var p map[string]string
		_ = json.Unmarshal(ev.Payload, &p)
		ops = append(ops, p["op"]+":"+p["scope"]+"/"+p["name"])
	}
	if got := strings.Join(ops, ","); got != "put:node/anthropic,put:agent:coder/gh,rotate:node/anthropic,revoke:node/anthropic" {
		t.Fatalf("ledger ops = %s", got)
	}
}

func TestCtlSecretRefusesArgvAndEmptyValue(t *testing.T) {
	asAdmin(t)
	dir := t.TempDir()
	sd := []string{"--state-dir", dir}
	code, _, errOut := runSecret(t, "ignored", append([]string{"put", "anthropic", ctlSecretVal}, sd...)...)
	if code != 2 || !strings.Contains(errOut, "stdin") || strings.Contains(errOut, ctlSecretVal) {
		t.Fatalf("argv value: code=%d err=%q", code, errOut)
	}
	if code, _, _ = runSecret(t, "x", append([]string{"rotate", "anthropic", "value"}, sd...)...); code != 2 {
		t.Fatalf("rotate argv value: code=%d", code)
	}
	if code, _, _ = runSecret(t, "x", append([]string{"put", "--value", "v", "anthropic"}, sd...)...); code != 2 {
		t.Fatalf("--value flag accepted: %d", code)
	}
	for _, in := range []string{"", "\n"} {
		if code, _, errOut = runSecret(t, in, append([]string{"put", "anthropic"}, sd...)...); code != 1 || !strings.Contains(errOut, errs.E_BAD_REQUEST) {
			t.Fatalf("empty stdin %q: code=%d err=%q", in, code, errOut)
		}
	}
	if code, _, _ = runSecret(t, "v", append([]string{"put", "Bad Name"}, sd...)...); code != 1 {
		t.Fatalf("bad name: %d", code)
	}
	if code, _, _ = runSecret(t, "v", append([]string{"rotate", "missing"}, sd...)...); code != 1 {
		t.Fatalf("rotate missing: %d", code)
	}
	if code, _, _ = runSecret(t, "", "nope"); code != 2 {
		t.Fatalf("unknown sub: %d", code)
	}
	if v, _ := vault.Open(dir); len(v.List("")) != 0 {
		t.Fatal("a refused command stored a secret")
	}
	orig := currentIsAdmin
	currentIsAdmin = func() bool { return false }
	defer func() { currentIsAdmin = orig }()
	if code, _, errOut = runSecret(t, "v", append([]string{"put", "anthropic"}, sd...)...); code != 1 || !strings.Contains(errOut, errs.E_FORBIDDEN) {
		t.Fatalf("non-admin: %d %q", code, errOut)
	}
}

func TestCtlSecretWithCoreRunning(t *testing.T) {
	asAdmin(t)
	dir := t.TempDir()
	ledgerPath := filepath.Join(dir, "ledger.db")
	// The running core holds the ledger lock and the writer.
	lock, err := acquireLedgerLock(ledgerPath)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	w, err := ledger.Open(ledgerPath, "n-local")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	code, _, errOut := runSecret(t, ctlSecretVal, "put", "anthropic", "--state-dir", dir)
	if code != 0 || !strings.Contains(errOut, "core is running") {
		t.Fatalf("put with core running: code=%d err=%q", code, errOut)
	}
	if evs, _ := w.Read(1, 10); len(evs) != 0 {
		t.Fatalf("ctl wrote the ledger while the core held it: %d", len(evs))
	}

	srv := &api.Server{Ledger: w}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	v := serveVault(ctx, srv, dir, w)
	if v == nil {
		t.Fatal("serveVault returned nil")
	}
	if err := v.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	evs, err := w.Read(1, 10)
	if err != nil || len(evs) != 1 || evs[0].Kind != events.KindSecretChanged || evs[0].Principal != "admin" {
		t.Fatalf("core did not record the pending change: %v %+v", err, evs)
	}
	if bytes.Contains(evs[0].Payload, []byte(ctlSecretVal)) {
		t.Fatal("event carries the value")
	}
}

func TestSecretListAPI(t *testing.T) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-local")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	v, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []struct {
		scope, name string
		agents      []string
	}{
		{vault.ScopeNode, "open", nil},
		{vault.ScopeNode, "restricted", []string{"coder"}},
		{vault.ScopeNode, "other-only", []string{"other"}},
		{"agent:coder", "own", nil},
		{"agent:other", "theirs", nil},
	} {
		if err := v.Put(s.scope, s.name, []byte(ctlSecretVal+s.name), "admin", s.agents...); err != nil {
			t.Fatal(err)
		}
	}

	var principal atomic.Value
	principal.Store("aux")
	srv := &api.Server{Ledger: w, Principal: func(api.Peer) (string, error) { return principal.Load().(string), nil }}
	ctx, cancel := context.WithCancel(context.Background())
	_ = serveVault(ctx, srv, dir, w)
	epFlag, ep := testCtlEndpoint(t)
	ln, err := api.Listen(ep)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	defer func() { cancel(); _ = ln.Close(); <-done }()
	sock, pipe := ep, ""
	if epFlag == "--pipe" {
		sock, pipe = "", ep
	}

	list := func(p string, params any) []string {
		t.Helper()
		principal.Store(p)
		var raw json.RawMessage
		if err := callCoreRPC(sock, pipe, "secret.list", params, &raw); err != nil {
			t.Fatalf("secret.list as %s: %v", p, err)
		}
		if bytes.Contains(raw, []byte(ctlSecretVal)) || bytes.Contains(raw, []byte(`"ct"`)) {
			t.Fatalf("secret.list result holds values: %s", raw)
		}
		var res []map[string]any
		if err := json.Unmarshal(raw, &res); err != nil {
			t.Fatal(err)
		}
		var refs []string
		for _, m := range res {
			for _, k := range []string{"name", "scope", "created", "rotated", "last_used", "revoked"} {
				if _, ok := m[k]; !ok {
					t.Errorf("result missing %s: %v", k, m)
				}
			}
			refs = append(refs, m["scope"].(string)+"/"+m["name"].(string))
		}
		return refs
	}
	all := "agent:coder/own,agent:other/theirs,node/open,node/other-only,node/restricted"
	for _, p := range []string{"aux", "admin"} {
		if got := strings.Join(list(p, nil), ","); got != all {
			t.Errorf("%s sees %s", p, got)
		}
	}
	if got := strings.Join(list("agent:coder", nil), ","); got != "agent:coder/own,node/open,node/restricted" {
		t.Errorf("agent:coder sees %s", got)
	}
	if got := strings.Join(list("agent:coder", map[string]string{"scope": "node"}), ","); got != "node/open,node/restricted" {
		t.Errorf("agent:coder scope=node sees %s", got)
	}
	if got := strings.Join(list("agent:coder", map[string]string{"scope": "agent:other"}), ","); got != "" {
		t.Errorf("agent:coder sees other agent scope: %s", got)
	}

	// Plugins have no secret.list permission (design 2.2).
	principal.Store("plugin:x")
	var e *errs.Error
	if err := callCoreRPC(sock, pipe, "secret.list", nil, nil); !errors.As(err, &e) || e.Code != errs.E_FORBIDDEN {
		t.Errorf("plugin secret.list: %v", err)
	}
}

func TestSecretListUnavailableVault(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, vault.KeyFile), []byte("bad"), 0o600); err != nil {
		t.Fatal(err)
	}
	srv := &api.Server{}
	if v := serveVault(context.Background(), srv, dir, nil); v != nil {
		t.Fatal("serveVault opened a vault with a bad key")
	}
	_, e := secretListHandler(nil)(context.Background(), "aux", nil)
	if e == nil || e.Code != errs.E_UNAVAILABLE {
		t.Fatalf("nil vault: %v", e)
	}
}
