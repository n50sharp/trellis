//go:build e2e && privileged

// Scenarios 1 to 4 of specs/008-app-control-slice/spec.md ("Scenarios"):
//   - TestS01_OpenIsolated: pane_open <10s, agent OS user + cgroup, no listening sockets in ss -ltnp, per-app profile/cookie isolation
//   - TestS02_EgressByPolicy: shop host allowed, other host refused with host+port ledgered (no path/query), 5 metadata spellings refused
//   - TestS03_Drive: search + open order via refs, pane_action tier=ax step=1..N before_hash/after_hash blobs, stale_ref after nav, <=15k snapshot
//   - TestS04_WatchLive: /canvas/<node>/<pane>/stream >=8 fps target (>=5 gate) & <=500 ms age target (<=1000 ms gate), docs/e2e008-linux.txt, overlay event_id, stops 20s after close
package e2e008_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/pane"
)

func TestS01_OpenIsolated(t *testing.T) {
	rig := setupE8Rig(t)

	var paneA, paneB, lastToolA string
	rig.upstream.SetScript(func(req *upstreamRequest, nth int) upstreamReply {
		switch req.Marker {
		case "s01-open-a":
			if n := len(req.ToolResults); n > 0 {
				lastToolA = req.ToolResults[n-1]
			}
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-open-a", Name: "pane_open", Args: map[string]any{"url": rig.appOriginA + "/"},
				}}}
			}
			paneA = extractPaneID(req.AllText)
			return upstreamReply{Text: []string{"opened A: " + paneA}}
		case "s01-open-b":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-open-b", Name: "pane_open", Args: map[string]any{"url": rig.appOriginB + "/"},
				}}}
			}
			paneB = extractPaneID(req.AllText)
			return upstreamReply{Text: []string{"opened B: " + paneB}}
		default:
			return upstreamReply{Text: []string{"ok"}}
		}
	})

	start := time.Now()
	rig.chat(t, "", "E8[s01-open-a] open shop A")
	if paneA == "" {
		t.Fatalf("s01-open-a did not return a pane_id; tool result: %q\nminion diag:\n%s", lastToolA, rig.mn.Diag())
	}

	// Within 10 s: pane_opened in minion ledger.
	waitUntil(t, 10*time.Second, "pane_opened in minion ledger within 10s", func() bool {
		for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneOpened) {
			p := payloadOf(ev)
			if p["pane_id"] == paneA && p["agent_id"] == rig.agent && p["app"] == rig.appOriginA {
				return true
			}
		}
		return false
	})
	if elapsed := time.Since(start); elapsed > 20*time.Second {
		t.Logf("note: s01 open elapsed %s", elapsed)
	}

	// Chromium processes run as trellis-a-<agent> inside the agent's cgroup and own no listening socket.
	osUser := "trellis-a-" + rig.agent
	// NOTE: ps renders the USER column in a legacy ~8-char width, so long
	// usernames (e.g. "trellis-a-shopper") are truncated and shown as
	// "trellis+".  Widen the user field (user:32) so the real username is
	// compared against, instead of the truncated display.
	psOut := strings.TrimSpace(rig.mn.MustExec(t, "sh", "-c", "ps -eo 'user:32,pid,comm=' | grep chrome-headless || true"))
	if psOut == "" {
		t.Fatalf("no chrome-headless-shell processes running on minion")
	}
	var chromePIDs []string
	for _, line := range strings.Split(psOut, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 3 {
			continue
		}
		if fields[0] != osUser {
			t.Fatalf("chromium process %s running as %q, want %q", fields[1], fields[0], osUser)
		}
		chromePIDs = append(chromePIDs, fields[1])
		cg := rig.mn.MustExec(t, "cat", "/proc/"+fields[1]+"/cgroup")
		if !strings.Contains(cg, rig.agent) && !strings.Contains(cg, "trellis-agents") {
			t.Fatalf("chromium pid %s cgroup %q does not name agent %q or trellis-agents", fields[1], cg, rig.agent)
		}
	}

	ssOut := rig.mn.MustExec(t, "ss", "-ltnp")
	for _, line := range strings.Split(ssOut, "\n") {
		if strings.Contains(line, "chrome") || strings.Contains(line, osUser) {
			t.Fatalf("chromium owns listening socket in ss -ltnp:\n%s", ssOut)
		}
		for _, pid := range chromePIDs {
			if strings.Contains(line, "pid="+pid+",") || strings.Contains(line, "pid="+pid+")") {
				t.Fatalf("chromium pid %s owns listening socket in ss -ltnp:\n%s", pid, ssOut)
			}
		}
	}

	// Profile dir is <agent home>/panes/<app-slug>/.
	agentHome := filepath.Join("/var/lib/trellis/agents", rig.agent)
	slugA := pane.Slug(rig.appOriginA)
	rig.mn.MustExec(t, "test", "-d", filepath.Join(agentHome, "panes", slugA))

	// Open second app and verify separate profile + cookie isolation via recorder logs.
	rig.chat(t, "", "E8[s01-open-b] open shop B")
	if paneB == "" || paneB == paneA {
		t.Fatalf("expected distinct paneB, got %q (paneA=%q)", paneB, paneA)
	}
	slugB := pane.Slug(rig.appOriginB)
	if slugB == slugA {
		t.Fatalf("expected distinct slugs for %s and %s", rig.appOriginA, rig.appOriginB)
	}
	rig.mn.MustExec(t, "test", "-d", filepath.Join(agentHome, "panes", slugB))

	recsA := readShopRecorderLog(t, rig.app, e8ShopLogA)
	recsB := readShopRecorderLog(t, rig.app, e8ShopLogB)
	if len(recsA) == 0 || !recsA[0].CookieSet {
		t.Fatalf("shop A did not set initial cookie: %+v", recsA)
	}
	if len(recsB) == 0 || !recsB[0].CookieSet {
		t.Fatalf("shop B saw App A's cookie (cookie_set=false on first request): %+v", recsB)
	}
	_ = user.Lookup
}

