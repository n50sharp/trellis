package lannet

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/tailnet"
)

const testNet = "192.168.77.0/24"

// noNames stands in for the system's name lookup, so no test asks a real network.
func noNames(context.Context, string) ([]netip.Addr, error) { return nil, errors.New("no such name") }

func newMain(t *testing.T) *Node {
	t.Helper()
	n, err := New(Config{StateDir: t.TempDir(), Main: true, Name: "NGOM-PC", Networks: []netip.Prefix{netip.MustParsePrefix(testNet)}})
	if err != nil {
		t.Fatalf("New main: %v", err)
	}
	n.lookup = noNames
	t.Cleanup(func() { _ = n.Close() })
	return n
}

func newMachine(t *testing.T, port string, pin func() Pin) *Node {
	t.Helper()
	n, err := New(Config{StateDir: t.TempDir(), Name: "laptop.lan", Pin: pin, Port: port})
	if err != nil {
		t.Fatalf("New machine: %v", err)
	}
	n.lookup = noNames
	t.Cleanup(func() { _ = n.Close() })
	return n
}

func pinTo(main *Node, addrs ...string) func() Pin {
	p := Pin{NodeKey: main.Self().NodeKey, Host: "ngom-pc"}
	for _, a := range addrs {
		p.Addrs = append(p.Addrs, netip.MustParseAddr(a))
	}
	return func() Pin { return p }
}

func listen(t *testing.T, n *Node, addr string) (net.Listener, string) {
	t.Helper()
	ln, err := n.Listen("tcp", addr)
	if err != nil {
		t.Fatalf("Listen %s: %v", addr, err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	_, port, err := net.SplitHostPort(ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	return ln, port
}

func testCtx(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("not within 5 seconds: %s", what)
}

// pageCert is a page certificate as the one of ax23: ECDSA, nothing to do with a link key.
func pageCert(t *testing.T) (*x509.Certificate, func(*tls.ClientHelloInfo) (*tls.Certificate, error)) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tpl := &x509.Certificate{SerialNumber: big.NewInt(7), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), DNSNames: []string{"ngom-pc"}}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	c := &tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
	return leaf, func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return c, nil }
}

// wrapped hides the connection of Listen in another one, as the front door's sniffing listener does.
type wrapped struct{ net.Listener }

func (w wrapped) Accept() (net.Conn, error) {
	c, err := w.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return struct{ net.Conn }{c}, nil
}

// serveTLS runs an http.Server with the main machine's TLS; every answer says who the caller is.
func serveTLS(t *testing.T, main *Node, ln net.Listener, page func(*tls.ClientHelloInfo) (*tls.Certificate, error)) {
	t.Helper()
	hs := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		p, err := main.WhoIs(q.Context(), q.RemoteAddr)
		if err != nil {
			_, _ = io.WriteString(w, "nobody")
			return
		}
		_, _ = io.WriteString(w, p.NodeKey+" "+p.Host+" "+strings.Join(p.Tags, ","))
	})}
	go func() { _ = hs.Serve(tls.NewListener(wrapped{ln}, main.ServerTLS(page))) }()
	t.Cleanup(func() { _ = hs.Close() })
}

