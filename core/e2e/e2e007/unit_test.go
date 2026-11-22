//go:build e2e && privileged

package e2e007_test

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleetd"
)

func TestUnit_ExtractAndRedactJoinArg(t *testing.T) {
	payload, err := json.Marshal(parsedJoinArg{
		V:               1,
		GetURL:          "http://trellis-overlord-trellis-test-ov:4443/get",
		OverlordHost:    "trellis-overlord-trellis-test-ov",
		OverlordNodeKey: "nodekey:abc",
		RealmID:         "r_123",
		RealmPub:        strings.Repeat("ab", 32),
		Epoch:           1,
		SumsSHA256:      strings.Repeat("cd", 32),
		Invite:          "inv-secret-token",
		AuthKey:         "tskey-auth-secret-value",
		OS:              "linux",
	})
	if err != nil {
		t.Fatal(err)
	}
	tok := "t7." + base64.RawURLEncoding.EncodeToString(payload)
	line := "curl -fsSL http://trellis-overlord-trellis-test-ov:4443/get/install.sh -o /tmp/trellis-install.sh && echo \"deadbeef  /tmp/trellis-install.sh\" | sha256sum -c - && sudo sh /tmp/trellis-install.sh " + tok

	rawTok, parsed, err := extractJoinArg(line)
	if err != nil {
		t.Fatalf("extractJoinArg: %v", err)
	}
	if rawTok != tok || parsed.OS != "linux" || parsed.RealmID != "r_123" || parsed.Invite != "inv-secret-token" {
		t.Fatalf("unexpected parsed join arg: %+v", parsed)
	}
	redacted := redactInstallLine(line)
	if strings.Contains(redacted, tok) || strings.Contains(redacted, "tskey-auth-secret-value") || strings.Contains(redacted, "inv-secret-token") {
		t.Fatalf("redactInstallLine leaked secret: %s", redacted)
	}
	if !strings.Contains(redacted, "t7.<REDACTED>") {
		t.Fatalf("redactInstallLine missing placeholder: %s", redacted)
	}
	host, port, err := parseGetURLHostPort(parsed.GetURL)
	if err != nil || host != "trellis-overlord-trellis-test-ov" || port != "4443" {
		t.Fatalf("parseGetURLHostPort = (%q, %q, %v)", host, port, err)
	}
}

func TestUnit_StageGetDirCopiesReleaseAndInstallers(t *testing.T) {
	rel := t.TempDir()
	repo := t.TempDir()
	dst := t.TempDir()

	mustWriteFile(t, filepath.Join(rel, "SHA256SUMS"), []byte("abc  trellis_1.0.0_amd64.deb\n"))
	mustWriteFile(t, filepath.Join(rel, "trellis_1.0.0_amd64.deb"), []byte("deb"))
	mustWriteFile(t, filepath.Join(rel, "get", "install.sh"), []byte("#!/bin/sh\necho rel\n"))
	mustWriteFile(t, filepath.Join(repo, "packaging", "get", "install.ps1"), []byte("# ps1\n"))

	if err := stageGetDir(rel, repo, dst); err != nil {
		t.Fatalf("stageGetDir: %v", err)
	}
	for _, f := range []string{"SHA256SUMS", "trellis_1.0.0_amd64.deb", "install.sh", "install.ps1"} {
		if _, err := os.Stat(filepath.Join(dst, f)); err != nil {
			t.Fatalf("missing staged file %s: %v", f, err)
		}
	}
}

func TestUnit_StartManagedCommandErrAndCoordNilHandlers(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	p, err := startManagedCommandErr(exec.Command(exe, "-test.run=^$"))
	if err != nil {
		t.Fatalf("startManagedCommandErr: %v", err)
	}
	if waitErr, exited := p.waitExit(5 * time.Second); !exited || waitErr != nil {
		p.stop()
		t.Fatalf("waitExit = (%v, %v), want (nil, true)", waitErr, exited)
	}

	cs := &coordServer{token: "tok"}
	srv := httptest.NewServer(cs.handler())
	defer srv.Close()

	paths := []string{
		"/v1/stop-overlord",
		"/v1/kill9-overlord",
		"/v1/start-overlord",
		"/v1/node-invite",
		"/v1/node-approve",
		"/v1/node-revoke",
		"/v1/node-scope",
		"/v1/node-list",
		"/v1/send-kind",
		"/v1/send-object",
		"/v1/put-and-send-object",
		"/v1/has-blob",
		"/v1/fleet-status",
		"/v1/ledger",
		"/v1/sub-start",
	}
	for _, path := range paths {
		req, err := http.NewRequest(http.MethodPost, srv.URL+path, strings.NewReader(`{}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer tok")
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatalf("POST %s: %v", path, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("POST %s status=%d, want 400", path, resp.StatusCode)
		}
	}
}

func TestUnit_SummarizeNodeDiagIncludesStatusAndEvents(t *testing.T) {
	st := &fleetd.Status{
		Role:     "minion",
		State:    fleetd.StateQuarantined,
		Link:     "down",
		Orphan:   true,
		Rejected: map[string]uint64{"out_of_scope": 1},
	}
	evs := []api.EventRecord{
		{Seq: 1, Kind: events.KindPeerRejected, Payload: json.RawMessage(`{"reason":"out_of_scope"}`)},
	}
	out := summarizeNodeDiag("s04mn", st, nil, evs, nil)
	for _, want := range []string{"diagnostics[s04mn]", `"orphan":true`, "out_of_scope", "ledger_tail"} {
		if !strings.Contains(out, want) {
			t.Fatalf("diagnostics missing %q:\n%s", want, out)
		}
	}
}
