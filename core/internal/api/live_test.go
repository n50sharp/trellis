package api_test

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/live"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/realm"
)

func startLiveTestCluster(t *testing.T) (ovSvc, minSvc *live.Service, ovEP, minEP string) {
	t.Helper()
	realmPub, realmPriv, _ := ed25519.GenerateKey(rand.Reader)
	minPub, minPriv, _ := ed25519.GenerateKey(rand.Reader)
	realmSender := realm.KeyFingerprint(realmPub)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ns, err := natsx.Start(natsx.Config{
		StateDir: t.TempDir(),
		Listener: ln,
		WhoIs:    func(string) (string, []string, error) { return "nodekey:m1", []string{natsx.TagMinion}, nil },
		Lookup:   func(k string) (string, bool) { return "m-1", k == "nodekey:m1" },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(ns.Shutdown)

	ovNC, err := ns.Connect()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(ovNC.Close)
	minNC, err := nats.Connect("nats://"+ns.Addr().String(),
		nats.CustomInboxPrefix(natsx.InboxPrefix("m-1")), nats.NoReconnect())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(minNC.Close)

	ovPins := func() envelope.Pins {
		return envelope.Pins{
			Realm: "r_01", MinEpoch: 1,
			Senders: map[string]ed25519.PublicKey{"m-1": minPub, realmSender: realmPub},
		}
	}
	minPins := func() envelope.Pins {
		return envelope.Pins{
			Realm: "r_01", MinEpoch: 1,
			Senders: map[string]ed25519.PublicKey{realmSender: realmPub},
		}
	}

	ovSvc, err = live.New(live.Config{
		Role: "overlord", Realm: "r_01", Epoch: func() int64 { return 1 }, RealmKey: realmPriv, Pins: ovPins, Conn: ovNC,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(ovSvc.Close)

	minSvc, err = live.New(live.Config{
		Role: "minion", NodeID: "m-1", Realm: "r_01", Epoch: func() int64 { return 1 }, NodeKey: minPriv, Pins: minPins, Conn: minNC,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(minSvc.Close)

	ovSrv := &api.Server{}
	ovSrv.RegisterLive(ovSvc)
	ovEP = startHTTPServer(t, "aux", ovSrv)

	minSrv := &api.Server{}
	minSrv.RegisterLive(minSvc)
	minEP = startHTTPServer(t, "aux", minSrv)
	return ovSvc, minSvc, ovEP, minEP
}

func httpLivePublish(t *testing.T, ep, path, hdrJSON string, body []byte) (int, string) {
	t.Helper()
	conn := dialAPIEndpoint(t, ep)
	defer conn.Close()
	req := "POST " + path + " HTTP/1.1\r\nHost: core\r\n"
	if hdrJSON != "" {
		req += live.HeaderLiveReq + ": " + hdrJSON + "\r\n"
	}
	req += "Content-Length: " + itoa(len(body)) + "\r\nConnection: close\r\n\r\n"
	if _, err := conn.Write(append([]byte(req), body...)); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(conn)
	statusLine, err := br.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	var status int
	for _, code := range []int{200, 400, 403, 404, 405, 500, 503} {
		if strings.Contains(statusLine, " "+itoa(code)+" ") {
			status = code
			break
		}
	}
	for {
		line, err := br.ReadString('\n')
		if err != nil || line == "\r\n" {
			break
		}
	}
	var rest strings.Builder
	for {
		line, err := br.ReadString('\n')
		rest.WriteString(line)
		if err != nil {
			break
		}
	}
	return status, strings.TrimSpace(rest.String())
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

func TestLivePublishOriginForbiddenAndSubscribeStream(t *testing.T) {
	ovSvc, minSvc, ovEP, minEP := startLiveTestCluster(t)

	// Origin core kinds can never be published by aux (E_FORBIDDEN).
	for _, kind := range []string{"live.lease", "live.input"} {
		st, body := httpLivePublish(t, minEP, "/live.publish", `{"kind":"`+kind+`","pane_id":"p-1","body_type":"application/json"}`, []byte(`{}`))
		if st != 403 || httpErrorCode(t, body) != errs.E_FORBIDDEN {
			t.Fatalf("%s via aux: status=%d body=%s, want 403 E_FORBIDDEN", kind, st, body)
		}
	}
	// Explicit origin:"core" on an aux kind also rejected with E_FORBIDDEN.
	st, body := httpLivePublish(t, minEP, "/live.publish", `{"kind":"live.frame","origin":"core","pane_id":"p-1","body_type":"image/jpeg"}`, []byte("jpg"))
	if st != 403 || httpErrorCode(t, body) != errs.E_FORBIDDEN {
		t.Fatalf("explicit origin core: status=%d body=%s", st, body)
	}

	// Overlord subscribes via live.subscribe JSON-RPC takeover.
	ovConn := dialAPIEndpoint(t, ovEP)
	defer ovConn.Close()
	ovBR := bufio.NewReader(ovConn)
	subResp := sendRPC(t, ovConn, ovBR, map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "live.subscribe",
		"params": map[string]any{"kinds": []string{"frame", "overlay", "withheld"}},
	})
	if subResp.Error != nil {
		t.Fatalf("overlord live.subscribe: %+v", subResp.Error)
	}

	// Minion aux publishes a frame via HTTP POST /live.publish (header without realm/epoch/sender/seq/sig).
	frameBytes := []byte("\xff\xd8\xff\xe0live-frame-ok")
	st, body = httpLivePublish(t, minEP, "/live.publish", `{"kind":"live.frame","pane_id":"p-1","body_type":"image/jpeg","t_ms":42}`, frameBytes)
	if st != 200 || !strings.Contains(body, `"ok":true`) || !strings.Contains(body, `"dropped":false`) {
		t.Fatalf("minion live.publish: status=%d body=%s", st, body)
	}

	// Read delivered verified frame from overlord live.subscribe stream.
	line, err := ovBR.ReadBytes('\n')
	if err != nil {
		t.Fatalf("read subscribed frame: %v", err)
	}
	var got live.Message
	if err := json.Unmarshal(line, &got); err != nil {
		t.Fatalf("unmarshal live.Message: %v (%s)", err, line)
	}
	if got.Header.Kind != "live.frame" || got.Header.Sender != "m-1" || string(got.Body) != string(frameBytes) {
		t.Fatalf("delivered frame mismatch: %+v", got)
	}

	// Test live.lease request -> minion live.subscribe -> live.reply -> overlord Request receives verified reply.
	minConn := dialAPIEndpoint(t, minEP)
	defer minConn.Close()
	minBR := bufio.NewReader(minConn)
	mSubResp := sendRPC(t, minConn, minBR, map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "live.subscribe",
		"params": map[string]any{"kinds": []string{"watch", "lease", "input"}},
	})
	if mSubResp.Error != nil {
		t.Fatalf("minion live.subscribe: %+v", mSubResp.Error)
	}

	type reqOut struct {
		msg live.Message
		err error
	}
	repCh := make(chan reqOut, 1)
	go func() {
		m, err := ovSvc.Request(context.Background(), "m-1", "live.lease", []byte(`{"pane_id":"p-1","op":"take_over","login":"cheng","role":"owner"}`), 5*time.Second)
		repCh <- reqOut{m, err}
	}()

	// Minion aux reads live.lease from live.subscribe and replies via live.reply.
	mLine, err := minBR.ReadBytes('\n')
	if err != nil {
		t.Fatalf("read minion live.lease: %v", err)
	}
	var leaseReq live.Message
	if err := json.Unmarshal(mLine, &leaseReq); err != nil {
		t.Fatal(err)
	}
	if leaseReq.Header.Kind != "live.lease" || leaseReq.Header.CorrID == nil || leaseReq.Header.TTLS == nil || *leaseReq.Header.TTLS != 10 {
		t.Fatalf("unexpected lease request header: %+v", leaseReq.Header)
	}

	replyConn := dialAPIEndpoint(t, minEP)
	defer replyConn.Close()
	rResp := sendRPC(t, replyConn, bufio.NewReader(replyConn), map[string]any{
		"jsonrpc": "2.0", "id": 2, "method": "live.reply",
		"params": map[string]any{
			"corr_id": *leaseReq.Header.CorrID,
			"payload": map[string]any{"ok": true, "state": "human", "holder": "cheng", "lease_id": "l-1", "since": "2026-11-23T10:00:00Z", "event_id": "e-1"},
		},
	})
	if rResp.Error != nil {
		t.Fatalf("live.reply error: %+v", rResp.Error)
	}

	select {
	case out := <-repCh:
		if out.err != nil {
			t.Fatalf("Request failed: %v", out.err)
		}
		if out.msg.Header.Origin != envelope.OriginAux || out.msg.Header.Sender != "m-1" || out.msg.Header.CorrID == nil || *out.msg.Header.CorrID != *leaseReq.Header.CorrID || !strings.Contains(string(out.msg.Body), `"lease_id":"l-1"`) {
			t.Fatalf("Request reply mismatch: %+v body=%s", out.msg.Header, out.msg.Body)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timeout waiting for Request reply")
	}

	// Link down on minion -> live.publish returns ok:true, dropped:true.
	minSvc.SetConn(nil)
	st, body = httpLivePublish(t, minEP, "/live.publish", `{"kind":"live.frame","pane_id":"p-1","body_type":"image/jpeg"}`, frameBytes)
	if st != 200 || !strings.Contains(body, `"dropped":true`) {
		t.Fatalf("link down publish: status=%d body=%s", st, body)
	}

	// Non-aux caller (agent:coder) is refused live.publish (HTTP 403) and live.subscribe / live.reply (E_FORBIDDEN).
	agentSrv := &api.Server{}
	agentSrv.RegisterLive(minSvc)
	agentEP := startHTTPServer(t, "agent:coder", agentSrv)
	st, body = httpLivePublish(t, agentEP, "/live.publish", `{"kind":"live.frame","pane_id":"p-1","body_type":"image/jpeg"}`, frameBytes)
	if st != 403 || httpErrorCode(t, body) != errs.E_FORBIDDEN {
		t.Fatalf("agent live.publish: status=%d body=%s", st, body)
	}
	aConn := dialAPIEndpoint(t, agentEP)
	defer aConn.Close()
	aBR := bufio.NewReader(aConn)
	for _, m := range []string{"live.subscribe", "live.reply"} {
		resp := sendRPC(t, aConn, aBR, map[string]any{"jsonrpc": "2.0", "id": 1, "method": m, "params": map[string]any{}})
		if resp.Error == nil || resp.Error.Data.Code != errs.E_FORBIDDEN {
			t.Fatalf("agent %s: %+v, want E_FORBIDDEN", m, resp.Error)
		}
	}
}