func get(t *testing.T, tr *http.Transport, url string) string {
	t.Helper()
	defer tr.CloseIdleConnections()
	q, err := http.NewRequestWithContext(testCtx(t), http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	r, err := tr.RoundTrip(q)
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	defer r.Body.Close()
	b, err := io.ReadAll(r.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestLinkRoundTrip(t *testing.T) {
	main := newMain(t)
	ln, port := listen(t, main, "127.0.0.1:0")
	_, page := pageCert(t)
	serveTLS(t, main, ln, page)
	m := newMachine(t, port, pinTo(main, "127.0.0.1"))

	var from string
	body := get(t, &http.Transport{DialContext: func(ctx context.Context, _, addr string) (net.Conn, error) {
		c, err := m.Dial(ctx, "tcp", addr)
		if err == nil {
			from = c.LocalAddr().String()
			if p, werr := m.WhoIs(ctx, c.RemoteAddr().String()); werr != nil || p.NodeKey != main.Self().NodeKey || !p.HasTag(tailnet.TagOverlord) {
				t.Errorf("WhoIs of the dialled main machine = %+v, %v", p, werr)
			}
		}
		return c, err
	}}, "http://127.0.0.1:"+port+"/")
	if want := m.Self().NodeKey + " laptop " + tailnet.TagPending; body != want {
		t.Fatalf("the main machine saw %q, want %q", body, want)
	}
	if !strings.HasPrefix(m.Self().NodeKey, "lan:") || len(m.Self().NodeKey) != len("lan:")+64 {
		t.Fatalf("node key %q", m.Self().NodeKey)
	}
	eventually(t, "the note goes with the connection", func() bool {
		_, err := main.WhoIs(context.Background(), from)
		return err != nil
	})
}

func TestWrongPinRefused(t *testing.T) {
	main, other := newMain(t), newMain(t)
	ln, port := listen(t, main, "127.0.0.1:0")
	_, page := pageCert(t)
	serveTLS(t, main, ln, page)
	m := newMachine(t, port, pinTo(other, "127.0.0.1"))
	if c, err := m.Dial(testCtx(t), "tcp", "127.0.0.1:"+port); !errors.Is(err, tailnet.ErrImpostor) || c != nil {
		t.Fatalf("another machine's key: got a connection: %v, err %v, want ErrImpostor", c != nil, err)
	}

	// an https server that shows another kind of key has a wrong key as well; one that knows only its own protocol
	// names hangs up before it shows any key: no link, but nobody posed as the main machine either
	for _, c := range []struct {
		protos   []string
		impostor bool
	}{{nil, true}, {[]string{"h2", "http/1.1"}, false}} {
		other, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer other.Close()
		go func() {
			for {
				s, err := other.Accept()
				if err != nil {
					return
				}
				go func() {
					_ = tls.Server(s, &tls.Config{GetCertificate: page, NextProtos: c.protos}).Handshake()
					_ = s.Close()
				}()
			}
		}()
		if _, err := m.Dial(testCtx(t), "tcp", other.Addr().String()); err == nil || errors.Is(err, tailnet.ErrImpostor) != c.impostor {
			t.Fatalf("an https server with names %v: err %v, want ErrImpostor: %v", c.protos, err, c.impostor)
		}
	}
	none := newMachine(t, port, func() Pin { return Pin{} })
	if _, err := none.Dial(testCtx(t), "tcp", "127.0.0.1:"+port); err == nil {
		t.Fatal("a machine with no pinned key must not link to anybody")
	}
}

func TestPlainConnHasNoIdentity(t *testing.T) {
	main := newMain(t)
	ln, port := listen(t, main, "127.0.0.1:0")
	c, err := net.Dial("tcp", "127.0.0.1:"+port)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	s, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for _, a := range []string{s.RemoteAddr().String(), "127.0.0.1", "", "nonsense"} {
		if p, err := main.WhoIs(context.Background(), a); err == nil {
			t.Errorf("WhoIs(%q) = %+v, want an error", a, p)
		}
	}
}

// One address can hold two open connections (to 4443 and to 4222): then both must have proven the same key.
func TestSharedAddressNeedsOneKey(t *testing.T) {
	main := newMain(t)
	at := netip.MustParseAddrPort("192.168.77.5:40000")
	add := func(key string) *conn {
		c := &conn{Conn: &net.TCPConn{}, node: main, from: at}
		if key != "" {
			c.peer = &tailnet.Peer{NodeKey: key}
		}
		if !main.add(c) {
			t.Fatal("add")
		}
		return c
	}
	who := func() string { p, _ := main.WhoIs(context.Background(), at.String()); return p.NodeKey }
	add("lan:a")
	if who() != "lan:a" {
		t.Fatalf("one connection: %q", who())
	}
	for _, key := range []string{"", "lan:b"} {
		c := add(key)
		if who() != "" {
			t.Errorf("a second connection with key %q: got %q, want nobody", key, who())
		}
		main.forget(c)
	}
	same := add("lan:a")
	if who() != "lan:a" {
		t.Errorf("two connections of one machine: %q", who())
	}
	main.forget(same)
	if who() != "lan:a" {
		t.Errorf("closing one of two took the other's note: %q", who())
	}
}

// The same on real links: two machines behind one address, one on each port. The key goes to the right connection.
func TestTwoPortsOneCallerAddress(t *testing.T) {
	main := newMain(t)
	at := net.TCPAddrFromAddrPort(netip.MustParseAddrPort("192.168.77.9:5555"))
	link := func() (*Node, net.Conn) {
		raw, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		l := main.LinkListen(&listener{Listener: &from{raw, at}, node: main})
		t.Cleanup(func() { _ = l.Close() })
		_, port, _ := net.SplitHostPort(raw.Addr().String())
		m := newMachine(t, port, pinTo(main, "127.0.0.1"))
		if _, err := m.Dial(testCtx(t), "tcp", raw.Addr().String()); err != nil {
			t.Fatal(err)
		}
		c, err := l.Accept()
		if err != nil {
			t.Fatal(err)
		}
		return m, c
	}
	who := func() string { p, _ := main.WhoIs(context.Background(), at.String()); return p.NodeKey }
	a, _ := link()
	if who() != a.Self().NodeKey {
		t.Fatalf("the first machine is %q", who())
	}
	_, second := link()
	if who() != "" {
		t.Errorf("two machines at one address: %q, want nobody", who())
	}
	_ = second.Close()
	if who() != a.Self().NodeKey {
		t.Errorf("after the second one left: %q, want the first machine", who())
	}
}

// crypto/tls calls VerifyConnection before it checks the caller's signature, so a noted key is not proven yet.
func TestKeyIsNotTrustedBeforeTheProof(t *testing.T) {
	main := newMain(t)
	ln, port := listen(t, main, "127.0.0.1:0")
	m := newMachine(t, port, pinTo(main, "127.0.0.1"))
	base := main.ServerTLS(nil)
	var early error
	cfg := &tls.Config{GetConfigForClient: func(h *tls.ClientHelloInfo) (*tls.Config, error) {
		c, err := base.GetConfigForClient(h)
		if err != nil {
			return nil, err
		}
		note := c.VerifyConnection
		c.VerifyConnection = func(cs tls.ConnectionState) error {
			err := note(cs)
			_, early = main.WhoIs(context.Background(), h.Conn.RemoteAddr().String())
			return err
		}
		return c, nil
	}}
	go func() { _, _ = m.Dial(testCtx(t), "tcp", "127.0.0.1:"+port) }()
	c, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if err := tls.Server(c, cfg).HandshakeContext(testCtx(t)); err != nil {
		t.Fatal(err)
	}
	if early == nil {
		t.Error("WhoIs gave the key before the caller had proven it")
	}
	if p, err := main.WhoIs(context.Background(), c.RemoteAddr().String()); err != nil || p.NodeKey != m.Self().NodeKey {
		t.Errorf("after the handshake: %+v, %v", p, err)
	}
}

func TestBrowserHelloIsNotAskedForACertificate(t *testing.T) {
	main := newMain(t)
	ln, port := listen(t, main, "127.0.0.1:0")
	leaf, page := pageCert(t)
	serveTLS(t, main, ln, page)
	var asked atomic.Bool
	hello := func(protos ...string) (tls.ConnectionState, error) {
		asked.Store(false)
		d := tls.Dialer{Config: &tls.Config{InsecureSkipVerify: true, NextProtos: protos,
			GetClientCertificate: func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
				asked.Store(true)
				return &tls.Certificate{}, nil
			}}}
		c, err := d.DialContext(testCtx(t), "tcp", "127.0.0.1:"+port)
		if err != nil {
			return tls.ConnectionState{}, err
		}
		defer c.Close()
		return c.(*tls.Conn).ConnectionState(), nil
	}
	for _, protos := range [][]string{{"h2", "http/1.1"}, {"http/1.1"}, nil} {
		st, err := hello(protos...)
		if err != nil {
			t.Fatalf("hello %v: %v", protos, err)
		}
		if asked.Load() {
			t.Errorf("hello %v was asked for a certificate", protos)
		}
		if !st.PeerCertificates[0].Equal(leaf) {
			t.Errorf("hello %v did not get the page certificate", protos)
		}
	}
	st, err := hello(LinkProto) // the other way round: a link hello is asked, and its name is never confirmed
	if err != nil || !asked.Load() || st.NegotiatedProtocol != "" || st.Version != tls.VersionTLS13 || st.PeerCertificates[0].Equal(leaf) {
		t.Errorf("link hello: asked %v, name %q, version %x, err %v", asked.Load(), st.NegotiatedProtocol, st.Version, err)
	}
	if body := get(t, &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}, "https://127.0.0.1:"+port+"/"); body != "nobody" {
		t.Errorf("a browser is %q, want nobody", body)
	}
}

// from gives real connections another remote address: a test cannot call from outside the machine.
type from struct {
	net.Listener
	addr net.Addr
}

type fromConn struct {
	net.Conn
	addr net.Addr
}

func (c fromConn) RemoteAddr() net.Addr { return c.addr }

func (f *from) Accept() (net.Conn, error) {
	c, err := f.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return fromConn{c, f.addr}, nil
}

func TestOutsideNetworkIsClosed(t *testing.T) {
	main := newMain(t)
	cases := map[string]bool{
		"192.168.77.9": true, "127.0.0.1": true, "::1": true,
		"192.168.78.9": false, "8.8.8.8": false, "fd00::9": false, "fe80::9%eth9": false,
	}
	for _, a := range ownAddrs() { // also its own fe80:: address, which Windows may use for its own name
		cases[a.String()] = true
		if a.IsLinkLocalUnicast() {
			cases[a.WithZone("eth0").String()] = true
		}
	}
	for addr, in := range cases {
		t.Run(addr, func(t *testing.T) {
			raw, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			ln := &listener{Listener: &from{raw, net.TCPAddrFromAddrPort(netip.AddrPortFrom(netip.MustParseAddr(addr), 5555))}, node: main}
			defer ln.Close()
			got := make(chan net.Conn, 1)
			go func() {
				if c, err := ln.Accept(); err == nil {
					got <- c
				}
			}()
			c, err := net.Dial("tcp", raw.Addr().String())
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			closed := make(chan struct{})
			go func() { _, _ = c.Read(make([]byte, 1)); close(closed) }()
			select {
			case s := <-got:
				defer s.Close()
				if !in {
					t.Error("was let in")
				}
			case <-closed:
				if in {
					t.Error("was closed")
				}
			case <-time.After(5 * time.Second):
				t.Error("neither let in nor closed")
			}
		})
	}
}

func TestPublicRangeRefused(t *testing.T) {
	try := func(nets ...netip.Prefix) error {
		n, err := New(Config{StateDir: t.TempDir(), Main: true, Name: "ngom-pc", Networks: nets})
		if err == nil {
			_ = n.Close()
		}
		return err
	}
	p := netip.MustParsePrefix
	for _, bad := range []netip.Prefix{p("8.8.8.0/24"), p("0.0.0.0/0"), p("10.0.0.0/7"), p("172.16.0.0/11"), p("172.32.0.0/16"),
		p("192.168.0.0/15"), p("100.64.0.0/10"), p("127.0.0.0/8"), p("169.254.0.0/16"), p("fe80::/10"), p("2001:db8::/32"), p("::/0"), {}} {
		if try(bad) == nil {
			t.Errorf("range %v was accepted", bad)
		}
		if try(p("10.0.0.0/8"), bad) == nil {
			t.Errorf("range %v was accepted behind a good one", bad)
		}
	}
	if try() == nil {
		t.Error("a main machine with no range was accepted")
	}
	one := p("10.1.0.0/16")
	if try(one, one, one, one, one) == nil {
		t.Error("five ranges were accepted")
	}
	if err := try(p("10.0.0.0/8"), p("172.16.0.0/12"), p("192.168.1.0/24"), p("fc00::/7")); err != nil {
		t.Errorf("four private ranges: %v", err)
	}
	if err := try(p("fd12::/64")); err != nil {
		t.Errorf("a private IPv6 range: %v", err)
	}
}

func TestMachineNeedsNoNetworks(t *testing.T) {
	main := newMain(t)
	m := newMachine(t, "4443", pinTo(main, "127.0.0.1")) // fails here when a machine needs a range
	if err := m.Start(context.Background()); err != nil {
		t.Errorf("Start: %v", err)
	}
	if ln, err := m.Listen("tcp", "127.0.0.1:0"); err == nil {
		_ = ln.Close()
		t.Error("a machine opened a port")
	}
	if _, err := main.Dial(testCtx(t), "tcp", "127.0.0.1:1"); err == nil {
		t.Error("the main machine dialled")
	}
	if ps, err := main.Peers(testCtx(t)); err != nil || len(ps) != 0 {
		t.Errorf("Peers of the main machine = %v, %v", ps, err)
	}
	ok := Config{StateDir: t.TempDir(), Name: "laptop", Port: "4443", Pin: pinTo(main)}
	for what, change := range map[string]func(*Config){
		"a range on a machine": func(c *Config) { c.Networks = []netip.Prefix{netip.MustParsePrefix(testNet)} },
		"no pin":               func(c *Config) { c.Pin = nil },
		"no port":              func(c *Config) { c.Port = "" },
		"no name":              func(c *Config) { c.Name = "" },
		"no state folder":      func(c *Config) { c.StateDir = " " },
		"a pin on a main machine": func(c *Config) {
			c.Main, c.Networks = true, []netip.Prefix{netip.MustParsePrefix(testNet)}
		},
	} {
		c := ok
		change(&c)
		if _, err := New(c); err == nil {
			t.Errorf("%s was accepted", what)
		}
	}
}

func TestSilentCallerIsCut(t *testing.T) {
	main := newMain(t)
	main.limit = 100 * time.Millisecond
	ln, port := listen(t, main, "127.0.0.1:0")
	link := main.LinkListen(ln)
	defer link.Close()
	c, err := net.Dial("tcp", "127.0.0.1:"+port)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := c.Read(make([]byte, 1)); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("a silent caller was not cut: %v", err)
	}
	eventually(t, "the silent caller is counted", func() bool { return link.Refused() == 1 })
}

