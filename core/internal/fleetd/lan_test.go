package fleetd

// A group on a plain local network: real cores with real lannet nodes on 127.0.0.1, no Tailscale code started
// (docs/v1.5.0/ax20-tailscale-optional.md sections D1 and D3, card ax24).

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/lannet"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

var lanNets = []netip.Prefix{netip.MustParsePrefix("192.168.77.0/24")}

// lanNode is a real lannet.Node whose main machine listens on free ports of 127.0.0.1 in place of the two fixed ones, and
// which asks no name lookup, so a test needs no network and no free port 4443.
type lanNode struct {
	*lannet.Node
	main *lanMain
	down *atomic.Bool // a machine: the main machine does not answer
}

func (n *lanNode) LocalName(context.Context) string { return "" }

func (n *lanNode) Self() tailnet.Peer {
	p := n.Node.Self()
	p.Addrs = *n.main.addrs.Load()
	return p
}

func (n *lanNode) Listen(network, addr string) (net.Listener, error) {
	ln, err := n.Node.Listen(network, "127.0.0.1:0")
	if err == nil {
		n.main.ports.Store(strings.TrimPrefix(addr, ":"), ln.Addr().(*net.TCPAddr).AddrPort().String())
	}
	return ln, err
}

func (n *lanNode) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	if n.down != nil && n.down.Load() {
		return nil, errors.New("no route to host")
	}
	_, port, _ := net.SplitHostPort(addr)
	return n.Node.Dial(ctx, network, n.main.at(port))
}

type lanMain struct {
	*side
	cert  *lannet.Cert
	ports sync.Map // fixed port -> 127.0.0.1:<free port>
	addrs atomic.Pointer[[]netip.Addr]
}

func (m *lanMain) at(port string) string { v, _ := m.ports.Load(port); s, _ := v.(string); return s }

func (m *lanMain) setAddrs(as ...string) {
	out := []netip.Addr{}
	for _, a := range as {
		out = append(out, netip.MustParseAddr(a))
	}
	m.addrs.Store(&out)
}

func (m *lanMain) rows(t *testing.T) int {
	t.Helper()
	l, err := m.rt.reg.List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return len(l)
}

// startLanMain starts the main machine of a local group on a computer called host, with the repo's policy.
func startLanMain(t *testing.T, host string, mod func(*lanMain, *Config)) *lanMain {
	t.Helper()
	m := &lanMain{side: newSide(t, tailnet.NewFakeNet(), host, "")}
	m.setAddrs("127.0.0.1")
	b, err := policy.LoadBundleFromDir(filepath.Join("..", "..", "..", "policy"))
	if err != nil {
		t.Fatal(err)
	}
	eng, err := policy.NewEngine(b)
	if err != nil {
		t.Fatal(err)
	}
	rec, err := audit.NewRecorder(m.led)
	if err != nil {
		t.Fatal(err)
	}
	if m.cert, err = lannet.NewCert(m.dir, lannet.MachineName(host), lanNets, nil); err != nil {
		t.Fatal(err)
	}
	if err := m.start(t, realm.RoleOverlord, func(c *Config) {
		c.Local, c.Host, c.PageCert = true, host, m.cert
		c.Policy, c.Recorder, c.RequireCred = eng, rec, true
		c.NewNode = func(tc tailnet.Config) (tailnet.Node, error) {
			n, err := lannet.New(lannet.Config{StateDir: m.dir, Main: true, Name: tc.Hostname, Networks: lanNets})
			if err != nil {
				return nil, err
			}
			return &lanNode{Node: n, main: m}, nil
		}
		if mod != nil {
			mod(m, c)
		}
	}); err != nil {
		t.Fatal(err)
	}
	return m
}

type lanMachine struct {
	*side
	main  *lanMain
	down  atomic.Bool
	built atomic.Int32 // how often the runtime asked for a node
}