func TestS02_EgressByPolicy(t *testing.T) {
	rig := setupE8Rig(t)

	var paneID string
	var results []string
	var mu sync.Mutex
	rig.upstream.SetScript(func(req *upstreamRequest, nth int) upstreamReply {
		switch req.Marker {
		case "s02-egress":
			switch nth {
			case 1:
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-open", Name: "pane_open", Args: map[string]any{"url": rig.appOriginA + "/"},
				}}}
			case 2:
				paneID = extractPaneID(req.AllText)
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-other", Name: "pane_act",
					Args: map[string]any{"pane_id": paneID, "kind": "navigate", "url": "http://blocked.invalid:8443/secret/path?token=leaked-query"},
				}}}
			case 3, 4, 5, 6, 7:
				mu.Lock()
				if len(req.ToolResults) > 0 {
					results = append(results, req.ToolResults[len(req.ToolResults)-1])
				}
				mu.Unlock()
				spellings := []string{
					"http://169.254.169.254/latest/meta-data/",
					"http://0xa9fea9fe/latest/meta-data/",
					"http://0251.0376.0251.0376/latest/meta-data/",
					"http://[::ffff:169.254.169.254]/latest/meta-data/",
					"http://metadata.google.internal/computeMetadata/v1/",
				}
				target := spellings[nth-3]
				return upstreamReply{Calls: []upstreamCall{{
					ID: fmt.Sprintf("tc-meta-%d", nth), Name: "pane_act",
					Args: map[string]any{"pane_id": paneID, "kind": "navigate", "url": target},
				}}}
			default:
				mu.Lock()
				if len(req.ToolResults) > 0 {
					results = append(results, req.ToolResults[len(req.ToolResults)-1])
				}
				mu.Unlock()
				return upstreamReply{Text: []string{"egress checks done"}}
			}
		default:
			return upstreamReply{Text: []string{"ok"}}
		}
	})

	rig.chat(t, "", "E8[s02-egress] test egress policy")

	// Shop host succeeded.
	recsA := readShopRecorderLog(t, rig.app, e8ShopLogA)
	if len(recsA) == 0 {
		t.Fatal("shop app received no request")
	}

	// Any other website is allowed now (owner 2026-11-24: no approved-site list); any decision ledgered for it
	// carries host and port only, never path or query.
	var foundBlocked bool
	for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPolicyDecision) {
		raw := string(ev.Payload)
		if strings.Contains(raw, "/secret/path") || strings.Contains(raw, "leaked-query") {
			t.Fatalf("policy_decision leaked path or query: %s", raw)
		}
		p := payloadOf(ev)
		if p["action"] == "net.request" && strings.Contains(raw, "blocked.invalid") && strings.Contains(raw, "8443") {
			dec := stringVal(p["decision"])
			if dec == "ask" || dec == "forbid" {
				foundBlocked = true
			}
		}
	}
	// Permits are sampled into the ledger (audit shouldRecordPermit), so only a refusal is asserted on.
	if foundBlocked {
		t.Fatal("policy refused blocked.invalid:8443; any website should be allowed")
	}

	// All 5 metadata spellings refused before any connect.
	if len(results) < 6 {
		t.Fatalf("expected 6 tool results (other + 5 metadata spellings), got %d", len(results))
	}
	for i := 1; i <= 5; i++ {
		if !strings.Contains(results[i], "url_blocked") && !strings.Contains(strings.ToLower(results[i]), "blocked") {
			t.Fatalf("metadata spelling #%d was not refused before connect: %s", i, results[i])
		}
	}
}

