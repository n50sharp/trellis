//go:build e2e && privileged

// Scenarios 6 to 8 of specs/005-m1-agent-works-unattended/spec.md:
//  6. Fallback: 429 then 5xx -> fallback within one retry, credential cooldown & rotation, both failing stops cleanly.
//  7. Budgets: warning at 80%, 100% call completes, next call E_CAP_REACHED, parked approval still approvable,
//     trellis budget status, clears at next local midnight (test clock) or when owner raises limit.
//  8. Audit: trellis audit export CSV and JSON with actor/type/time filters returns exact S1+S2 records,
//     100,000 synthetic records filter in < 2s.
package e2e005_test

import (
	"bufio"
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

// ---------------------------------------------------------------------------------------------------------
// Scenario 6: Fallback + credential pool cooldown

func (s *e5Suite) testScenario6(t *testing.T) {
	baseSeq := s.lastSeq(t)

	s.anth.setScript(func(format string, r *upstreamRequest, nth int) upstreamReply {
		switch r.Marker {
		case "s6_fb":
			if nth == 1 {
				// First call -> 429 (no Retry-After header -> core sets 60s cooldown on credential a; agent retries in 1s).
				return upstreamReply{
					Status: 429,
					Body:   `{"type":"error","error":{"type":"rate_limit_error","message":"rate limited credential a"}}`,
				}
			}
			// Second call (rotated credential b) -> 529 overloaded -> agent falls back to e5ModelFallback immediately.
			return upstreamReply{
				Status: 529,
				Body:   `{"type":"error","error":{"type":"overloaded_error","message":"provider overloaded"}}`,
			}
		case "s6_both_fail":
			return upstreamReply{
				Status: 404,
				Body:   `{"type":"error","error":{"type":"not_found_error","message":"model not found"}}`,
			}
		}
		return s.defaultScript(format, r, nth)
	})
	s.oai.setScript(func(format string, r *upstreamRequest, nth int) upstreamReply {
		switch r.Marker {
		case "s6_fb":
			return upstreamReply{Text: []string{"answered by fallback after 429 and 529"}}
		case "s6_both_fail":
			return upstreamReply{
				Status: 404,
				Body:   `{"error":{"message":"model not found","type":"not_found_error"}}`,
			}
		}
		return s.defaultScript(format, r, nth)
	})

	// 6a. 429 (credential cooldown + rotation) then 529 (fallback within one retry).
	c := s.mustChatOK(t, "E2E[s6_fb] trigger rotation and fallback")
	if c.text != "answered by fallback after 429 and 529" {
		t.Fatalf("Scenario 6 fallback text = %q", c.text)
	}
	anthReqs := s.anth.byMarker("s6_fb")
	if len(anthReqs) != 2 {
		t.Fatalf("expected 2 anthropic requests for s6_fb (initial 429 + 1 retry), got %d", len(anthReqs))
	}
	if anthReqs[0].Key == "" || anthReqs[1].Key == "" || anthReqs[0].Key == anthReqs[1].Key {
		t.Fatalf("credential pool did not rotate between 429 and retry: key1=%q key2=%q", anthReqs[0].Key, anthReqs[1].Key)
	}
	oaiReqs := s.oai.byMarker("s6_fb")
	if len(oaiReqs) != 1 || oaiReqs[0].Model != e5ModelFallback {
		t.Fatalf("fallback upstream expected 1 request for %s, got %+v", e5ModelFallback, oaiReqs)
	}

	evs := s.ledgerAfter(t, baseSeq)
	var sawCooldown, sawModelFallback bool
	for _, ev := range ofKind(evs, "fallback") {
		p := payloadOf(ev)
		if p["class"] == "rate_limited" && p["credential"] != nil && p["from"] != nil && p["to"] != nil {
			sawCooldown = true
		}
		if p["class"] == "fallback" && p["from"] == e5ModelPrimary && p["to"] == e5ModelFallback {
			sawModelFallback = true
		}
	}
	if !sawCooldown {
		t.Fatalf("missing rate_limited credential cooldown fallback event in ledger")
	}
	if !sawModelFallback {
		t.Fatalf("missing model fallback event (%s -> %s, class=fallback) in ledger", e5ModelPrimary, e5ModelFallback)
	}

	// 6b. Both primary and fallback failing surfaces the error without looping.
	cFail := s.chat(t, "E2E[s6_both_fail] both fail")
	if cFail.run.code != 1 || !strings.Contains(cFail.run.stderr, "E_PROVIDER") {
		t.Fatalf("both-fail expected exit 1 + E_PROVIDER, got code=%d\n%s", cFail.run.code, cFail.run)
	}
	if n := len(s.anth.byMarker("s6_both_fail")); n != 1 {
		t.Fatalf("both-fail primary requests = %d, want 1 (no loop)", n)
	}
	if n := len(s.oai.byMarker("s6_both_fail")); n != 1 {
		t.Fatalf("both-fail fallback requests = %d, want 1 (no loop)", n)
	}
}

// ---------------------------------------------------------------------------------------------------------
// Scenario 7: Budgets

type budgetStatusJSON struct {
	TimeZone string `json:"timezone"`
	Node     struct {
		SpentUSD float64 `json:"spent_usd"`
		LimitUSD float64 `json:"limit_usd"`
		State    string  `json:"state"`
	} `json:"node"`
	Agents []struct {
		AgentID string `json:"agent_id"`
		Day     struct {
			SpentUSD float64 `json:"spent_usd"`
			LimitUSD float64 `json:"limit_usd"`
			State    string  `json:"state"`
		} `json:"day"`
	} `json:"agents"`
}

func (s *e5Suite) budgetStatusJSON(t *testing.T) budgetStatusJSON {
	t.Helper()
	r := s.cli(t, "budget", "status", "--agent", s.agent, "--json")
	if r.code != 0 {
		t.Fatalf("trellis budget status failed:\n%s", r)
	}
	var st budgetStatusJSON
	if err := json.Unmarshal([]byte(strings.TrimSpace(r.stdout)), &st); err != nil {
		t.Fatalf("parse budget status: %v\n%s", err, r)
	}
	return st
}

func (s *e5Suite) testScenario7(t *testing.T) {
	// Ensure primary anthropic credential isn't still cooling down from S6 by resetting/using clean test or
	// waiting? Wait: S6 cooled down both a and b! Let's check: in S6 call 1 cooled a, call 2 cooled b!
	// Wait: if both anthropic.a and anthropic.b are cooling down (60s), Scenario 7 calls will hit E_RATE_LIMITED
	// and fall back to e5-gpt (openai)! Even better: configure s.oai AND s.anth identically for S7 markers,
	// OR set e5-gpt as model for S7, OR handle S7 markers in BOTH anth and oai!
	// Handling S7 markers in BOTH s.anth and s.oai ensures S7 never stalls on S6's 60s credential cooldown.
	s7Script := func(format string, r *upstreamRequest, nth int) upstreamReply {
		switch r.Marker {
		case "s7_warn":
			// 5000 * 3/1e6 + 1800 * 15/1e6 = 0.015 + 0.027 = $0.042 (>80% of +$0.05 headroom)
			return upstreamReply{
				Text:  []string{"warn step complete"},
				Usage: &upstreamUsage{In: 5000, Out: 1800},
			}
		case "s7_over":
			// 2000 * 3/1e6 + 600 * 15/1e6 = 0.006 + 0.009 = $0.015 (crosses 100%, completes)
			return upstreamReply{
				Text:  []string{"over-100 step completed"},
				Usage: &upstreamUsage{In: 2000, Out: 600},
			}
		case "s7_park":
			return upstreamReply{Text: []string{"park probe ok"}}
		case "s7_stopped":
			return upstreamReply{Text: []string{"MUST NOT REACH UPSTREAM"}}
		case "s7_resumed":
			return upstreamReply{Text: []string{"resumed after raise"}}
		}
		return s.defaultScript(format, r, nth)
	}
	s.anth.setScript(s7Script)
	s.oai.setScript(s7Script)

	// Measure current spend and set daily limit = spent + 0.05 USD (a few cents).
	st0 := s.budgetStatusJSON(t)
	var spent0 float64
	if len(st0.Agents) > 0 {
		spent0 = st0.Agents[0].Day.SpentUSD
	}
	limitUSD := math.Round((spent0+0.05)*10000) / 10000
	setR := s.cli(t, "budget", "set", "--agent", s.agent, "--day", fmt.Sprintf("%.4f", limitUSD), "--json")
	if setR.code != 0 {
		t.Fatalf("budget set failed:\n%s", setR)
	}

	baseSeq := s.lastSeq(t)

	// 7a. Call crosses 80% -> warning event in ledger & budget status.
	s.mustChatOK(t, "E2E[s7_warn] cross 80 percent")
	stWarn := s.budgetStatusJSON(t)
	if len(stWarn.Agents) == 0 || stWarn.Agents[0].Day.State != "warning" {
		t.Fatalf("expected budget state warning after 80%% call, got %+v", stWarn)
	}
	var sawWarn bool
	for _, ev := range ofKind(s.ledgerAfter(t, baseSeq), "budget_state") {
		if payloadOf(ev)["state"] == "warning" {
			sawWarn = true
		}
	}
	if !sawWarn {
		t.Fatalf("missing budget_state warning event in ledger")
	}

	// Park an escalation while still under 100%, to verify parked approvals remain approvable once stopped.
	outsideDir := makeTempRoot(t, "trellis-e5-s7-")
	parkFile := filepath.Join(outsideDir, "parked-during-stop.txt")
	s.leftovers.outsidePaths = append(s.leftovers.outsidePaths, parkFile)
	s.writeAgentProbeScript(t)

	s.anth.setScript(func(format string, r *upstreamRequest, nth int) upstreamReply {
		if r.Marker == "s7_park" && r.Step == 0 {
			return upstreamReply{Calls: []upstreamCall{{
				ID: "tc_s7p", Name: "shell", Args: map[string]any{"command": s.probeCommand(t, "escalate_park", parkFile)},
			}}}
		}
		return s7Script(format, r, nth)
	})
	s.oai.setScript(func(format string, r *upstreamRequest, nth int) upstreamReply {
		if r.Marker == "s7_park" && r.Step == 0 {
			return upstreamReply{Calls: []upstreamCall{{
				ID: "tc_s7p", Name: "shell", Args: map[string]any{"command": s.probeCommand(t, "escalate_park", parkFile)},
			}}}
		}
		return s7Script(format, r, nth)
	})
	s.mustChatOK(t, "E2E[s7_park] park escalation")
	var parkResp struct {
		Result struct {
			RequestID string `json:"request_id"`
			State     string `json:"state"`
		} `json:"result"`
	}
	rawPark, err := os.ReadFile(filepath.Join(s.ag.Workspace, "e5-probe-out.json"))
	if err != nil || json.Unmarshal(rawPark, &parkResp) != nil || parkResp.Result.State != "pending" {
		t.Fatalf("failed to park escalation before stop: %v (%s)", err, string(rawPark))
	}

	// 7b. 100% call completes!
	cOver := s.mustChatOK(t, "E2E[s7_over] cross 100 percent")
	if cOver.text != "over-100 step completed" {
		t.Fatalf("100%% call did not complete cleanly: %q", cOver.text)
	}

	// 7c. Next model call is refused with E_CAP_REACHED.
	cStop := s.chat(t, "E2E[s7_stopped] must be refused")
	if cStop.run.code != 1 || (!strings.Contains(cStop.run.stderr, "E_CAP_REACHED") && !strings.Contains(cStop.run.stdout, "E_CAP_REACHED")) {
		t.Fatalf("expected E_CAP_REACHED on call after 100%%, got code=%d\n%s", cStop.run.code, cStop.run)
	}
	if len(s.anth.byMarker("s7_stopped"))+len(s.oai.byMarker("s7_stopped")) != 0 {
		t.Fatalf("stopped call reached upstream!")
	}

	// `trellis budget status` shows spent and limit, and state == stopped.
	stStop := s.budgetStatusJSON(t)
	if len(stStop.Agents) == 0 || stStop.Agents[0].Day.State != "stopped" || stStop.Agents[0].Day.SpentUSD < limitUSD {
		t.Fatalf("budget status after stop unexpected: %+v (limit=%v)", stStop, limitUSD)
	}
	txtStatus := s.cli(t, "budget", "status", "--agent", s.agent)
	if txtStatus.code != 0 || !strings.Contains(txtStatus.stdout, "stopped") || !strings.Contains(txtStatus.stdout, s.agent) {
		t.Fatalf("budget status text unexpected:\n%s", txtStatus)
	}

	// 7d. Parked approval can STILL be approved while stopped.
	if r := s.cli(t, "approvals", "approve", parkResp.Result.RequestID, "--yes", "--json"); r.code != 0 {
		t.Fatalf("approve parked request while budget stopped failed:\n%s", r)
	}
	if b, err := os.ReadFile(parkFile); err != nil || string(b) != "approved-while-stopped\n" {
		t.Fatalf("parked file while stopped = %q (%v)", string(b), err)
	}

	// 7e. Owner raises limit -> stop clears and next call succeeds.
	newLimit := math.Round((stStop.Agents[0].Day.SpentUSD+0.10)*10000) / 10000
	if r := s.cli(t, "budget", "set", "--agent", s.agent, "--day", fmt.Sprintf("%.4f", newLimit), "--json"); r.code != 0 {
		t.Fatalf("budget set raise limit failed:\n%s", r)
	}
	cRes := s.mustChatOK(t, "E2E[s7_resumed] call after raise")
	if cRes.text != "resumed after raise" {
		t.Fatalf("resumed call text = %q", cRes.text)
	}

	// 7f. Clears at next local midnight (test clock against real SQLite ledger + budget.Budget).
	ctx := context.Background()
	tmpDir := makeTempRoot(t, "trellis-e5-clk-")
	w, err := ledger.Open(filepath.Join(tmpDir, "ledger.db"), "n-e5-clk")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	s.clk.Set(time.Date(2026, 11, 21, 23, 59, 50, 0, time.UTC))
	b, err := budget.Open(w, budget.Options{
		Config: budget.Config{Location: time.UTC, Agents: map[string]float64{s.agent: 0.05}},
		Now:    s.clk.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	usagePayload, _ := json.Marshal(map[string]any{
		"provider": "anthropic", "model": e5ModelPrimary, "lane": "main",
		"input": 1000, "output": 1000, "cache_read": 0, "cache_write": 0, "cost": 0.06, "billed": true,
	})
	if _, err := w.Append(ctx, []ledger.Event{{
		Kind: events.KindUsage, AgentID: s.agent, Principal: "agent:" + s.agent,
		TS: s.clk.Now().UTC().Format(time.RFC3339Nano), Sensitivity: ledger.SensitivityInternal, Payload: usagePayload,
	}}); err != nil {
		t.Fatal(err)
	}
	if ref, err := b.Check(ctx, "agent:"+s.agent); err != nil || ref == nil {
		t.Fatalf("expected refusal before midnight, got ref=%+v err=%v", ref, err)
	}
	// Advance test clock past local midnight.
	s.clk.Set(time.Date(2026, 11, 22, 0, 0, 5, 0, time.UTC))
	if ref, err := b.Check(ctx, "agent:"+s.agent); err != nil || ref != nil {
		t.Fatalf("expected budget stop cleared after midnight, got ref=%+v err=%v", ref, err)
	}
}

// ---------------------------------------------------------------------------------------------------------
// Scenario 8: Audit export (CSV & JSON) + 100,000 synthetic records < 2s

func (s *e5Suite) testScenario8(t *testing.T) {
	if s.s12Since == "" || s.s12Until == "" || len(s.s12ExpectedSeqs) == 0 {
		t.Errorf("8a skipped: Scenario 1+2 tracking missing (since=%q until=%q seqs=%d)", s.s12Since, s.s12Until, len(s.s12ExpectedSeqs))
	} else {
		s.testScenario8a(t)
	}

	// 8b. 100,000 synthetic records filter in under 2 seconds via real audit.export / ledger.query.
	benchDir := makeTempRoot(t, "trellis-e5-100k-")
	w, err := ledger.Open(filepath.Join(benchDir, "ledger.db"), "n-e5-100k")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	ctx := context.Background()
	const totalRecords = 100_000
	const batchSize = 10_000
	synthKinds := []string{"tool_call", "tool_result", "user_msg", "assistant_msg", "policy_decision"}
	synthActors := []string{"aux", "agent:alpha", "agent:beta", "agent:gamma", "core"}
	wantMatches := 0
	for base := 0; base < totalRecords; base += batchSize {
		batch := make([]ledger.Event, batchSize)
		for i := 0; i < batchSize; i++ {
			idx := base + i
			kind := synthKinds[idx%len(synthKinds)]
			actor := synthActors[idx%len(synthActors)]
			if idx%2000 == 1234 {
				kind = "escalation"
				actor = "agent:target"
				wantMatches++
			}
			batch[i] = ledger.Event{
				AgentID:     "a-bench",
				SessionID:   fmt.Sprintf("s-%d", idx%20),
				Kind:        kind,
				Principal:   actor,
				Sensitivity: ledger.SensitivityPublic,
				Payload:     []byte(`{"op":"bench","n":1}`),
			}
		}
		if _, err := w.Append(ctx, batch); err != nil {
			t.Fatalf("100k append at %d: %v", base, err)
		}
	}

	benchEP := endpointFor(t, benchDir, "100k")
	ln, err := api.Listen(benchEP)
	if err != nil {
		t.Fatalf("api.Listen 100k: %v", err)
	}
	defer ln.Close()
	srv := &api.Server{Ledger: w, NodeID: "n-e5-100k", Role: "minion", CoreVersion: "test", Principal: func(api.Peer) (string, error) { return "admin", nil }}
	srvCtx, cancelSrv := context.WithCancel(ctx)
	defer cancelSrv()
	go func() { _ = srv.Serve(srvCtx, ln) }()

	// Warm index / first query? No: measure cold/direct audit.export over the socket!
	start := time.Now()
	rawExport, err := callJSONRPC(benchEP, &struct {
		Method string
		Params any
	}{Method: "core.hello", Params: map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}}},
		"audit.export", map[string]any{"format": "json", "actor": "agent:target", "types": []string{"escalation"}})
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("100k audit.export failed: %v", err)
	}
	var expRes api.AuditExportResult
	if err := json.Unmarshal(rawExport, &expRes); err != nil {
		t.Fatalf("unmarshal 100k export: %v", err)
	}
	if expRes.Count != wantMatches {
		t.Fatalf("100k audit.export matched %d, want %d", expRes.Count, wantMatches)
	}
	if elapsed >= 2*time.Second {
		t.Fatalf("100k audit.export filter took %v, want < 2s", elapsed)
	}
	t.Logf("100k audit.export filter(actor+type): %v (matched %d/%d)", elapsed, expRes.Count, totalRecords)
}

