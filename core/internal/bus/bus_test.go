package bus

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"net"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
)

// memConn is one in-memory connection whose principal is carried in Peer.SID, so one
// api.Server serves aux and agents in the test the same way on every OS.
type memConn struct {
	net.Conn
	principal string
}

func (c *memConn) Peer() api.Peer { return api.Peer{PID: 1, SID: c.principal} }

type fixture struct {
	srv    *api.Server
	broker *Broker
	ctx    context.Context
	mu     sync.Mutex
	run    map[string]string // launch id -> agent
}

func newFixture(t *testing.T, wait time.Duration) *fixture {
	t.Helper()
	f := &fixture{ctx: t.Context(), run: map[string]string{"L-a": "a", "L-b": "b"}}
	f.srv = &api.Server{Principal: func(p api.Peer) (string, error) { return p.SID, nil }, Logf: func(string, ...any) {}}
	f.broker = NewBroker(func(agent, launchID string) bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return f.run[launchID] == agent
	})
	f.broker.Wait = wait
	f.broker.Register(f.srv)
	return f
}

// side is the client end of one connection plus its line reader.
type side struct {
	c net.Conn
	r *bufio.Reader
}

func (f *fixture) dial(t *testing.T, principal string) *side {
	t.Helper()
	client, server := net.Pipe()
	go f.srv.ServeConn(f.ctx, &memConn{Conn: server, principal: principal})
	t.Cleanup(func() { _ = client.Close() })
	_ = client.SetDeadline(time.Now().Add(5 * time.Second))
	return &side{c: client, r: bufio.NewReaderSize(client, 1<<16)}
}

type rpcResp struct {
	Result *Result `json:"result"`
	Error  *struct {
		Data struct {
			Code string `json:"code"`
		} `json:"data"`
	} `json:"error"`
}

func (r rpcResp) code() string {
	if r.Error == nil {
		return ""
	}
	return r.Error.Data.Code
}

// send writes one request (without waiting) and returns a channel with its response.
func (s *side) send(t *testing.T, method, params string) <-chan rpcResp {
	t.Helper()
	ch := make(chan rpcResp, 1)
	go func() {
		_, _ = s.c.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"` + method + `","params":` + params + "}\n"))
	}()
	go func() {
		var r rpcResp
		line, err := s.r.ReadBytes('\n')
		if err != nil || json.Unmarshal(line, &r) != nil {
			r.Error = &struct {
				Data struct {
					Code string `json:"code"`
				} `json:"data"`
			}{}
			r.Error.Data.Code = "transport: " + string(line)
		}
		ch <- r
	}()
	return ch
}

func await(t *testing.T, ch <-chan rpcResp) rpcResp {
	t.Helper()
	select {
	case r := <-ch:
		return r
	case <-time.After(5 * time.Second):
		t.Fatal("no response")
		return rpcResp{}
	}
}

func wantOK(t *testing.T, what string, r rpcResp) {
	t.Helper()
	if r.Result == nil || !r.Result.OK || r.Error != nil {
		t.Fatalf("%s: %+v (code %q)", what, r, r.code())
	}
}

// line writes one line on a and expects it on b.
func line(t *testing.T, a, b *side, text string) {
	t.Helper()
	go func() { _, _ = a.c.Write([]byte(text + "\n")) }()
	got, err := b.r.ReadString('\n')
	if err != nil || got != text+"\n" {
		t.Fatalf("relay: got %q, %v; want %q", got, err, text)
	}
}

func wantClosed(t *testing.T, s *side, what string) {
	t.Helper()
	_ = s.c.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := s.r.ReadByte(); err != io.EOF {
		t.Fatalf("%s: read = %v, want EOF", what, err)
	}
}

func TestPairAttachFirst(t *testing.T) {
	f := newFixture(t, 2*time.Second)
	aux, ag := f.dial(t, "aux"), f.dial(t, "agent:a")
	att := aux.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)
	time.Sleep(50 * time.Millisecond)
	con := ag.send(t, "bus.connect", `{}`)
	wantOK(t, "attach", await(t, att))
	wantOK(t, "connect", await(t, con))
	line(t, ag, aux, `{"jsonrpc":"2.0","method":"bus.hello"}`)
	line(t, aux, ag, "from aux")
}

func TestPairConnectFirst(t *testing.T) {
	f := newFixture(t, 2*time.Second)
	aux, ag := f.dial(t, "aux"), f.dial(t, "agent:a")
	// The agent sends bus.hello right behind bus.connect: those bytes wait in the buffer.
	go func() {
		_, _ = ag.c.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"bus.connect","params":{}}` + "\nhello-early\n"))
	}()
	con := make(chan rpcResp, 1)
	go func() {
		var r rpcResp
		l, _ := ag.r.ReadBytes('\n')
		_ = json.Unmarshal(l, &r)
		con <- r
	}()
	time.Sleep(50 * time.Millisecond)
	wantOK(t, "attach", await(t, aux.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)))
	wantOK(t, "connect", await(t, con))
	if got, err := aux.r.ReadString('\n'); err != nil || got != "hello-early\n" {
		t.Fatalf("early bytes: %q, %v", got, err)
	}
	line(t, aux, ag, "x")
}