// newLanMachine makes a machine that holds the pin of m (with key as the main machine's key; "" = the right one) and invite.
func newLanMachine(t *testing.T, m *lanMain, host, key, invite string) *lanMachine {
	t.Helper()
	c := &lanMachine{side: newSide(t, tailnet.NewFakeNet(), host, ""), main: m}
	self := m.rt.node.Self()
	if key == "" {
		key = self.NodeKey
	}
	pin := filepath.Join(t.TempDir(), "pin.json")
	if err := realm.Export(pin, m.rt.ident, key, "127.0.0.1", self.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(c.dir, pin, false); err != nil {
		t.Fatal(err)
	}
	if _, err := NodePub(c.dir); err != nil { // makes <state>/fleetd
		t.Fatal(err)
	}
	if invite != "" {
		if err := os.WriteFile(filepath.Join(c.dir, "fleetd", inviteFile), []byte(invite+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return c
}

func (c *lanMachine) node(name string) (*lanNode, error) {
	pin := func() lannet.Pin { p := LocalPin(c.dir)(); p.Host = ""; return p } // no name: no lookup on a real network
	n, err := lannet.New(lannet.Config{StateDir: c.dir, Name: name, Pin: pin, Port: portOf(c.main.at(PortFrontDoor))})
	return &lanNode{Node: n, main: c.main, down: &c.down}, err
}

func portOf(hostport string) string { _, p, _ := net.SplitHostPort(hostport); return p }

func (c *lanMachine) run(t *testing.T, mod func(*Config)) {
	t.Helper()
	if err := c.start(t, realm.RoleMinion, func(cfg *Config) {
		cfg.Local, cfg.Host, cfg.RequireCred = true, "Laptop.lan", true
		cfg.NewNode = func(tc tailnet.Config) (tailnet.Node, error) {
			c.built.Add(1)
			return c.node(tc.Hostname)
		}
		if mod != nil {
			mod(cfg)
		}
	}); err != nil {
		t.Fatal(err)
	}
}

func mint(t *testing.T, m *lanMain, ttl time.Duration) string {
	t.Helper()
	tok, err := m.rt.reg.MintInvite(context.Background(), ttl)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func status(t *testing.T, s *side) Status {
	t.Helper()
	st, err := s.rt.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return st
}

// lanGet asks the front door; dial nil = a plain connection to its real port.
func lanGet(t *testing.T, m *lanMain, method, url, accept string, dial func(context.Context, string, string) (net.Conn, error)) (int, string, http.Header, *tls.ConnectionState) {
	t.Helper()
	ca, err := m.cert.CertFile()
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(ca)
	if dial == nil {
		dial = func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, m.at(PortFrontDoor))
		}
	}
	cl := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{DisableKeepAlives: true, DialContext: dial, TLSClientConfig: &tls.Config{RootCAs: pool}}}
	req, err := http.NewRequest(method, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	resp, err := cl.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b), resp.Header, resp.TLS
}

func TestLocalGroupJoinsAndLinks(t *testing.T) {
	m := startLanMain(t, "NGOM-PC", nil)
	c := newLanMachine(t, m, "laptop", "", mint(t, m, time.Hour))
	c.run(t, nil)
	waitUp(t, c.side)

	nodes, err := m.rt.reg.List(context.Background())
	if err != nil || len(nodes) != 1 || !strings.HasPrefix(nodes[0].TailnetNodeKey, "lan:") || nodes[0].Host != "laptop" || nodes[0].NodeID != selfID(c.side) {
		t.Fatalf("registry = %+v, %v; want the machine laptop by its link key", nodes, err)
	}
	// One command there, and its answer back.
	answers, stop := m.rt.Subscribe([]string{"hello"})
	defer stop()
	c.rt.OnKind("node.ping", func(env envelope.Envelope, _ fleet.Msg) error {
		_, err := c.rt.Send(context.Background(), "admin", SendParams{Kind: "hello", Payload: json.RawMessage(`{"node_id":"answer-7","os":"linux","versions":{"core":"t"}}`)})
		return err
	})
	if _, err := m.rt.Send(context.Background(), "admin", SendParams{Kind: "node.ping", To: nodes[0].NodeID, Payload: json.RawMessage(`{"nonce":"x"}`)}); err != nil {
		t.Fatal(err)
	}
	for late := time.After(10 * time.Second); ; {
		select {
		case d := <-answers:
			if d.From == nodes[0].NodeID && strings.Contains(string(d.Envelope.Payload), "answer-7") {
				goto answered
			}
		case <-late:
			t.Fatal("no answer to the command")
		}
	}
answered:
	if st := status(t, c.side); st.Network != "local" || st.OverlordAddr != "127.0.0.1" || st.OverlordHost != "ngom-pc" || st.NotConnected != "" {
		t.Fatalf("machine status = %+v", st)
	}
	if st := status(t, m.side); st.Network != "local" || st.OverlordAddr != "" || st.State != string(realm.StateActive) {
		t.Fatalf("main machine status = %+v", st)
	}
	for _, s := range []*side{m.side, c.side} { // Tailscale keeps its state there from its first start
		if _, err := os.Stat(filepath.Join(s.dir, "tailnet")); !os.IsNotExist(err) {
			t.Fatalf("%s has a tailnet folder (%v)", s.led.NodeID(), err)
		}
	}
}

// refused runs a machine with invite and checks that it left nothing on the main machine.
func refused(t *testing.T, m *lanMain, invite string) {
	t.Helper()
	rows, before := m.rows(t), ledgerLen(t, m.side)
	c := newLanMachine(t, m, "stranger", "", invite)
	c.run(t, nil)
	waitState(t, c.side, StateDenied)
	if why := c.rt.mnx.st.Load()[1]; why != "invite_required" {
		t.Fatalf("reason %q, want invite_required", why)
	}
	if got := m.rows(t); got != rows {
		t.Fatalf("the refused machine left a row: %d, want %d", got, rows)
	}
	if got := ledgerLen(t, m.side); got != before {
		t.Fatalf("the refused machine left %d ledger events", got-before)
	}
}

func ledgerLen(t *testing.T, s *side) int {
	t.Helper()
	evs, err := s.led.Read(1, 100000)
	if err != nil {
		t.Fatal(err)
	}
	return len(evs)
}

func TestNoInviteIsRefusedAndLeavesNoRow(t *testing.T) { refused(t, startLanMain(t, "main", nil), "") }

func TestExpiredInviteIsRefused(t *testing.T) {
	m := startLanMain(t, "main", nil)
	refused(t, m, mint(t, m, time.Nanosecond))
	// A used one too; and the machine that used it joins again without one.
	tok := mint(t, m, time.Hour)
	c := newLanMachine(t, m, "laptop", "", tok)
	c.run(t, nil)
	waitUp(t, c.side)
	refused(t, m, tok)
	c.stop()
	if err := os.Remove(filepath.Join(c.dir, cred.Dir, cred.CredFile)); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	c.run(t, nil)
	waitUp(t, c.side)
}

func TestPlainHttpServesOnlyGet(t *testing.T) {
	get := t.TempDir()
	if err := os.WriteFile(filepath.Join(get, "install.ps1"), []byte("the file"), 0o600); err != nil {
		t.Fatal(err)
	}
	m := startLanMain(t, "main", func(_ *lanMain, c *Config) { c.GetDir = get })
	const page = "text/html,application/xhtml+xml"
	for _, c := range []struct {
		method, path, accept string
		code                 int
		location             string
	}{
		{"GET", "/get/install.ps1", "", 200, ""},
		{"GET", "/get/install.ps1", page, 200, ""},
		{"GET", "/mission/?x=1", page, http.StatusPermanentRedirect, "https://192.168.77.5:4443/mission/?x=1"},
		{"GET", "/v1/realm", page, http.StatusPermanentRedirect, "https://192.168.77.5:4443/v1/realm"},
		{"GET", "/v1/realm", "", 400, ""},
		{"GET", "/v1/node", "", 400, ""},
		{"GET", "/mission/", "", 400, ""},
		{"POST", "/v1/join", "", 400, ""},
		{"POST", "/get/install.ps1", page, 400, ""},
		{"GET", "/getaway", "", 400, ""},
	} {
		code, body, hdr, _ := lanGet(t, m, c.method, "http://192.168.77.5:4443"+c.path, c.accept, nil)
		if code != c.code || hdr.Get("Location") != c.location || code == 200 && body != "the file" {
			t.Errorf("plain %s %s (Accept %q) = %d %q %q, want %d %q", c.method, c.path, c.accept, code, hdr.Get("Location"), body, c.code, c.location)
		}
	}
	if m.at("443") != "" {
		t.Error("a local group opened port 443")
	}
}

func TestRealmStatusNeedsALinkCaller(t *testing.T) {
	m := startLanMain(t, "NGOM-PC", nil)
	st := m.rt.RealmStatus()
	code, body, _, cs := lanGet(t, m, "GET", "https://ngom-pc/v1/realm", "", nil) // a browser: https, no link key
	if code != http.StatusForbidden || strings.Contains(body, st.RealmID) {
		t.Fatalf("a caller without a key got %d %s", code, body)
	}
	sum := sha256.Sum256(cs.PeerCertificates[0].Raw)
	if got := strings.ReplaceAll(st.PageFingerprint, " ", ""); got != strings.ToUpper(hex.EncodeToString(sum[:])) {
		t.Fatalf("page_fingerprint %q is not the one of the page certificate served", st.PageFingerprint)
	}
	n, err := newLanMachine(t, m, "laptop", "", "").node("laptop")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = n.Close() })
	code, body, _, _ = lanGet(t, m, "GET", "http://127.0.0.1:4443/v1/realm", "", n.Dial)
	var got RealmStatus
	if err := json.Unmarshal([]byte(body), &got); err != nil || code != 200 || got.RealmID != st.RealmID || got.Network != "local" {
		t.Fatalf("a link caller got %d %s (%v)", code, body, err)
	}
}