func (s *e5Suite) testScenario8a(t *testing.T) {
	t.Helper()
	kinds := "escalation,approval_requested,approval_decided,approval_expired,grant_used"
	outDir := makeTempRoot(t, "trellis-e5-s8-")
	jsonOut := filepath.Join(outDir, "audit-s12.jsonl")
	csvOut := filepath.Join(outDir, "audit-s12.csv")

	rJSON := s.cli(t, "audit", "export", "--format", "json",
		"--since", s.s12Since, "--until", s.s12Until,
		"--kind", kinds, "--out", jsonOut, "--json")
	if rJSON.code != 0 {
		t.Fatalf("audit export json failed:\n%s", rJSON)
	}
	rCSV := s.cli(t, "audit", "export", "--format", "csv",
		"--since", s.s12Since, "--until", s.s12Until,
		"--kind", kinds, "--out", csvOut, "--json")
	if rCSV.code != 0 {
		t.Fatalf("audit export csv failed:\n%s", rCSV)
	}

	// Verify JSON export seqs match exact Scenario 1+2 records and nothing outside the filter.
	rawJSON, err := os.ReadFile(jsonOut)
	if err != nil {
		t.Fatal(err)
	}
	var gotJSONSeqs []int64
	allowedKinds := map[string]bool{
		"escalation": true, "approval_requested": true, "approval_decided": true, "approval_expired": true, "grant_used": true,
	}
	sc := bufio.NewScanner(strings.NewReader(string(rawJSON)))
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var row api.AuditExportRow
		if err := json.Unmarshal([]byte(line), &row); err != nil {
			t.Fatalf("bad jsonl row %q: %v", line, err)
		}
		if !allowedKinds[row.Kind] {
			t.Fatalf("audit export json returned unexpected kind %q", row.Kind)
		}
		gotJSONSeqs = append(gotJSONSeqs, row.Seq)
	}
	if !reflect.DeepEqual(gotJSONSeqs, s.s12ExpectedSeqs) {
		t.Fatalf("audit export json seqs = %v, want %v", gotJSONSeqs, s.s12ExpectedSeqs)
	}

	// Verify CSV export seqs match exact Scenario 1+2 records.
	fCSV, err := os.Open(csvOut)
	if err != nil {
		t.Fatal(err)
	}
	defer fCSV.Close()
	csvRows, err := csv.NewReader(fCSV).ReadAll()
	if err != nil {
		t.Fatalf("parse csv: %v", err)
	}
	if len(csvRows) < 2 {
		t.Fatalf("csv has %d rows, want header + records", len(csvRows))
	}
	var gotCSVSeqs []int64
	for _, r := range csvRows[1:] {
		var seq int64
		if _, err := fmt.Sscan(r[0], &seq); err != nil {
			t.Fatalf("csv bad seq %q: %v", r[0], err)
		}
		if !allowedKinds[r[2]] {
			t.Fatalf("audit export csv unexpected kind %q", r[2])
		}
		gotCSVSeqs = append(gotCSVSeqs, seq)
	}
	if !reflect.DeepEqual(gotCSVSeqs, s.s12ExpectedSeqs) {
		t.Fatalf("audit export csv seqs = %v, want %v", gotCSVSeqs, s.s12ExpectedSeqs)
	}

	// Also verify actor filter narrows to only that actor (e.g. actor="core" -> only grant_used/core escalation/approval_expired).
	actorOut := filepath.Join(outDir, "audit-actor.jsonl")
	rAct := s.cli(t, "audit", "export", "--format", "json",
		"--since", s.s12Since, "--until", s.s12Until,
		"--kind", kinds, "--actor", "core", "--out", actorOut, "--json")
	if rAct.code != 0 {
		t.Fatalf("audit export actor filter failed:\n%s", rAct)
	}
	rawAct, _ := os.ReadFile(actorOut)
	var actorCount int
	for _, line := range strings.Split(strings.TrimSpace(string(rawAct)), "\n") {
		if line == "" {
			continue
		}
		var row api.AuditExportRow
		if err := json.Unmarshal([]byte(line), &row); err != nil {
			t.Fatal(err)
		}
		if row.Actor != "core" {
			t.Fatalf("actor filter returned actor=%q, want core", row.Actor)
		}
		actorCount++
	}
	if actorCount == 0 || actorCount >= len(s.s12ExpectedSeqs) {
		t.Fatalf("actor filter count=%d, expected non-zero strict subset of %d", actorCount, len(s.s12ExpectedSeqs))
	}
}