func TestRelayOneMiBBothWays(t *testing.T) {
	f := newFixture(t, 2*time.Second)
	aux, ag := f.dial(t, "aux"), f.dial(t, "agent:a")
	att := aux.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)
	wantOK(t, "connect", await(t, ag.send(t, "bus.connect", `{}`)))
	wantOK(t, "attach", await(t, att))
	_ = aux.c.SetDeadline(time.Now().Add(10 * time.Second))
	_ = ag.c.SetDeadline(time.Now().Add(10 * time.Second))

	up, down := make([]byte, 1<<20), make([]byte, 1<<20)
	_, _ = rand.Read(up)
	_, _ = rand.Read(down)
	var wg sync.WaitGroup
	got := [2][]byte{make([]byte, len(up)), make([]byte, len(down))}
	errc := make(chan error, 4)
	wg.Add(4)
	go func() { defer wg.Done(); _, err := aux.c.Write(down); errc <- err }()
	go func() { defer wg.Done(); _, err := ag.c.Write(up); errc <- err }()
	go func() { defer wg.Done(); _, err := io.ReadFull(ag.r, got[0]); errc <- err }()
	go func() { defer wg.Done(); _, err := io.ReadFull(aux.r, got[1]); errc <- err }()
	wg.Wait()
	close(errc)
	for err := range errc {
		if err != nil {
			t.Fatal(err)
		}
	}
	if !bytes.Equal(got[0], down) || !bytes.Equal(got[1], up) {
		t.Fatal("relayed bytes differ")
	}
}

func TestClosePropagates(t *testing.T) {
	for _, closer := range []string{"aux", "agent"} {
		t.Run(closer, func(t *testing.T) {
			f := newFixture(t, 2*time.Second)
			aux, ag := f.dial(t, "aux"), f.dial(t, "agent:a")
			att := aux.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)
			wantOK(t, "connect", await(t, ag.send(t, "bus.connect", `{}`)))
			wantOK(t, "attach", await(t, att))
			if closer == "aux" {
				_ = aux.c.Close()
				wantClosed(t, ag, "agent side")
			} else {
				_ = ag.c.Close()
				wantClosed(t, aux, "aux side")
			}
			deadline := time.Now().Add(2 * time.Second)
			for f.broker.Active("a") && time.Now().Before(deadline) {
				time.Sleep(10 * time.Millisecond)
			}
			if f.broker.Active("a") {
				t.Fatal("pair still registered after close")
			}
			// The agent can be paired again.
			aux2, ag2 := f.dial(t, "aux"), f.dial(t, "agent:a")
			att2 := aux2.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)
			wantOK(t, "connect again", await(t, ag2.send(t, "bus.connect", `{}`)))
			wantOK(t, "attach again", await(t, att2))
			line(t, aux2, ag2, "again")
		})
	}
}

func TestFirstSideTimesOut(t *testing.T) {
	f := newFixture(t, 150*time.Millisecond)
	aux := f.dial(t, "aux")
	if r := await(t, aux.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)); r.code() != "E_UNAVAILABLE" {
		t.Fatalf("lonely attach: %+v code %q", r, r.code())
	}
	ag := f.dial(t, "agent:a")
	if r := await(t, ag.send(t, "bus.connect", `{}`)); r.code() != "E_UNAVAILABLE" {
		t.Fatalf("lonely connect: code %q", r.code())
	}
	// After an error the connection is still core.v1.
	if r := await(t, aux.send(t, "health.ping", `{}`)); r.Error != nil {
		t.Fatalf("health.ping after timeout: %q", r.code())
	}
}

