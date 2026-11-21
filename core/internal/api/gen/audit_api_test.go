// Integration tests for ledger.query and audit.export over the real core.v1 JSON-RPC server
// (T042, E22-S02, docs/spec/05-design.md section 2.2).
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

var auditTestPipeSeq atomic.Uint64

type rpcResp struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *struct {
		Code    int        `json:"code"`
		Message string     `json:"message"`
		Data    errs.Error `json:"data"`
	} `json:"error,omitempty"`
}

func auditTestEndpoint(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		return fmt.Sprintf(`\\.\pipe\trellis-test-audit-api-%d-%d`, os.Getpid(), auditTestPipeSeq.Add(1))
	}
	dir, err := os.MkdirTemp("/tmp", "tr-aud-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return filepath.Join(dir, "core.sock")
}

func dialAuditEndpoint(t *testing.T, ep string) io.ReadWriteCloser {
	t.Helper()
	if runtime.GOOS == "windows" {
		deadline := time.Now().Add(5 * time.Second)
		for {
			f, err := os.OpenFile(ep, os.O_RDWR, 0)
			if err == nil {
				return f
			}
			if os.IsNotExist(err) || time.Now().After(deadline) {
				t.Fatalf("open pipe %s: %v", ep, err)
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	conn, err := net.DialTimeout("unix", ep, 2*time.Second)
	if err != nil {
		t.Fatalf("dial unix %s: %v", ep, err)
	}
	return conn
}

func sendAuditRPC(t *testing.T, conn io.ReadWriter, r *bufio.Reader, id int, method string, params any) rpcResp {
	t.Helper()
	req := map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
	}
	if params != nil {
		req["params"] = params
	}
	b, err := json.Marshal(req)
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}
	b = append(b, '\n')
	if _, err := conn.Write(b); err != nil {
		t.Fatalf("write request: %v", err)
	}
	line, err := r.ReadBytes('\n')
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	var out rpcResp
	if err := json.Unmarshal(line, &out); err != nil {
		t.Fatalf("unmarshal response %q: %v", string(line), err)
	}
	return out
}

func startAuditTestServer(t *testing.T, secret string) (string, *ledger.Writer, *blob.Store, *atomic.Value) {
	t.Helper()
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-audit-api")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	bs, err := blob.New(filepath.Join(dir, "blobs"))
	if err != nil {
		_ = w.Close()
		t.Fatalf("blob.New: %v", err)
	}

	var principal atomic.Value
	principal.Store("admin")

	srv := &api.Server{
		Ledger: w,
		Blobs:  bs,
		NodeID: "n-audit-api",
		Role:   "minion",
		Principal: func(api.Peer) (string, error) {
			return principal.Load().(string), nil
		},
		Redact: func(in []byte) []byte {
			if secret == "" {
				return in
			}
			return bytes.ReplaceAll(in, []byte(secret), []byte("[redacted:api_key]"))
		},
	}

	ep := auditTestEndpoint(t)
	ln, err := api.Listen(ep)
	if err != nil {
		_ = w.Close()
		t.Fatalf("api.Listen: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- srv.Serve(ctx, ln)
	}()
	t.Cleanup(func() {
		cancel()
		_ = ln.Close()
		<-done
		_ = w.Close()
	})
	return ep, w, bs, &principal
}

func TestLedgerQueryAndAuditExport(t *testing.T) {
	const testSecret = "sk-secret-token-987654"
	ep, w, bs, principal := startAuditTestServer(t, testSecret)
	ctx := context.Background()

	rec, err := audit.NewRecorder(w, audit.WithPermitSampleN(1))
	if err != nil {
		t.Fatalf("audit.NewRecorder: %v", err)
	}

	// Seed mixed events: audit records + plain agent events + secret-bearing payload.
	_, err = rec.Escalation(ctx, audit.Meta{
		Actor:     "agent:coder",
		OSUser:    "trellis-a-coder",
		PID:       4201,
		Exe:       "/usr/bin/trellis-agent",
		AgentID:   "a-coder",
		SessionID: "s-100",
	}, audit.Escalation{
		EscalationID:  "esc-1",
		Op:            "fs.write_outside",
		Digest:        "sha256:1111111111111111111111111111111111111111111111111111111111111111",
		Justification: "write config with key " + testSecret,
		State:         "pending",
	})
	if err != nil {
		t.Fatalf("rec.Escalation: %v", err)
	}

	_, err = rec.ApprovalDecided(ctx, audit.Meta{
		Actor:     "admin",
		OSUser:    "root",
		PID:       100,
		Exe:       "/usr/bin/trellis",
		GrantID:   "grant-1",
		AgentID:   "a-coder",
		SessionID: "s-100",
	}, audit.Approval{
		RequestID: "req-1",
		Digest:    "sha256:1111111111111111111111111111111111111111111111111111111111111111",
		Risk:      "high",
		Approver:  "admin",
		Reason:    "approved for test",
	})
	if err != nil {
		t.Fatalf("rec.ApprovalDecided: %v", err)
	}

	time.Sleep(15 * time.Millisecond)

	rOther, err := w.Append(ctx, []ledger.Event{
		{
			AgentID:     "other",
			SessionID:   "s-200",
			Kind:        "tool_call",
			Principal:   "agent:other",
			Sensitivity: ledger.SensitivityPublic,
			Payload:     []byte(`{"tool":"web.fetch","token":"` + testSecret + `"}`),
		},
		{
			AgentID:     "coder",
			SessionID:   "s-101",
			Kind:        "user_msg",
			Principal:   "aux",
			Sensitivity: ledger.SensitivitySecret,
			KeyID:       "k-sess-1",
			Payload:     []byte("encrypted-ciphertext-bytes"),
		},
	})
	if err != nil {
		t.Fatalf("w.Append: %v", err)
	}

	conn := dialAuditEndpoint(t, ep)
	defer conn.Close()
	r := bufio.NewReader(conn)
	id := 0
	nextID := func() int { id++; return id }

	// 1. Permission checks on ledger.query.
	principal.Store("plugin:slack@node")
	resp := sendAuditRPC(t, conn, r, nextID(), "ledger.query", map[string]any{})
	if resp.Error == nil || resp.Error.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("plugin ledger.query: got %+v, want E_FORBIDDEN", resp.Error)
	}

	principal.Store("agent:coder")
	resp = sendAuditRPC(t, conn, r, nextID(), "ledger.query", map[string]any{"agent_id": "other"})
	if resp.Error == nil || resp.Error.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("agent:coder querying other: got %+v, want E_FORBIDDEN", resp.Error)
	}

	// Agent querying without agent_id sees only its own events.
	resp = sendAuditRPC(t, conn, r, nextID(), "ledger.query", map[string]any{})
	if resp.Error != nil {
		t.Fatalf("agent:coder self query: %+v", resp.Error)
	}
	var qRes api.LedgerQueryResult
	if err := json.Unmarshal(resp.Result, &qRes); err != nil {
		t.Fatalf("unmarshal query result: %v", err)
	}
	// Events 1 (principal agent:coder) and 4 (agent_id coder) belong to coder; event 2 has agent_id a-coder, event 3 is other.
	if len(qRes.Events) != 2 || qRes.Events[0].Seq != 1 || qRes.Events[1].Seq != 4 {
		t.Fatalf("agent:coder self query got %d events (%+v), want seqs [1, 4]", len(qRes.Events), qRes.Events)
	}
	if strings.Contains(string(qRes.Events[0].Payload), testSecret) || !strings.Contains(string(qRes.Events[0].Payload), "[redacted:api_key]") {
		t.Fatalf("ledger.query did not redact secret: %s", string(qRes.Events[0].Payload))
	}

	// 2. Aux query with types + paging.
	principal.Store("aux")
	resp = sendAuditRPC(t, conn, r, nextID(), "ledger.query", map[string]any{
		"types": []string{"escalation", "approval_decided", "tool_call"},
		"limit": 2,
	})
	if resp.Error != nil {
		t.Fatalf("aux query page 1: %+v", resp.Error)
	}
	if err := json.Unmarshal(resp.Result, &qRes); err != nil {
		t.Fatalf("unmarshal page 1: %v", err)
	}
	if len(qRes.Events) != 2 || !qRes.HasMore || qRes.NextAfterSeq != 2 {
		t.Fatalf("aux query page 1 = %+v, want 2 events HasMore=true NextAfterSeq=2", qRes)
	}
	resp = sendAuditRPC(t, conn, r, nextID(), "ledger.query", map[string]any{
		"types":     []string{"escalation", "approval_decided", "tool_call"},
		"after_seq": qRes.NextAfterSeq,
		"limit":     2,
	})
	if resp.Error != nil {
		t.Fatalf("aux query page 2: %+v", resp.Error)
	}
	if err := json.Unmarshal(resp.Result, &qRes); err != nil {
		t.Fatalf("unmarshal page 2: %v", err)
	}
	if len(qRes.Events) != 1 || qRes.HasMore || qRes.Events[0].Seq != 3 {
		t.Fatalf("aux query page 2 = %+v, want 1 event seq 3 HasMore=false", qRes)
	}

	// 3. Invalid params return E_BAD_REQUEST.
	resp = sendAuditRPC(t, conn, r, nextID(), "ledger.query", map[string]any{"since": "not-a-time"})
	if resp.Error == nil || resp.Error.Data.Code != errs.E_BAD_REQUEST {
		t.Fatalf("bad since: got %+v, want E_BAD_REQUEST", resp.Error)
	}

	// 4. audit.export permission check (admin only).
	for _, p := range []string{"aux", "agent:coder", "plugin:slack@node"} {
		principal.Store(p)
		resp = sendAuditRPC(t, conn, r, nextID(), "audit.export", map[string]any{"format": "csv"})
		if resp.Error == nil || resp.Error.Data.Code != errs.E_FORBIDDEN {
			t.Fatalf("%s calling audit.export: got %+v, want E_FORBIDDEN", p, resp.Error)
		}
	}

	// 5. Admin audit.export CSV with filters + redaction + blob check.
	principal.Store("admin")
	resp = sendAuditRPC(t, conn, r, nextID(), "audit.export", map[string]any{
		"format": "csv",
		"types":  []string{"escalation", "approval_decided", "tool_call"},
		"until":  rOther[0].TS,
	})
	if resp.Error != nil {
		t.Fatalf("admin audit.export csv: %+v", resp.Error)
	}
	var expRes api.AuditExportResult
	if err := json.Unmarshal(resp.Result, &expRes); err != nil {
		t.Fatalf("unmarshal AuditExportResult: %v", err)
	}
	if expRes.Format != "csv" || expRes.Count != 3 || expRes.BlobRef == "" || expRes.Data == "" {
		t.Fatalf("unexpected AuditExportResult: %+v", expRes)
	}
	if strings.Contains(expRes.Data, testSecret) {
		t.Fatalf("CSV export leaked secret: %s", expRes.Data)
	}

	rc, err := bs.Get(blob.Hash(expRes.BlobRef))
	if err != nil {
		t.Fatalf("bs.Get(%s): %v", expRes.BlobRef, err)
	}
	blobBytes, err := io.ReadAll(rc)
	_ = rc.Close()
	if err != nil {
		t.Fatalf("read blob: %v", err)
	}
	if string(blobBytes) != expRes.Data {
		t.Fatalf("blob content mismatch vs inline data")
	}

	csvRows, err := csv.NewReader(strings.NewReader(expRes.Data)).ReadAll()
	if err != nil {
		t.Fatalf("parse CSV: %v", err)
	}
	if len(csvRows) != 4 {
		t.Fatalf("CSV row count = %d, want 4 (header + 3 rows)", len(csvRows))
	}
	wantHeader := []string{"seq", "ts", "kind", "actor", "os_user", "agent_id", "session_id", "digest", "summary"}
	for i, col := range wantHeader {
		if csvRows[0][i] != col {
			t.Fatalf("CSV header[%d] = %q, want %q", i, csvRows[0][i], col)
		}
	}
	if csvRows[1][2] != "escalation" || csvRows[1][3] != "agent:coder" || csvRows[1][4] != "trellis-a-coder" || csvRows[1][5] != "a-coder" || csvRows[1][6] != "s-100" {
		t.Fatalf("CSV row 1 unexpected: %v", csvRows[1])
	}
	if !strings.HasPrefix(csvRows[1][7], "sha256:") {
		t.Fatalf("CSV row 1 digest = %q, want sha256:...", csvRows[1][7])
	}

	// 6. Admin audit.export JSON lines with redaction + encrypted payload handling.
	resp = sendAuditRPC(t, conn, r, nextID(), "audit.export", map[string]any{
		"format": "json",
	})
	if resp.Error != nil {
		t.Fatalf("admin audit.export json: %+v", resp.Error)
	}
	if err := json.Unmarshal(resp.Result, &expRes); err != nil {
		t.Fatalf("unmarshal json AuditExportResult: %v", err)
	}
	if expRes.Format != "json" || expRes.Count != 4 {
		t.Fatalf("json export format=%q count=%d, want json/4", expRes.Format, expRes.Count)
	}
	if strings.Contains(expRes.Data, testSecret) || !strings.Contains(expRes.Data, "[redacted:api_key]") {
		t.Fatalf("JSON export secret redaction failed: %s", expRes.Data)
	}
	lines := strings.Split(strings.TrimSpace(expRes.Data), "\n")
	if len(lines) != 4 {
		t.Fatalf("JSONL lines = %d, want 4", len(lines))
	}
	for i, ln := range lines {
		var row api.AuditExportRow
		if err := json.Unmarshal([]byte(ln), &row); err != nil {
			t.Fatalf("JSONL line %d invalid JSON %q: %v", i, ln, err)
		}
		if row.Seq != int64(i+1) {
			t.Fatalf("JSONL line %d seq = %d, want %d", i, row.Seq, i+1)
		}
		if i < 3 && len(row.Payload) == 0 {
			t.Fatalf("JSONL line %d missing payload", i)
		}
		if i == 3 && strings.Contains(ln, "encrypted-ciphertext-bytes") {
			t.Fatalf("JSONL line 3 exposed raw encrypted ciphertext: %s", ln)
		}
	}

	// 7. Invalid format returns E_BAD_REQUEST.
	resp = sendAuditRPC(t, conn, r, nextID(), "audit.export", map[string]any{"format": "xml"})
	if resp.Error == nil || resp.Error.Data.Code != errs.E_BAD_REQUEST {
		t.Fatalf("invalid format: got %+v, want E_BAD_REQUEST", resp.Error)
	}
}