// A main machine's address that takes the call and says nothing must not hold a machine for ever.
func TestSilentMainMachineIsGivenUp(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	m := newMachine(t, "1", pinTo(newMain(t)))
	m.limit = 100 * time.Millisecond
	start := time.Now()
	if _, err := m.Dial(context.Background(), "tcp", ln.Addr().String()); err == nil || errors.Is(err, tailnet.ErrImpostor) {
		t.Errorf("err %v, want a time limit", err)
	}
	if d := time.Since(start); d > 3*time.Second {
		t.Errorf("gave up after %v", d)
	}
}

// failOnce fails its first Accept, as a system out of open files does.
type failOnce struct {
	net.Listener
	failed bool
}

func (f *failOnce) Accept() (net.Conn, error) {
	if !f.failed {
		f.failed = true
		return nil, errors.New("accept: too many open files")
	}
	return f.Listener.Accept()
}

func TestLinkListenLivesOnAfterAnAcceptError(t *testing.T) {
	main := newMain(t)
	ln, port := listen(t, main, "127.0.0.1:0")
	link := main.LinkListen(&failOnce{Listener: ln})
	defer link.Close()
	m := newMachine(t, port, pinTo(main, "127.0.0.1"))
	if _, err := m.Dial(testCtx(t), "tcp", "127.0.0.1:"+port); err != nil {
		t.Fatal(err)
	}
	if _, err := link.Accept(); err != nil {
		t.Fatal(err)
	}
}