func TestWrongMainMachineKeyIsRejected(t *testing.T) {
	m := startLanMain(t, "main", nil)
	c := newLanMachine(t, m, "laptop", "lan:"+strings.Repeat("ab", 32), mint(t, m, time.Hour))
	c.run(t, nil)
	waitFor(t, "peer_rejected", func() bool { return c.count(t, events.KindPeerRejected) > 0 })
	time.Sleep(time.Second) // it goes on trying; the ledger does not fill
	if n := c.count(t, events.KindPeerRejected); n != 1 {
		t.Fatalf("%d peer_rejected events within a minute, want 1", n)
	}
	evs, _ := c.led.Read(1, 100000)
	for _, e := range evs {
		if e.Kind == events.KindPeerRejected && (!strings.Contains(string(e.Payload), `"impostor"`) || !strings.Contains(string(e.Payload), "does not have the main machine's key")) {
			t.Fatalf("event = %s", e.Payload)
		}
	}
	if st := status(t, c.side); st.Link == "up" || st.State != StateNotConnected {
		t.Fatalf("status = %+v", st)
	}
}

func TestStrangersDoNotFillTheLedger(t *testing.T) {
	m := startLanMain(t, "main", nil)
	before := m.count(t, events.KindPeerRejected)
	var wg sync.WaitGroup
	var reached atomic.Int32
	for range 200 {
		wg.Go(func() {
			nc, err := net.Dial("tcp", m.at(PortNATS))
			if err != nil {
				t.Error(err)
				return
			}
			defer nc.Close()
			_ = nc.SetDeadline(time.Now().Add(10 * time.Second))
			_, _ = io.WriteString(nc, "CONNECT {}\r\nPING\r\n")
			if b, _ := io.ReadAll(nc); strings.Contains(string(b), "INFO") {
				reached.Add(1)
			}
		})
	}
	wg.Wait()
	if n := reached.Load(); n != 0 {
		t.Errorf("%d callers without a key reached NATS", n)
	}
	// Anybody can make a link key. One that no machine of the group has is counted with them.
	n, err := newLanMachine(t, m, "stranger", "", "").node("stranger")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = n.Close() })
	for range 5 {
		if nc, err := nats.Connect("nats://127.0.0.1:"+PortNATS, nats.NoReconnect(), nats.SetCustomDialer(dialOnce(func() (net.Conn, error) {
			return n.Dial(context.Background(), "tcp", "127.0.0.1:"+PortNATS)
		}))); err == nil {
			nc.Close()
			t.Fatal("a key of no machine was let in")
		}
	}
	waitFor(t, "one event", func() bool { return m.count(t, events.KindPeerRejected) > before })
	time.Sleep(time.Second) // five rounds of the loop that writes it
	if got := m.count(t, events.KindPeerRejected) - before; got != 1 {
		t.Fatalf("%d peer_rejected events, want 1", got)
	}
}

