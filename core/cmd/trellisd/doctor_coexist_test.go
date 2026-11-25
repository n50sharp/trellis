// Spec 013 T177: the coexist doctor check, driven through run(["doctor", ...]).
package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func doctorCoexist(t *testing.T, coexist string) string {
	t.Helper()
	dir := t.TempDir()
	cfg := filepath.Join(dir, "core.toml")
	if coexist != "" {
		os.WriteFile(filepath.Join(dir, "coexist.json"), []byte(coexist), 0o600)
	}
	sb := filepath.Join(dir, "sandbox.toml")
	os.WriteFile(sb, nil, 0o600)
	var out, errb bytes.Buffer
	run([]string{"doctor", "--config", sb, "--core-config", cfg, "--state-dir", dir,
		"--homes-dir", dir, "--workspaces-dir", dir, "--archive-dir", dir}, &out, &errb)
	return out.String()
}

func TestCoexistNoFilePasses(t *testing.T) {
	if o := doctorCoexist(t, ""); strings.Contains(o, `"coexist"`) {
		t.Fatalf("no file and nothing wrong must stay silent:\n%s", o)
	}
	if o := doctorCoexist(t, `{"neighbours":[]}`); !strings.Contains(o, "no neighbours listed") {
		t.Fatalf("want pass line:\n%s", o)
	}
}

func TestCoexistLoopbackNeighbour(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	o := doctorCoexist(t, `{"neighbours":[{"name":"alpha.example.test","health_url":"`+srv.URL+`"}]}`)
	if !strings.Contains(o, "1 neighbours green") {
		t.Fatalf("live neighbour should pass:\n%s", o)
	}
	srv.Close()
	o = doctorCoexist(t, `{"neighbours":[{"name":"alpha.example.test","health_url":"`+srv.URL+`"}]}`)
	if !strings.Contains(o, "alpha.example.test: health_url") {
		t.Fatalf("stopped neighbour should fail by name:\n%s", o)
	}
}

func TestCoexistUnitDown(t *testing.T) {
	old := coexistUnitActive
	coexistUnitActive = func(string, bool) bool { return false }
	defer func() { coexistUnitActive = old }()
	o := doctorCoexist(t, `{"neighbours":[{"name":"beta.example.test","unit":"beta.service"}]}`)
	if !strings.Contains(o, "beta.example.test: unit beta.service not active") {
		t.Fatalf("got:\n%s", o)
	}
}

func TestCoexistUnprefixedIdentifierFails(t *testing.T) {
	coexistExtraIDs = []string{"agentd.service"}
	defer func() { coexistExtraIDs = nil }()
	if o := doctorCoexist(t, ""); !strings.Contains(o, "agentd.service") {
		t.Fatalf("got:\n%s", o)
	}
}

func TestCoexistNoNeighbourNamesInCode(t *testing.T) {
	b, _ := os.ReadFile("doctor_coexist.go")
	for _, w := range []string{"hermes", "mission control", "squads", "ryzen"} {
		if strings.Contains(strings.ToLower(string(b)), w) {
			t.Fatalf("code names %q", w)
		}
	}
}