// A connection the node did not open itself has no note to write to, so it gets no link.
func TestLinkNeedsOurOwnListener(t *testing.T) {
	main := newMain(t)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	link := main.LinkListen(ln)
	defer link.Close()
	m := newMachine(t, "1", pinTo(main))
	if _, err := m.Dial(testCtx(t), "tcp", ln.Addr().String()); err == nil {
		t.Error("a foreign listener gave a link")
	}
	eventually(t, "the caller is counted", func() bool { return link.Refused() == 1 })
}

func TestCallerWithoutKeyNeverReachesAccept(t *testing.T) {
	main := newMain(t)
	ln, port := listen(t, main, "127.0.0.1:0")
	link := main.LinkListen(ln)
	defer link.Close()
	addr := "127.0.0.1:" + port
	m, victim := newMachine(t, port, pinTo(main, "127.0.0.1")), newMachine(t, port, pinTo(main, "127.0.0.1"))

	stolen := tls.Certificate{Certificate: victim.cert.Certificate, PrivateKey: m.cert.PrivateKey} // the victim's certificate, not its key
	_, page := pageCert(t)
	other, _ := page(nil)
	strangers := map[string]func(c net.Conn){
		"plain NATS": func(c net.Conn) { _, _ = io.WriteString(c, "CONNECT {}\r\nPING\r\n") },
		"a browser":  func(c net.Conn) { _ = tls.Client(c, &tls.Config{InsecureSkipVerify: true}).Handshake() },
		"no certificate": func(c net.Conn) {
			_ = tls.Client(c, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{LinkProto}}).Handshake()
		},
		"another kind of key": func(c net.Conn) {
			_ = tls.Client(c, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{LinkProto}, Certificates: []tls.Certificate{*other}}).Handshake()
		},
		"a stolen certificate": func(c net.Conn) {
			_ = tls.Client(c, &tls.Config{InsecureSkipVerify: true, NextProtos: []string{LinkProto}, Certificates: []tls.Certificate{stolen}}).Handshake()
		},
	}
	for what, call := range strangers {
		before := link.Refused()
		c, err := net.Dial("tcp", addr)
		if err != nil {
			t.Fatal(err)
		}
		_ = c.SetDeadline(time.Now().Add(5 * time.Second))
		call(c)
		eventually(t, what+" is counted", func() bool { return link.Refused() == before+1 })
		if _, err := main.WhoIs(context.Background(), c.LocalAddr().String()); err == nil {
			t.Errorf("%s has an identity", what)
		}
		_ = c.Close()
	}

	c, err := m.Dial(testCtx(t), "tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	s, err := link.Accept() // the first one handed on is the machine, not a stranger
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if p, err := main.WhoIs(context.Background(), s.RemoteAddr().String()); err != nil || p.NodeKey != m.Self().NodeKey {
		t.Fatalf("handed on %+v, %v", p, err)
	}
	if _, err := io.WriteString(c, "PING"); err != nil {
		t.Fatal(err)
	}
	b := make([]byte, 4)
	if _, err := io.ReadFull(s, b); err != nil || string(b) != "PING" {
		t.Fatalf("read %q, %v", b, err)
	}
	if n := link.Refused(); n != uint64(len(strangers)) {
		t.Errorf("Refused = %d, want %d", n, len(strangers))
	}
	_ = link.Close()
	if _, err := link.Accept(); !errors.Is(err, net.ErrClosed) {
		t.Errorf("Accept after Close: %v", err)
	}
}

