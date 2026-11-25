//go:build e2e && privileged

// Scenarios 5 to 8 of specs/008-app-control-slice/spec.md ("Scenarios"):
//   - TestS05_IrreversibleApproval: waiting + lock item + no DELETE, approve -> runs once + update + E_CONFLICT on second consume, deny -> no request, 120s expiry -> expired
//   - TestS06_TakeOverAndHandBack: take_over lease_change, agent E_FORBIDDEN naming holder, human click + "hello-takeover" {kind:type,chars:14}, zero occurrences in ledgers/manifests/logs, stale lease + >2s batch dropped, hand_back with note, 30s silence -> paused
//   - TestS07_TrustBoundaries: tagged node 403 on /canvas/, unsigned NATS live.input/live.lease dropped & counted, minion aux 403 on live.lease/live.input, password type BLOCKED
//   - TestS08_StopAndVerify: emergency stop kills browser & writes pane_closed {reason: stop}, ledger.verify passes on both nodes
package e2e008_test

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/live"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

func TestS05_IrreversibleApproval(t *testing.T) {
	rig := setupE8Rig(t)

	var paneID, deleteRef, payRef string
	rig.upstream.setScript(func(req *upstreamRequest, nth int) upstreamReply {
		switch req.Marker {
		case "s05-open":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-open", Name: "pane_open", Args: map[string]any{"url": rig.appOriginA + "/order.html?id=1001"},
				}}}
			}
			paneID = extractPaneID(req.AllText)
			deleteRef = extractSnapshotRef(req.AllText, "button", "Delete order")
			payRef = extractSnapshotRef(req.AllText, "button", "Pay now")
			return upstreamReply{Text: []string{"opened order 1001"}}
		case "s05-delete":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-del", Name: "pane_act",
					Args: map[string]any{"pane_id": paneID, "kind": "click", "ref": deleteRef, "intent": "Delete order 1001"},
				}}}
			}
			return upstreamReply{Text: []string{"delete done"}}
		// The approved Delete changed the page, so refs from the first snapshot are stale (stale_ref, by design since
		// the S03 fix). Like a real agent, take a fresh snapshot first and click the ref from it.
		case "s05-pay":
			switch nth {
			case 1:
				return upstreamReply{Calls: []upstreamCall{{ID: "tc-pay-snap", Name: "pane_snapshot",
					Args: map[string]any{"pane_id": paneID}}}}
			case 2:
				if r := extractLastSnapshotRef(req.AllText, "button", "Pay now"); r != "" {
					payRef = r
				}
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-pay", Name: "pane_act",
					Args: map[string]any{"pane_id": paneID, "kind": "click", "ref": payRef, "intent": "Pay order 1001"},
				}}}
			}
			return upstreamReply{Text: []string{"pay done"}}
		case "s05-expire":
			switch nth {
			case 1:
				return upstreamReply{Calls: []upstreamCall{{ID: "tc-exp-snap", Name: "pane_snapshot",
					Args: map[string]any{"pane_id": paneID}}}}
			case 2:
				if r := extractLastSnapshotRef(req.AllText, "button", "Delete order"); r != "" {
					deleteRef = r
				}
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-exp", Name: "pane_act",
					Args: map[string]any{"pane_id": paneID, "kind": "click", "ref": deleteRef, "intent": "Delete order 1001 expire"},
				}}}
			}
			return upstreamReply{Text: []string{"expire done"}}
		default:
			return upstreamReply{Text: []string{"ok"}}
		}
	})

	sid, _ := rig.chat(t, "", "E8[s05-open] open order 1001")
	if paneID == "" || deleteRef == "" || payRef == "" {
		t.Fatalf("missing pane/refs: pane=%q del=%q pay=%q", paneID, deleteRef, payRef)
	}

	// Open canvas stream to observe the lock overlay item.
	streamCtx, streamCancel := context.WithCancel(context.Background())
	defer streamCancel()
	resp, sr := rig.openCanvasStream(t, streamCtx, paneID)
	defer resp.Body.Close()

	var (
		ovMu      sync.Mutex
		lockItems []map[string]any
	)
	go func() {
		for {
			item, err := sr.next()
			if err != nil {
				return
			}
			if item.Header["kind"] == "live.overlay" {
				if ov, ok := item.Header["overlay"].(map[string]any); ok {
					if ov["item"] == "action" && ov["result"] == "waiting" {
						ovMu.Lock()
						lockItems = append(lockItems, ov)
						ovMu.Unlock()
					}
				}
			}
		}
	}()

	// 1. Trigger Delete order click -> waits for approval, zero DELETE sent.
	delDone := make(chan struct{})
	go func() {
		defer close(delDone)
		rig.chat(t, sid, "E8[s05-delete] delete order 1001")
	}()

	var waitEvID, appReqID1 string
	waitUntil(t, 60*time.Second, "waiting pane_action + lock overlay item", func() bool {
		for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
			p := payloadOf(ev)
			if p["pane_id"] == paneID && p["result"] == "waiting" && stringVal(p["approval_request_id"]) != "" {
				waitEvID = ev.EventID
				appReqID1 = stringVal(p["approval_request_id"])
				break
			}
		}
		if appReqID1 == "" {
			return false
		}
		ovMu.Lock()
		defer ovMu.Unlock()
		for _, it := range lockItems {
			if it["approval_request_id"] == appReqID1 {
				return true
			}
		}
		return false
	})

	for _, rec := range readShopRecorderLog(t, rig.app, e8ShopLogA) {
		if rec.Method == http.MethodDelete {
			t.Fatalf("shop app received DELETE before approval: %+v", rec)
		}
	}

	// Approve through canvas front door.
	code, body := rig.ownerJSON(t, http.MethodPost, "/canvas/approvals/"+appReqID1, map[string]string{"decision": "approve"})
	if code != http.StatusOK {
		t.Fatalf("POST /canvas/approvals/%s status=%d body=%s", appReqID1, code, string(body))
	}
	<-delDone

	// Verify exactly 1 DELETE reached shop app and action_update {approval_state: approved} exists.
	var deleteCount int
	for _, rec := range readShopRecorderLog(t, rig.app, e8ShopLogA) {
		if rec.Method == http.MethodDelete {
			deleteCount++
		}
	}
	if deleteCount != 1 {
		t.Fatalf("shop DELETE count = %d, want 1", deleteCount)
	}
	var foundApproved bool
	for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
		p := payloadOf(ev)
		if p["update_of"] == waitEvID && p["approval_state"] == "approved" && p["result"] == "ok" {
			foundApproved = true
		}
	}
	if !foundApproved {
		t.Fatalf("missing pane_action update_of=%s approval_state=approved", waitEvID)
	}

	// Consuming the same approval again returns E_CONFLICT.
	if _, err := rig.mnCallAux(t, "escalation.consume", map[string]any{
		"escalation_id": appReqID1,
		"digest":        "sha256:0000000000000000000000000000000000000000000000000000000000000000",
	}); err == nil || !strings.Contains(err.Error(), "E_CONFLICT") {
		t.Fatalf("second escalation.consume = %v, want E_CONFLICT", err)
	}

	// 2. Second irreversible click (Pay now) -> denied via canvas, no POST /pay reaches app.
	payDone := make(chan struct{})
	go func() {
		defer close(payDone)
		rig.chat(t, sid, "E8[s05-pay] pay order 1001")
	}()
	var payEvID, appReqID2 string
	waitUntil(t, 20*time.Second, "second waiting pane_action", func() bool {
		for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
			p := payloadOf(ev)
			id := stringVal(p["approval_request_id"])
			if p["pane_id"] == paneID && p["result"] == "waiting" && id != "" && id != appReqID1 {
				payEvID = ev.EventID
				appReqID2 = id
				return true
			}
		}
		return false
	})
	code, body = rig.ownerJSON(t, http.MethodPost, "/canvas/approvals/"+appReqID2, map[string]string{"decision": "deny", "reason": "no pay"})
	if code != http.StatusOK {
		t.Fatalf("deny status=%d body=%s", code, string(body))
	}
	<-payDone

	for _, rec := range readShopRecorderLog(t, rig.app, e8ShopLogA) {
		if rec.Method == http.MethodPost && strings.Contains(rec.Path, "/pay") {
			t.Fatalf("denied pay reached shop app: %+v", rec)
		}
	}
	var foundDenied bool
	for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
		p := payloadOf(ev)
		if p["update_of"] == payEvID && p["approval_state"] == "denied" && p["result"] == "denied" {
			foundDenied = true
		}
	}
	if !foundDenied {
		t.Fatalf("missing denied update for %s", payEvID)
	}

	// 3. Third irreversible click expires after 120 s as expired, never approved.
	expDone := make(chan struct{})
	go func() {
		defer close(expDone)
		rig.chat(t, sid, "E8[s05-expire] delete order 1001 expire")
	}()
	var expEvID, appReqID3 string
	waitUntil(t, 20*time.Second, "third waiting pane_action", func() bool {
		for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
			p := payloadOf(ev)
			id := stringVal(p["approval_request_id"])
			if p["pane_id"] == paneID && p["result"] == "waiting" && id != "" && id != appReqID1 && id != appReqID2 {
				expEvID = ev.EventID
				appReqID3 = id
				return true
			}
		}
		return false
	})

	waitUntil(t, 135*time.Second, "120s approval expiry", func() bool {
		for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
			p := payloadOf(ev)
			if p["update_of"] == expEvID && p["approval_state"] == "expired" && p["result"] == "denied" {
				return true
			}
		}
		return false
	})
	if appReqID3 == "" {
		t.Fatal("missing third approval request id")
	}
	<-expDone

	deleteCount = 0
	for _, rec := range readShopRecorderLog(t, rig.app, e8ShopLogA) {
		if rec.Method == http.MethodDelete {
			deleteCount++
		}
	}
	if deleteCount != 1 {
		t.Fatalf("expired approval caused extra DELETE (%d total, want 1)", deleteCount)
	}
}