func TestLocalMinionSaysCannotReach(t *testing.T) {
	m := startLanMain(t, "NGOM-PC", nil)
	c := newLanMachine(t, m, "laptop", "", mint(t, m, time.Hour))
	c.down.Store(true)
	c.run(t, func(cfg *Config) { cfg.RejoinAfter, cfg.RejoinEvery = 1, time.Millisecond })
	const want = "Cannot reach the main machine at 127.0.0.1 (ngom-pc). Check that it is switched on and on the same network. Kheira keeps trying."
	waitState(t, c.side, StateNotConnected)
	st := status(t, c.side)
	if st.NotConnected != want {
		t.Fatalf("not_connected = %q", st.NotConnected)
	}
	if b, _ := json.Marshal(st); strings.Contains(strings.ToLower(string(b)), "tailnet") {
		t.Fatalf("the word tailnet in the status of a local group: %s", b)
	}
	time.Sleep(500 * time.Millisecond) // several failed tries
	if n := c.built.Load(); n != 1 {
		t.Fatalf("the node was built %d times: the tailnet rejoin ran", n)
	}
	c.down.Store(false)
	waitUp(t, c.side)
	if st := status(t, c.side); st.NotConnected != "" || st.State != StateConnected {
		t.Fatalf("after the link is up: %q %q", st.State, st.NotConnected)
	}
}