func TestPeersReadsThePinEachCall(t *testing.T) {
	a, b := newMain(t), newMain(t)
	pin := Pin{}
	m := newMachine(t, "1", func() Pin { return pin })
	if ps, err := m.Peers(testCtx(t)); err == nil {
		t.Errorf("no pinned key: %v", ps)
	}
	for _, want := range []Pin{
		{NodeKey: a.Self().NodeKey, Host: "ngom-pc", Addrs: []netip.Addr{netip.MustParseAddr("127.0.0.2")}},
		{NodeKey: b.Self().NodeKey, Host: "other", Addrs: []netip.Addr{netip.MustParseAddr("127.0.0.3")}},
	} {
		pin = want
		ps, err := m.Peers(testCtx(t))
		if err != nil || len(ps) != 1 {
			t.Fatalf("Peers = %v, %v", ps, err)
		}
		if p := ps[0]; p.NodeKey != want.NodeKey || p.Host != want.Host || !slices.Equal(p.Addrs, want.Addrs) || !p.Online || !p.HasTag(tailnet.TagOverlord) {
			t.Errorf("peer %+v, want the pin %+v", p, want)
		}
	}
}

func TestPeersPutsTheAnsweringAddressFirst(t *testing.T) {
	main, false1 := newMain(t), newMain(t)
	ln, port := listen(t, main, "127.0.0.1:0")
	_, page := pageCert(t)
	serveTLS(t, main, ln, page)
	// 127.0.0.2 is silent; 127.0.0.3 answers with another machine's key, which is no answer
	fln, err := false1.Listen("tcp", "127.0.0.3:"+port)
	if err != nil {
		t.Skipf("no second loopback address here: %v", err)
	}
	defer fln.Close()
	serveTLS(t, false1, fln, page)

	addrs := func(ss ...string) (out []netip.Addr) {
		for _, s := range ss {
			out = append(out, netip.MustParseAddr(s))
		}
		return out
	}
	m := newMachine(t, port, pinTo(main, "127.0.0.2", "127.0.0.3", "127.0.0.1"))
	ps, err := m.Peers(testCtx(t))
	if err != nil || !slices.Equal(ps[0].Addrs, addrs("127.0.0.1", "127.0.0.2", "127.0.0.3")) {
		t.Fatalf("Peers = %+v, %v", ps, err)
	}

	// the main machine has a new address: the pinned one is dead, the system's name lookup knows the new one
	m = newMachine(t, port, pinTo(main, "127.0.0.2"))
	var asked atomic.Int32
	m.lookup = func(_ context.Context, name string) ([]netip.Addr, error) {
		asked.Add(1)
		switch name {
		case "ngom-pc":
			return addrs("127.0.0.2", "fe80::1", "2001:db8::1"), nil // known already; not used between machines; public
		case "ngom-pc.local":
			return addrs("::ffff:127.0.0.1"), nil
		}
		t.Errorf("asked for %q", name)
		return nil, nil
	}
	ps, err = m.Peers(testCtx(t))
	if err != nil || !slices.Equal(ps[0].Addrs, addrs("127.0.0.1", "127.0.0.2")) || asked.Load() != 2 {
		t.Fatalf("Peers = %+v, %v after %d lookups", ps, err, asked.Load())
	}
}