func TestS06_TakeOverAndHandBack(t *testing.T) {
	rig := setupE8Rig(t)

	var paneID, searchRef, heldErr, afterSnap string
	rig.upstream.setScript(func(req *upstreamRequest, nth int) upstreamReply {
		switch req.Marker {
		case "s06-init":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-open", Name: "pane_open", Args: map[string]any{"url": rig.appOriginA + "/"},
				}}}
			}
			if nth == 2 {
				paneID = extractPaneID(req.AllText)
				searchRef = extractSnapshotRef(req.AllText, "searchbox", "Search")
				if searchRef == "" {
					searchRef = extractSnapshotRef(req.AllText, "textbox", "Search")
				}
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-focus", Name: "pane_act",
					Args: map[string]any{"pane_id": paneID, "kind": "click", "ref": searchRef, "intent": "Focus search"},
				}}}
			}
			return upstreamReply{Text: []string{"focused"}}
		case "s06-held":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-act-held", Name: "pane_act",
					Args: map[string]any{"pane_id": paneID, "kind": "click", "ref": searchRef},
				}}}
			}
			if len(req.ToolResults) > 0 {
				heldErr = req.ToolResults[len(req.ToolResults)-1]
			}
			return upstreamReply{Text: []string{"blocked while human holds"}}
		case "s06-handback":
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-snap", Name: "pane_snapshot", Args: map[string]any{"pane_id": paneID},
				}}}
			}
			if len(req.ToolResults) > 0 {
				afterSnap = req.ToolResults[len(req.ToolResults)-1]
			}
			return upstreamReply{Text: []string{"resumed"}}
		default:
			return upstreamReply{Text: []string{"ok"}}
		}
	})

	sid, _ := rig.chat(t, "", "E8[s06-init] open and focus search")

	// Read the #search click coordinates from the minion's pane_action event.
	var clickX, clickY float64
	for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
		p := payloadOf(ev)
		if p["pane_id"] == paneID && p["kind"] == "click" {
			if pt, ok := p["point"].(map[string]any); ok {
				clickX, _ = pt["x"].(float64)
				clickY, _ = pt["y"].(float64)
			}
		}
	}
	if clickX == 0 && clickY == 0 {
		clickX, clickY = 200, 145
	}

	// Owner takes over: lease_change agent -> human.
	code, rawLease := rig.ownerJSON(t, http.MethodPost, fmt.Sprintf("/canvas/%s/%s/lease", rig.mnNodeID, paneID), map[string]any{"op": "take_over"})
	if code != http.StatusOK {
		t.Fatalf("take_over status=%d body=%s", code, string(rawLease))
	}
	var leaseRep struct {
		OK      bool   `json:"ok"`
		State   string `json:"state"`
		Holder  string `json:"holder"`
		LeaseID string `json:"lease_id"`
	}
	if err := json.Unmarshal(rawLease, &leaseRep); err != nil || !leaseRep.OK || leaseRep.State != "human" || leaseRep.LeaseID == "" {
		t.Fatalf("unexpected take_over reply: %s", string(rawLease))
	}

	waitUntil(t, 10*time.Second, "lease_change agent->human in ledger", func() bool {
		for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindLeaseChange) {
			p := payloadOf(ev)
			if p["pane_id"] == paneID && p["to"] == "human" {
				return true
			}
		}
		return false
	})

	// Agent's next pane.act returns E_FORBIDDEN naming the holder.
	rig.chat(t, sid, "E8[s06-held] try acting while human holds")
	if !strings.Contains(heldErr, "E_FORBIDDEN") || !strings.Contains(heldErr, rig.env.ownerLogin) {
		t.Fatalf("held pane_act = %q, want E_FORBIDDEN naming %q", heldErr, rig.env.ownerLogin)
	}

	// Owner clicks and types "hello-takeover" through /input.
	const typedSecret = "hello-takeover"
	code, inBody := rig.ownerJSON(t, http.MethodPost, fmt.Sprintf("/canvas/%s/%s/input?lease_id=%s", rig.mnNodeID, paneID, leaseRep.LeaseID), map[string]any{
		"sent_at": time.Now().UTC().Format(time.RFC3339Nano),
		"events": []map[string]any{
			{"type": "down", "x": clickX, "y": clickY, "button": "left", "clicks": 1, "mods": 0},
			{"type": "up", "x": clickX, "y": clickY, "button": "left", "clicks": 1, "mods": 0},
			{"type": "text", "text": typedSecret},
		},
	})
	if code != http.StatusOK {
		t.Fatalf("human /input status=%d body=%s", code, string(inBody))
	}

	// Ledger has human click and {kind: type, chars: 14}.
	waitUntil(t, 10*time.Second, "human click and type(chars:14) in minion ledger", func() bool {
		var sawClick, sawType bool
		for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction) {
			p := payloadOf(ev)
			if p["pane_id"] != paneID || !strings.HasPrefix(stringVal(p["actor"]), "human:") {
				continue
			}
			if p["kind"] == "click" {
				sawClick = true
			}
			if p["kind"] == "type" && intVal(p["chars"]) == len(typedSecret) {
				sawType = true
			}
		}
		return sawClick && sawType
	})

	// Typed string appears in NO ledger, blob manifest, or log on either node.
	assertStringAbsentOnContainers(t, rig.ov, rig.mn, typedSecret)

	// Stale lease_id batch is refused/dropped.
	staleCode, _ := rig.ownerJSON(t, http.MethodPost, fmt.Sprintf("/canvas/%s/%s/input?lease_id=stale-lease-id", rig.mnNodeID, paneID), map[string]any{
		"sent_at": time.Now().UTC().Format(time.RFC3339Nano),
		"events":  []map[string]any{{"type": "tap", "x": clickX, "y": clickY}},
	})
	if staleCode != http.StatusConflict {
		t.Fatalf("stale lease_id input status=%d, want 409", staleCode)
	}

	// Batch older than 2 s is dropped on minion (no new human click ledgered).
	beforeHumanCount := len(ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction))
	oldCode, _ := rig.ownerJSON(t, http.MethodPost, fmt.Sprintf("/canvas/%s/%s/input?lease_id=%s", rig.mnNodeID, paneID, leaseRep.LeaseID), map[string]any{
		"sent_at": time.Now().UTC().Add(-5 * time.Second).Format(time.RFC3339Nano),
		"events":  []map[string]any{{"type": "tap", "x": clickX, "y": clickY}},
	})
	if oldCode != http.StatusOK {
		t.Fatalf("old sent_at input status=%d, want 200 (dropped on minion)", oldCode)
	}
	time.Sleep(1 * time.Second)
	afterHumanCount := len(ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneAction))
	if afterHumanCount != beforeHumanCount {
		t.Fatalf("stale >2s input batch was not dropped: pane_action count %d -> %d", beforeHumanCount, afterHumanCount)
	}

	// Hand back with a note: agent's next turn gets a fresh snapshot (showing the typed change) and the note.
	const ownerNote = "check order 1001 after takeover"
	code, hbBody := rig.ownerJSON(t, http.MethodPost, fmt.Sprintf("/canvas/%s/%s/lease", rig.mnNodeID, paneID), map[string]any{
		"op":   "hand_back",
		"note": ownerNote,
	})
	if code != http.StatusOK {
		t.Fatalf("hand_back status=%d body=%s", code, string(hbBody))
	}
	rig.chat(t, sid, "E8[s06-handback] resume after hand back")
	if !strings.Contains(afterSnap, ownerNote) {
		t.Fatalf("snapshot after hand_back missing note %q:\n%s", ownerNote, afterSnap)
	}
	if !strings.Contains(afterSnap, typedSecret) && !strings.Contains(afterSnap, "Showing 0 matching orders") {
		t.Fatalf("snapshot after hand_back did not reflect human input page change:\n%s", afterSnap)
	}

	// With no input for 30 s while human-held, lease goes to paused, never to agent.
	code, _ = rig.ownerJSON(t, http.MethodPost, fmt.Sprintf("/canvas/%s/%s/lease", rig.mnNodeID, paneID), map[string]any{"op": "take_over"})
	if code != http.StatusOK {
		t.Fatalf("second take_over failed: %d", code)
	}
	waitUntil(t, 40*time.Second, "30s human silence transitions lease to paused", func() bool {
		evs := ofKind(rig.boxLedgerAll(t, rig.mn), events.KindLeaseChange)
		if len(evs) == 0 {
			return false
		}
		last := payloadOf(evs[len(evs)-1])
		return last["pane_id"] == paneID && last["to"] == "paused"
	})
}