func TestMainMachineNameIsTheComputersName(t *testing.T) {
	m := startLanMain(t, "NGOM-PC", nil)
	if st := m.rt.RealmStatus(); st.Host != "ngom-pc" || st.Network != "local" || st.FrontURL != "https://ngom-pc:4443" || st.HTTPSNote != "" {
		t.Fatalf("status = %+v", st)
	}
}

// While no address is inside the networks (the cable is out) the page certificate stays: no address change is recorded.
func TestNoAddressIsNoAddressChange(t *testing.T) {
	m := startLanMain(t, "main", func(m *lanMain, _ *Config) { m.setAddrs("192.168.77.5") })
	first := m.rt.RealmStatus().PageFingerprint
	if first == "" {
		t.Fatal("no page certificate")
	}
	m.setAddrs()
	time.Sleep(700 * time.Millisecond) // three rounds
	if from, _ := m.cert.LastChange(); from != "" || m.rt.RealmStatus().PageFingerprint != first {
		t.Fatalf("no address was taken for a change from %q", from)
	}
	m.setAddrs("192.168.77.6")
	waitFor(t, "a certificate for the new address", func() bool { return m.rt.RealmStatus().PageFingerprint != first })
	if from, _ := m.cert.LastChange(); from != "192.168.77.5" {
		t.Fatalf("changed from %q", from)
	}
}