// Peer.Addr takes the first IPv4: a silent IPv4 address must not win over the IPv6 one that answers.
func TestPeersAnsweringIPv6Wins(t *testing.T) {
	main := newMain(t)
	ln, err := main.Listen("tcp", "[::1]:0")
	if err != nil {
		t.Skipf("no IPv6 here: %v", err)
	}
	defer ln.Close()
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	serveTLS(t, main, ln, nil)
	m := newMachine(t, port, pinTo(main, "127.0.0.2", "::1"))
	ps, err := m.Peers(testCtx(t))
	if err != nil {
		t.Fatal(err)
	}
	if a, _ := ps[0].Addr(); a.String() != "::1" {
		t.Errorf("Addr = %v of %v, want ::1", a, ps[0].Addrs)
	}
}

func TestKeyIsKeptAcrossRestart(t *testing.T) {
	dir := t.TempDir()
	open := func() (*Node, error) {
		return New(Config{StateDir: dir, Main: true, Name: "ngom-pc", Networks: []netip.Prefix{netip.MustParsePrefix(testNet)}})
	}
	a, err := open()
	if err != nil {
		t.Fatal(err)
	}
	b, err := open()
	if err != nil || a.Self().NodeKey != b.Self().NodeKey {
		t.Fatalf("after a restart: %v, keys %q and %q", err, a.Self().NodeKey, b.Self().NodeKey)
	}
	file := filepath.Join(dir, "lan", "link.key")
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		for path, want := range map[string]os.FileMode{file: 0o600, filepath.Dir(file): 0o700} {
			if st, err := os.Stat(path); err != nil || st.Mode().Perm() != want {
				t.Errorf("%s: mode %v, %v, want %v", path, st.Mode(), err, want)
			}
		}
	}
	// a damaged file stops the start and is left as it is: a new key would be a new machine to the group
	bad := raw[:20]
	if err := os.WriteFile(file, bad, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := open(); err == nil {
		t.Error("a damaged key file was accepted")
	}
	if now, _ := os.ReadFile(file); !bytes.Equal(now, bad) {
		t.Error("the damaged key file was replaced")
	}
}