func TestS03_Drive(t *testing.T) {
	rig := setupE8Rig(t)

	var paneID, staleSearchRef string
	var snapshots []string
	var staleErrText string

	rig.upstream.SetScript(func(req *upstreamRequest, nth int) upstreamReply {
		if req.Marker != "s03-drive" {
			return upstreamReply{Text: []string{"ok"}}
		}
		if len(req.ToolResults) > 0 {
			snapshots = append(snapshots, req.ToolResults[len(req.ToolResults)-1])
		}
		switch nth {
		case 1:
			return upstreamReply{Calls: []upstreamCall{{
				ID: "tc-1", Name: "pane_open", Args: map[string]any{"url": rig.appOriginA + "/"},
			}}}
		case 2:
			paneID = extractPaneID(req.AllText)
			staleSearchRef = extractSnapshotRef(req.AllText, "searchbox", "Search")
			if staleSearchRef == "" {
				staleSearchRef = extractSnapshotRef(req.AllText, "textbox", "Search")
			}
			return upstreamReply{Calls: []upstreamCall{{
				ID: "tc-2", Name: "pane_act",
				Args: map[string]any{"pane_id": paneID, "kind": "type", "ref": staleSearchRef, "text": "1001", "intent": "Search for order 1001"},
			}}}
		case 3:
			last := req.ToolResults[len(req.ToolResults)-1]
			orderRef := extractSnapshotRef(last, "link", "1001")
			return upstreamReply{Calls: []upstreamCall{{
				ID: "tc-3", Name: "pane_act",
				Args: map[string]any{"pane_id": paneID, "kind": "click", "ref": orderRef, "intent": "Open order 1001"},
			}}}
		case 4:
			// Use the pre-navigation search ref: must fail with stale_ref.
			return upstreamReply{Calls: []upstreamCall{{
				ID: "tc-4", Name: "pane_act",
				Args: map[string]any{"pane_id": paneID, "kind": "click", "ref": staleSearchRef, "intent": "Click stale ref"},
			}}}
		default:
			if len(req.ToolResults) > 0 {
				staleErrText = req.ToolResults[len(req.ToolResults)-1]
			}
			return upstreamReply{Text: []string{"drive done"}}
		}
	})

	rig.chat(t, "", "E8[s03-drive] search and open order 1001")

	if !strings.Contains(staleErrText, "stale_ref") {
		t.Fatalf("expected stale_ref error after navigation, got: %s", staleErrText)
	}
	for i, s := range snapshots {
		if len(s) > 15000+512 { // tool wrapper adds short header line around the <=15k snapshot
			if idx := strings.Index(s, "<untrusted"); idx >= 0 && len(s[idx:]) > 15000 {
				t.Fatalf("snapshot #%d exceeds 15k chars (%d)", i+1, len(s[idx:]))
			}
		}
	}

	// Verify pane_action steps 1..N with tier:ax, actor:agent, summary, before_hash, after_hash as real blobs.
	var stepUpdates []map[string]any
	for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
		p := payloadOf(ev)
		if p["pane_id"] != paneID || p["update_of"] == nil || p["update_of"] == "" {
			continue
		}
		if p["result"] == "ok" {
			stepUpdates = append(stepUpdates, p)
		}
	}
	if len(stepUpdates) < 2 {
		t.Fatalf("expected >= 2 completed pane_action steps, got %d", len(stepUpdates))
	}
	for idx, p := range stepUpdates {
		if p["tier"] != "ax" || p["actor"] != "agent" || stringVal(p["summary"]) == "" {
			t.Fatalf("pane_action missing tier/actor/summary: %+v", p)
		}
		if intVal(p["step"]) != idx+1 {
			t.Fatalf("pane_action step = %v, want %d", p["step"], idx+1)
		}
		for _, hk := range []string{"before_hash", "after_hash"} {
			ref := stringVal(p[hk])
			if !strings.HasPrefix(ref, "sha256:") {
				t.Fatalf("pane_action missing %s: %+v", hk, p)
			}
			raw := rig.mnCallAdmin(t, "blob.get", map[string]any{"ref": ref})
			var br struct {
				Size int `json:"size"`
			}
			if json.Unmarshal(raw, &br) != nil || br.Size == 0 {
				t.Fatalf("blob.get(%s) invalid: %s", ref, string(raw))
			}
		}
	}
}

