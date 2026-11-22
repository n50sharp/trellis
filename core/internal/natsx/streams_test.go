package natsx

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"trellis.dev/core/internal/envelope"
)

const helperEnv = "NATSX_TEST_HELPER"

// TestMain re-executes the test binary as the durability helper when helperEnv is set.
func TestMain(m *testing.M) {
	if os.Getenv(helperEnv) == "publish100" {
		os.Exit(helperPublish100(os.Getenv("NATSX_TEST_DIR")))
	}
	os.Exit(m.Run())
}

func cmdEnv(i int) envelope.Envelope {
	return envelope.Envelope{V: 1, Realm: "r1", Epoch: 1, MsgID: fmt.Sprintf("cmd-%03d", i),
		Sender: "overlord", Seq: int64(i + 1), Kind: "node.ping", Origin: "core", Sig: "x"}
}

// helperPublish100 starts the server, publishes 100 acknowledged commands for m1, says so on
// stdout and waits to be killed.
func helperPublish100(dir string) int {
	f := newFakeNet()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Println("ERR", err)
		return 1
	}
	s, err := Start(Config{StateDir: dir, Listener: ln, WhoIs: f.whois, Lookup: f.lookup})
	if err != nil {
		fmt.Println("ERR", err)
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if _, err := s.EnsureMinionStream(ctx, "m1"); err != nil {
		fmt.Println("ERR", err)
		return 1
	}
	for i := 0; i < 100; i++ {
		ack, err := s.PublishCommand(ctx, "m1", cmdEnv(i))
		if err != nil || ack.Duplicate {
			fmt.Println("ERR", i, err)
			return 1
		}
	}
	fmt.Println("ACKED 100")
	select {}
}

func TestEnsureMinionStreamSettings(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	ctx := context.Background()
	c, err := s.EnsureMinionStream(ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.EnsureMinionStream(ctx, "m1"); err != nil {
		t.Fatalf("second ensure: %v", err)
	}
	js, _ := s.JetStream()
	st, err := js.Stream(ctx, StreamName("m1"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := st.CachedInfo().Config
	if cfg.Storage != jetstream.FileStorage || cfg.Duplicates != DuplicateWindow || cfg.MaxAge != CmdMaxAge ||
		len(cfg.Subjects) != 1 || cfg.Subjects[0] != "trellis.v1.m.m1.cmd.>" {
		t.Fatalf("stream config %+v", cfg)
	}
	cc := c.CachedInfo().Config
	if cc.AckPolicy != jetstream.AckExplicitPolicy || cc.AckWait != CmdAckWait || cc.Durable != "m1" {
		t.Fatalf("consumer config %+v", cc)
	}
	if !s.NATS().JetStreamConfig().SyncAlways {
		t.Fatal("JetStream SyncAlways is off")
	}
	if _, err := s.EnsureMinionStream(ctx, "bad.id"); err == nil {
		t.Fatal("invalid node id accepted")
	}
	if _, err := PublishEnvelope(ctx, js, CmdSubject("m1", "x"), envelope.Envelope{}); err == nil {
		t.Fatal("envelope without msg_id published")
	}
}

func TestMinionConsumesOnlyItsOwnStream(t *testing.T) {
	f := newFakeNet()
	s := startServer(t, t.TempDir(), f)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	f.register("nodekey:a", "nodeA", true)
	f.register("nodekey:b", "nodeB", true)
	for _, id := range []string{"nodeA", "nodeB"} {
		if _, err := s.EnsureMinionStream(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 3; i++ {
		if _, err := s.PublishCommand(ctx, "nodeA", cmdEnv(i)); err != nil {
			t.Fatal(err)
		}
	}
	a, _, err := connectNode(t, s, f, "nodekey:a", "nodeA", TagMinion)
	if err != nil {
		t.Fatal(err)
	}
	ajs, _ := jetstream.New(a)
	got := drain(t, ctx, ajs, "nodeA", 3)
	if len(got) != 3 {
		t.Fatalf("got %d commands", len(got))
	}

	b, _, err := connectNode(t, s, f, "nodekey:b", "nodeB", TagMinion)
	if err != nil {
		t.Fatal(err)
	}
	bjs, _ := jetstream.New(b)
	short, cancel2 := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel2()
	if _, err := MinionConsumer(short, bjs, "nodeA"); err == nil {
		t.Fatal("node B bound node A's consumer")
	}
}

// drain pulls from id's consumer until want distinct msg ids or no more arrive; it acks each one
// and fails on a duplicate delivery.
func drain(t *testing.T, ctx context.Context, js jetstream.JetStream, id string, want int) map[string]bool {
	t.Helper()
	c, err := MinionConsumer(ctx, js, id)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for len(seen) < want {
		batch, err := c.Fetch(want-len(seen), jetstream.FetchMaxWait(2*time.Second))
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for m := range batch.Messages() {
			n++
			mid := m.Headers().Get("Nats-Msg-Id")
			if seen[mid] {
				t.Fatalf("duplicate delivery of %s", mid)
			}
			seen[mid] = true
			if err := m.DoubleAck(ctx); err != nil {
				t.Fatal(err)
			}
		}
		if n == 0 {
			break
		}
	}
	return seen
}

// Scenario 7: 100 acknowledged commands survive a hard kill of the server process.
func TestDurableAfterHardKill(t *testing.T) {
	dir := t.TempDir()
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	cmd.Env = append(os.Environ(), helperEnv+"=publish100", "NATSX_TEST_DIR="+dir)
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	line := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(out)
		for sc.Scan() {
			if l := sc.Text(); strings.HasPrefix(l, "ACKED") || strings.HasPrefix(l, "ERR") {
				line <- l
				return
			}
		}
		line <- "EOF"
	}()
	select {
	case l := <-line:
		if l != "ACKED 100" {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			t.Fatalf("helper: %s", l)
		}
	case <-time.After(60 * time.Second):
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		t.Fatal("helper did not publish in time")
	}
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()

	f := newFakeNet()
	f.register("nodekey:m1", "m1", true)
	s := startServer(t, dir, f)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if _, err := s.EnsureMinionStream(ctx, "m1"); err != nil {
		t.Fatal(err)
	}
	ack, err := s.PublishCommand(ctx, "m1", cmdEnv(5))
	if err != nil {
		t.Fatal(err)
	}
	if !ack.Duplicate {
		t.Fatal("republish of a stored msg id inside the window was not dropped")
	}
	nc, _, err := connectNode(t, s, f, "nodekey:m1", "m1", TagMinion)
	if err != nil {
		t.Fatal(err)
	}
	js, _ := jetstream.New(nc)
	got := drain(t, ctx, js, "m1", 101)
	if len(got) != 100 {
		t.Fatalf("after hard kill: %d of 100 commands", len(got))
	}
	for i := 0; i < 100; i++ {
		if !got[cmdEnv(i).MsgID] {
			t.Fatalf("missing %s", cmdEnv(i).MsgID)
		}
	}
}