func TestReattachReplaces(t *testing.T) {
	f := newFixture(t, 2*time.Second)
	// A waiting attach is replaced.
	aux0 := f.dial(t, "aux")
	att0 := aux0.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)
	time.Sleep(50 * time.Millisecond)
	aux1, ag := f.dial(t, "aux"), f.dial(t, "agent:a")
	att1 := aux1.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)
	if r := await(t, att0); r.code() != "E_UNAVAILABLE" {
		t.Fatalf("replaced waiting attach: code %q", r.code())
	}
	wantOK(t, "connect", await(t, ag.send(t, "bus.connect", `{}`)))
	wantOK(t, "attach 1", await(t, att1))
	line(t, aux1, ag, "one")

	// A live relay is replaced: both of its ends close.
	aux2 := f.dial(t, "aux")
	att2 := aux2.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)
	wantClosed(t, aux1, "old aux side")
	wantClosed(t, ag, "old agent side")
	ag2 := f.dial(t, "agent:a")
	wantOK(t, "connect 2", await(t, ag2.send(t, "bus.connect", `{}`)))
	wantOK(t, "attach 2", await(t, att2))
	line(t, ag2, aux2, "two")
}

func TestWrongLaunchRefused(t *testing.T) {
	f := newFixture(t, 2*time.Second)
	aux := f.dial(t, "aux")
	for _, params := range []string{
		`{"agent":"a","launch_id":"L-b"}`, // b's launch
		`{"agent":"a","launch_id":"L-x"}`, // unknown
	} {
		if r := await(t, aux.send(t, "bus.attach", params)); r.code() != "E_NOT_FOUND" {
			t.Fatalf("attach %s: code %q", params, r.code())
		}
	}
	for _, params := range []string{`{"agent":"a"}`, `{"agent":"../x","launch_id":"L-a"}`, `{"agent":"a","launch_id":"L-a","extra":1}`} {
		if r := await(t, aux.send(t, "bus.attach", params)); r.code() != "E_BAD_REQUEST" {
			t.Fatalf("attach %s: code %q", params, r.code())
		}
	}
	f.mu.Lock()
	delete(f.run, "L-a") // the launch exited
	f.mu.Unlock()
	if r := await(t, aux.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)); r.code() != "E_NOT_FOUND" {
		t.Fatalf("attach to exited launch: code %q", r.code())
	}
	// Only aux may attach, only agents may connect.
	if r := await(t, f.dial(t, "agent:a").send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)); r.code() != "E_FORBIDDEN" {
		t.Fatalf("agent attach: code %q", r.code())
	}
	if r := await(t, aux.send(t, "bus.connect", `{}`)); r.code() != "E_FORBIDDEN" {
		t.Fatalf("aux connect: code %q", r.code())
	}
}

func TestAgentCannotConnectAsAnother(t *testing.T) {
	f := newFixture(t, 300*time.Millisecond)
	aux, b := f.dial(t, "aux"), f.dial(t, "agent:b")
	// The agent id is never taken from params.
	if r := await(t, b.send(t, "bus.connect", `{"agent":"a"}`)); r.code() != "E_BAD_REQUEST" {
		t.Fatalf("connect with agent param: code %q", r.code())
	}
	att := aux.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)
	con := b.send(t, "bus.connect", `{}`)
	if r := await(t, att); r.code() != "E_UNAVAILABLE" {
		t.Fatalf("a's attach paired with b: code %q", r.code())
	}
	if r := await(t, con); r.code() != "E_UNAVAILABLE" {
		t.Fatalf("b's connect paired: code %q", r.code())
	}
	// A second connection of the same agent while one waits is refused.
	f2 := newFixture(t, 2*time.Second)
	first := f2.dial(t, "agent:a").send(t, "bus.connect", `{}`)
	time.Sleep(50 * time.Millisecond)
	if r := await(t, f2.dial(t, "agent:a").send(t, "bus.connect", `{}`)); r.code() != "E_CONFLICT" {
		t.Fatalf("second connect: code %q", r.code())
	}
	aux2 := f2.dial(t, "aux")
	wantOK(t, "attach", await(t, aux2.send(t, "bus.attach", `{"agent":"a","launch_id":"L-a"}`)))
	wantOK(t, "first connect", await(t, first))
}