func TestS04_WatchLive(t *testing.T) {
	rig := setupE8Rig(t)

	var paneID string
	rig.upstream.SetScript(func(req *upstreamRequest, nth int) upstreamReply {
		switch req.Marker {
		case "s04-open":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-open", Name: "pane_open", Args: map[string]any{"url": rig.appOriginA + "/"},
				}}}
			}
			paneID = extractPaneID(req.AllText)
			return upstreamReply{Text: []string{"opened " + paneID}}
		case "s04-act":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-snap", Name: "pane_snapshot", Args: map[string]any{"pane_id": paneID},
				}}}
			}
			if nth == 2 {
				ref := extractSnapshotRef(req.AllText, "searchbox", "Search")
				if ref == "" {
					ref = extractSnapshotRef(req.AllText, "textbox", "Search")
				}
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-type", Name: "pane_act",
					Args: map[string]any{"pane_id": paneID, "kind": "type", "ref": ref, "text": "1002", "intent": "Search 1002"},
				}}}
			}
			return upstreamReply{Text: []string{"typed"}}
		default:
			return upstreamReply{Text: []string{"ok"}}
		}
	})

	sid, _ := rig.chat(t, "", "E8[s04-open] open animated shop")

	streamCtx, streamCancel := context.WithCancel(context.Background())
	resp, sr := rig.openCanvasStream(t, streamCtx, paneID)

	var (
		mu             sync.Mutex
		frameTimes     []time.Time
		frameAgesMS    []float64
		overlayEventID string
	)
	streamDone := make(chan error, 1)
	go func() {
		for {
			item, err := sr.Next()
			if err != nil {
				streamDone <- err
				return
			}
			kind := stringVal(item.Header["kind"])
			switch kind {
			case "live.frame":
				mu.Lock()
				frameTimes = append(frameTimes, item.ReceivedAt)
				if tsStr := stringVal(item.Header["ts"]); tsStr != "" {
					if capTS, perr := time.Parse(time.RFC3339Nano, tsStr); perr == nil {
						age := item.ReceivedAt.Sub(capTS).Seconds() * 1000.0
						if age < 0 {
							age = 0
						}
						frameAgesMS = append(frameAgesMS, age)
					}
				}
				mu.Unlock()
			case "live.overlay":
				if ov, ok := item.Header["overlay"].(map[string]any); ok {
					if ov["item"] == "action" {
						if eid := stringVal(ov["event_id"]); eid != "" {
							mu.Lock()
							overlayEventID = eid
							mu.Unlock()
						}
					}
				}
			}
		}
	}()

	// Trigger one action ~4 s into the stream so we verify overlay action event_id matches ledger.
	time.Sleep(4 * time.Second)
	rig.chat(t, sid, "E8[s04-act] search 1002")

	// Measure over 20 s total from stream start.
	time.Sleep(16 * time.Second)
	streamCancel()
	_ = resp.Body.Close()
	<-streamDone

	mu.Lock()
	perf := computeStreamPerfStats(frameTimes, frameAgesMS, 20*time.Second)
	gotOverlayID := overlayEventID
	mu.Unlock()

	metricsFile := filepath.Join(rig.env.repoRoot, "docs", "e2e008-linux.txt")
	if err := appendScenario4Metrics(metricsFile, perf); err != nil {
		t.Fatalf("write %s: %v", metricsFile, err)
	}
	t.Logf("Scenario 4 measured: frames=%d median_fps=%.2f overall_fps=%.2f median_age_ms=%.1f p95_age_ms=%.1f",
		perf.Frames, perf.MedianFPS, perf.OverallFPS, perf.MedianAgeMS, perf.P95AgeMS)

	if perf.MedianFPS < 5.0 {
		t.Fatalf("median fps %.2f < 5.0 gate (frames=%d)", perf.MedianFPS, perf.Frames)
	}
	if perf.MedianAgeMS > 1000.0 {
		t.Fatalf("median frame age %.1f ms > 1000 ms gate", perf.MedianAgeMS)
	}

	if gotOverlayID == "" {
		t.Fatal("did not observe overlay action event_id on canvas stream")
	}
	var matchedLedger bool
	for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
		if ev.EventID == gotOverlayID {
			matchedLedger = true
			break
		}
	}
	if !matchedLedger {
		t.Fatalf("overlay action event_id %q not found in minion ledger", gotOverlayID)
	}

	// 20 s after the stream closes, the minion sends no frames.
	time.Sleep(20 * time.Second)
	checkScript := fmt.Sprintf(`
const net = require("node:net");
const s = net.createConnection({ path: %q });
let buf = "", id = 1, stage = 0, frames = 0;
const send = (m, p) => s.write(JSON.stringify({ jsonrpc: "2.0", id: id++, method: m, params: p }) + "\n");
s.on("connect", () => send("core.hello", { client_version: "0.1.0", api: ["core.v1"] }));
s.on("data", (d) => {
  buf += d.toString("utf8");
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (stage === 0) { stage = 1; send("live.subscribe", { kinds: ["frame"] }); continue; }
    if (stage === 1 && msg.result) { stage = 2; continue; }
    if (msg.header && msg.header.pane_id === %q) frames++;
  }
});
setTimeout(() => { console.log(String(frames)); process.exit(0); }, 4000);
`, e8CoreAuxEP, paneID)
	out := strings.TrimSpace(rig.ov.MustExec(t, "/opt/trellis/bin/node", "-e", checkScript))
	if out != "0" {
		t.Fatalf("minion still sent %s frames 20s after stream closed", out)
	}
}
