package natsx

import (
	"bufio"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestStartSetsLimits(t *testing.T) {
	s := startServer(t, t.TempDir(), newFakeNet())
	v, err := s.NATS().Varz(nil)
	if err != nil {
		t.Fatalf("Varz: %v", err)
	}
	if v.MaxPending != 8<<20 {
		t.Fatalf("MaxPending = %d, want %d", v.MaxPending, 8<<20)
	}
	if got := s.NATS().JetStreamConfig().MaxMemory; got != 64<<20 {
		t.Fatalf("JetStream MaxMemory = %d, want %d", got, 64<<20)
	}
	if s.opts.WriteDeadline != 2*time.Second {
		t.Fatalf("WriteDeadline = %v, want 2s", s.opts.WriteDeadline)
	}
}

func TestSlowConsumerCutUnder16MiB(t *testing.T) {
	f := newFakeNet()
	f.register("nodekey:slow", "nodeSlow", true)
	s := startServer(t, t.TempDir(), f)

	d := dialer{f, ident{"nodekey:slow", []string{TagMinion}}}
	c, err := d.Dial("tcp", s.Addr().String())
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	t.Cleanup(func() { _ = c.Close() })

	if err := c.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatalf("SetDeadline: %v", err)
	}
	br := bufio.NewReader(c)
	infoLine, err := br.ReadString('\n')
	if err != nil || !strings.HasPrefix(infoLine, "INFO ") {
		t.Fatalf("read INFO: line=%q err=%v", infoLine, err)
	}
	cmd := "CONNECT {\"verbose\":false,\"pedantic\":false,\"protocol\":1}\r\nSUB trellis.v1.m.nodeSlow.live.input 1\r\nPING\r\n"
	if _, err := c.Write([]byte(cmd)); err != nil {
		t.Fatalf("write CONNECT/SUB/PING: %v", err)
	}
	for {
		line, err := br.ReadString('\n')
		if err != nil {
			t.Fatalf("read until PONG: %v", err)
		}
		if strings.HasPrefix(line, "PONG") {
			break
		}
	}
	_ = c.SetDeadline(time.Time{})

	ov, err := s.Connect()
	if err != nil {
		t.Fatalf("Connect: %v", err)
	}

	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)

	payload := make([]byte, 300<<10)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if err := ov.Publish("trellis.v1.m.nodeSlow.live.input", payload); err != nil {
			t.Fatalf("Publish: %v", err)
		}
		_ = ov.Flush()
		if s.NATS().NumSlowConsumers() > 0 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	if got := s.NATS().NumSlowConsumers(); got < 1 {
		t.Fatalf("NumSlowConsumers = %d, want >= 1", got)
	}

	runtime.GC()
	runtime.ReadMemStats(&after)
	if after.HeapAlloc > before.HeapAlloc {
		growth := int64(after.HeapAlloc - before.HeapAlloc)
		if growth >= 16<<20 {
			t.Fatalf("HeapAlloc grew by %d bytes, want < %d", growth, 16<<20)
		}
	}
}