func TestS07_TrustBoundaries(t *testing.T) {
	rig := setupE8Rig(t)

	// 1. /canvas/ from a tagged node gets 403.
	tagged := startRawTSNet(t, makeTempRoot(t, "trellis-test-e8-tagged-"), testHostname("e8-tag"), rig.env.minionAuthFile)
	cl := &http.Client{
		Timeout: 10 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
				return tagged.Dial(ctx, network, addr)
			},
		},
	}
	resp, err := cl.Get(rig.canvasURL("/canvas/"))
	if err != nil {
		t.Fatalf("tagged GET /canvas/: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("tagged node GET /canvas/ status=%d, want 403", resp.StatusCode)
	}

	// 2. Minion aux cannot publish live.lease or live.input (origin core only -> 403 E_FORBIDDEN).
	for _, kind := range []string{"live.lease", "live.input"} {
		hdr, _ := json.Marshal(map[string]any{"kind": kind, "pane_id": "p-test", "body_type": "application/json"})
		script := fmt.Sprintf(`
const http = require("node:http");
const req = http.request({ socketPath: %q, path: "/live.publish", method: "POST", headers: { "Trellis-Live-Req": %q } }, (res) => {
  console.log(res.statusCode);
  res.resume();
});
req.end("{}");
`, e8CoreAuxEP, string(hdr))
		out := strings.TrimSpace(rig.mn.mustExec(t, "/opt/trellis/bin/node", "-e", script))
		if out != "403" {
			t.Fatalf("minion aux POST /live.publish %s status=%s, want 403", kind, out)
		}
	}

	// 3. Unsigned live.input / live.lease on NATS is dropped and counted by minion core (real natsx + live.Service).
	verifyUnsignedLiveNATSDroppedAndCounted(t)

	// 4. A10 refuses an agent `type` into a password field (BLOCKED).
	var blockedErr string
	rig.upstream.setScript(func(req *upstreamRequest, nth int) upstreamReply {
		if req.Marker != "s07-pw" {
			return upstreamReply{Text: []string{"ok"}}
		}
		switch nth {
		case 1:
			return upstreamReply{Calls: []upstreamCall{{
				ID: "tc-open", Name: "pane_open", Args: map[string]any{"url": rig.appOriginA + "/login.html"},
			}}}
		case 2:
			pid := extractPaneID(req.AllText)
			pwRef := extractSnapshotRef(req.AllText, "Sensitive field")
			return upstreamReply{Calls: []upstreamCall{{
				ID: "tc-pw", Name: "pane_act",
				Args: map[string]any{"pane_id": pid, "kind": "type", "ref": pwRef, "text": "hunter2"},
			}}}
		default:
			if len(req.ToolResults) > 0 {
				blockedErr = req.ToolResults[len(req.ToolResults)-1]
			}
			return upstreamReply{Text: []string{"password blocked"}}
		}
	})
	rig.chat(t, "", "E8[s07-pw] try typing into password field")
	if !strings.Contains(blockedErr, "action_blocked") && !strings.Contains(strings.ToLower(blockedErr), "blocked") {
		t.Fatalf("password field type was not refused as BLOCKED: %s", blockedErr)
	}
}