func TestMachineName(t *testing.T) {
	for in, want := range map[string]string{"NGOM-PC": "ngom-pc", "laptop.home.lan": "laptop", "My PC_2": "my-pc-2", "Büro": "b-ro", "": "", ".x": "",
		strings.Repeat("a", 90): strings.Repeat("a", 63)} {
		if got := MachineName(in); got != want {
			t.Errorf("MachineName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSelfAndTheNameInACertificate(t *testing.T) {
	main := newMain(t)
	m := newMachine(t, "1", pinTo(main))
	var private []netip.Addr
	for _, a := range ownAddrs() {
		if a.IsPrivate() {
			private = append(private, a)
			main.networks = append(main.networks, netip.PrefixFrom(a, a.BitLen()))
		}
	}
	for _, c := range []struct {
		n         *Node
		host, tag string
	}{{main, "ngom-pc", tailnet.TagOverlord}, {m, "laptop", tailnet.TagPending}} {
		p := c.n.Self()
		if p.Host != c.host || !slices.Equal(p.Tags, []string{c.tag}) || !p.Online || p.OS != runtime.GOOS {
			t.Errorf("Self = %+v, want %s with %s", p, c.host, c.tag)
		}
		if len(p.Addrs) != len(private) || slices.ContainsFunc(p.Addrs, func(a netip.Addr) bool { return !slices.Contains(private, a) }) {
			t.Errorf("Self of %s has %v, want %v", c.host, p.Addrs, private)
		}
	}
	main.networks = []netip.Prefix{netip.MustParsePrefix("192.0.2.0/24")} // no address of this machine is in there
	if a := main.Self().Addrs; len(a) != 0 {
		t.Errorf("addresses outside the networks: %v", a)
	}

	// the name is whatever the caller wrote: it is cleaned before anybody shows it
	leaf, err := x509.ParseCertificate(m.cert.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	leaf.Subject.CommonName = "<b>x\n" + strings.Repeat("Y", 200)
	if p, ok := certPeer(tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}}); !ok || p.Host != "-b-x-"+strings.Repeat("y", 58) {
		t.Errorf("name %q, %v", p.Host, ok)
	}
}

func TestLocalName(t *testing.T) {
	main := newMain(t)
	var own netip.Addr
	for _, a := range ownAddrs() {
		if !a.IsLoopback() {
			own = a
		}
	}
	answer := func(a netip.Addr) func(context.Context, string) ([]netip.Addr, error) {
		return func(_ context.Context, name string) ([]netip.Addr, error) {
			if name != "ngom-pc.local" {
				t.Errorf("asked for %q", name)
			}
			return []netip.Addr{a}, nil
		}
	}
	if got := main.LocalName(testCtx(t)); got != "" {
		t.Errorf("nobody knows the name: %q", got)
	}
	main.lookup = answer(netip.MustParseAddr("203.0.113.9"))
	if got := main.LocalName(testCtx(t)); got != "" {
		t.Errorf("another machine's address: %q", got)
	}
	main.lookup = answer(netip.MustParseAddr("127.0.0.1")) // a line in the hosts file announces nothing
	if got := main.LocalName(testCtx(t)); got != "" {
		t.Errorf("loopback: %q", got)
	}
	if !own.IsValid() {
		t.Skip("this machine has only loopback")
	}
	main.lookup = answer(own)
	if got := main.LocalName(testCtx(t)); got != "ngom-pc.local" {
		t.Errorf("its own address %v: %q", own, got)
	}
}

func TestCloseEndsListenersAndConnections(t *testing.T) {
	main := newMain(t)
	ln, port := listen(t, main, "127.0.0.1:0")
	link := main.LinkListen(ln)
	m := newMachine(t, port, pinTo(main, "127.0.0.1"))
	c, err := m.Dial(testCtx(t), "tcp", "127.0.0.1:"+port)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := link.Accept(); err != nil {
		t.Fatal(err)
	}
	if err := main.Close(); err != nil {
		t.Errorf("Close: %v", err)
	}
	if _, err := link.Accept(); !errors.Is(err, net.ErrClosed) {
		t.Errorf("Accept after Close: %v", err)
	}
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := c.Read(make([]byte, 1)); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Errorf("the connection is still open: %v", err)
	}
	if _, err := main.Listen("tcp", "127.0.0.1:0"); err == nil {
		t.Error("a closed node listens")
	}

	again := newMain(t)
	ln, port = listen(t, again, "127.0.0.1:0")
	defer again.LinkListen(ln).Close()
	m = newMachine(t, port, pinTo(again, "127.0.0.1"))
	_ = m.Close()
	if _, err := m.Dial(testCtx(t), "tcp", "127.0.0.1:"+port); !errors.Is(err, net.ErrClosed) {
		t.Errorf("a closed machine dialled: %v", err)
	}
}