func verifyUnsignedLiveNATSDroppedAndCounted(t *testing.T) {
	t.Helper()
	fn := tailnet.NewFakeNet()
	ovNode := fn.AddNode(tailnet.Peer{Host: "ov-s7", Tags: []string{tailnet.TagOverlord}, Online: true})
	mnNode := fn.AddNode(tailnet.Peer{Host: "mn-s7", Tags: []string{tailnet.TagMinion}, Online: true})
	ln, err := ovNode.Listen("tcp", ":4222")
	if err != nil {
		t.Fatal(err)
	}
	realmPub, realmPriv, _ := ed25519.GenerateKey(nil)
	_, mnPriv, _ := ed25519.GenerateKey(nil)
	_ = realmPriv
	const mnID = "m-s07"
	ns, err := natsx.Start(natsx.Config{
		StateDir: t.TempDir(),
		Listener: ln,
		WhoIs: func(addr string) (string, []string, error) {
			p, e := ovNode.WhoIs(context.Background(), addr)
			return p.NodeKey, p.Tags, e
		},
		Lookup:   func(key string) (string, bool) { return mnID, key == mnNode.Self().NodeKey },
		RealmPub: realmPub,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer ns.Shutdown()

	ovNC, err := ns.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer ovNC.Close()

	ovAddr, _ := ovNode.Self().Addr()
	mnNC, err := nats.Connect("nats://"+net.JoinHostPort(ovAddr.String(), "4222"),
		nats.SetCustomDialer(&fakeNetDialer{n: mnNode}),
		nats.CustomInboxPrefix(natsx.InboxPrefix(mnID)),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer mnNC.Close()

	minLive, err := live.New(live.Config{
		Role:    string(realm.RoleMinion),
		NodeID:  mnID,
		Realm:   "r-s07",
		Epoch:   func() int64 { return 1 },
		NodeKey: mnPriv,
		Pins: func() envelope.Pins {
			return envelope.Pins{
				Realm:   "r-s07",
				Senders: map[string]ed25519.PublicKey{realm.KeyFingerprint(realmPub): realmPub},
			}
		},
		Conn: mnNC,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer minLive.Close()

	ch, cancel, err := minLive.Subscribe([]string{"live.lease", "live.input"})
	if err != nil {
		t.Fatal(err)
	}
	defer cancel()

	// Publish unsigned live.lease and live.input directly on NATS.
	for _, kind := range []string{"live.lease", "live.input"} {
		subj, err := live.SubjectFor(kind, mnID, "p-1")
		if err != nil {
			t.Fatal(err)
		}
		hdrRaw, _ := json.Marshal(live.Header{V: 1, Realm: "r-s07", Epoch: 1, Sender: realm.KeyFingerprint(realmPub), Kind: kind, Origin: "core", PaneID: "p-1", Seq: 1, BodyType: "application/json", BodyLen: 2, BodySHA256: live.BodySHA256([]byte("{}"))})
		_ = ovNC.PublishMsg(&nats.Msg{
			Subject: subj,
			Header:  nats.Header{live.HeaderLive: {string(hdrRaw)}}, // invalid/unsigned: no Trellis-Sig
			Data:    []byte("{}"),
		})
	}
	_ = ovNC.Flush()

	waitUntil(t, 5*time.Second, "minion live.Verifier drops and counts unsigned messages", func() bool {
		c := minLive.Verifier().Counters()
		total := uint64(0)
		for _, n := range c {
			total += n
		}
		return total >= 2
	})
	select {
	case m := <-ch:
		t.Fatalf("unsigned NATS message was unexpectedly delivered: %+v", m)
	default:
	}
	_ = registry.StateActive
}

type fakeNetDialer struct{ n *tailnet.FakeNode }

func (d *fakeNetDialer) Dial(network, addr string) (net.Conn, error) {
	return d.n.Dial(context.Background(), network, addr)
}

func TestS08_StopAndVerify(t *testing.T) {
	rig := setupE8Rig(t)

	var paneID string
	rig.upstream.setScript(func(req *upstreamRequest, nth int) upstreamReply {
		if req.Marker == "s08-open" {
			if nth == 1 {
				return upstreamReply{Calls: []upstreamCall{{
					ID: "tc-open", Name: "pane_open", Args: map[string]any{"url": rig.appOriginA + "/"},
				}}}
			}
			paneID = extractPaneID(req.AllText)
			return upstreamReply{Text: []string{"opened " + paneID}}
		}
		return upstreamReply{Text: []string{"ok"}}
	})

	rig.chat(t, "", "E8[s08-open] open shop before stop")
	if out := strings.TrimSpace(rig.mn.mustExec(t, "sh", "-c", "pgrep -f '[c]hrome-headless-shell' || true")); out == "" {
		t.Fatal("expected chrome-headless-shell running before emergency stop")
	}

	// Emergency stop on minion (kill_inflight=true).
	rig.mnCallAdmin(t, "stop.set", map[string]any{"kill_inflight": true, "by": "owner", "reason": "e2e008 s08"})

	waitUntil(t, 15*time.Second, "chromium processes killed on stop", func() bool {
		out, _ := rig.mn.exec("sh", "-c", "pgrep -f '[c]hrome-headless-shell' || true")
		return strings.TrimSpace(out) == ""
	})

	waitUntil(t, 15*time.Second, "pane_closed {reason: stop} in minion ledger", func() bool {
		for _, ev := range ofKind(rig.boxLedgerAll(t, rig.mn), events.KindPaneClosed) {
			p := payloadOf(ev)
			if p["pane_id"] == paneID && p["reason"] == "stop" {
				return true
			}
		}
		return false
	})

	// ledger.verify passes on both overlord and minion.
	for _, box := range []*lxdBox{rig.ov, rig.mn} {
		raw, err := callBoxRPC(box, e8CoreAdminEP, true, "ledger.verify", map[string]any{})
		if err != nil {
			t.Fatalf("%s ledger.verify: %v", box.name, err)
		}
		var vr struct {
			OK bool `json:"ok"`
		}
		if json.Unmarshal(raw, &vr) != nil || !vr.OK {
			t.Fatalf("%s ledger.verify failed: %s", box.name, string(raw))
		}
	}
	_ = os.Stdout
}
