package natsx

import (
	"errors"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
)

// fakeNet is the tailnet edge: it knows which client address belongs to which node key and tags,
// and the registry knows which node keys are active.
type fakeNet struct {
	mu       sync.Mutex
	ident    map[string]ident // client local addr -> identity
	registry map[string]regRow
	rejects  []string
}

type ident struct {
	key  string
	tags []string
}

type regRow struct {
	id     string
	active bool
}

func newFakeNet() *fakeNet {
	return &fakeNet{ident: map[string]ident{}, registry: map[string]regRow{}}
}

func (f *fakeNet) whois(addr string) (string, []string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	id, ok := f.ident[addr]
	if !ok {
		return "", nil, errors.New("no such peer")
	}
	return id.key, id.tags, nil
}

func (f *fakeNet) lookup(key string) (string, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	r := f.registry[key]
	return r.id, r.active
}

func (f *fakeNet) register(key, id string, active bool) {
	f.mu.Lock()
	f.registry[key] = regRow{id, active}
	f.mu.Unlock()
}

func (f *fakeNet) onReject(addr, reason string) {
	f.mu.Lock()
	f.rejects = append(f.rejects, reason)
	f.mu.Unlock()
}

func (f *fakeNet) rejected(reason string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, r := range f.rejects {
		if r == reason {
			return true
		}
	}
	return false
}

// dialer connects to the injected listener and tells the fake tailnet who it is before nats.go
// sends a byte, the way WhoIs would see the node's tailnet address in production.
type dialer struct {
	f  *fakeNet
	id ident
}

func (d dialer) Dial(network, address string) (net.Conn, error) {
	c, err := net.DialTimeout(network, address, 2*time.Second)
	if err != nil {
		return nil, err
	}
	d.f.mu.Lock()
	d.f.ident[c.LocalAddr().String()] = d.id
	d.f.mu.Unlock()
	return c, nil
}

func startServer(t *testing.T, dir string, f *fakeNet) *Server {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s, err := Start(Config{StateDir: dir, Listener: ln, WhoIs: f.whois, Lookup: f.lookup, OnReject: f.onReject})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Shutdown)
	return s
}

// connectNode connects as a tailnet node with key and tags; errs receives async errors
// (permission violations).
func connectNode(t *testing.T, s *Server, f *fakeNet, key, inboxID string, tags ...string) (*nats.Conn, chan error, error) {
	t.Helper()
	errs := make(chan error, 16)
	opts := []nats.Option{
		nats.SetCustomDialer(dialer{f, ident{key, tags}}),
		nats.NoReconnect(),
		nats.Timeout(3 * time.Second),
		nats.ErrorHandler(func(_ *nats.Conn, _ *nats.Subscription, err error) {
			select {
			case errs <- err:
			default:
			}
		}),
	}
	if inboxID != "" {
		opts = append(opts, nats.CustomInboxPrefix(InboxPrefix(inboxID)))
	}
	nc, err := nats.Connect("nats://"+s.Addr().String(), opts...)
	if err == nil {
		t.Cleanup(nc.Close)
	}
	return nc, errs, err
}

func wantViolation(t *testing.T, errs chan error, what string) {
	t.Helper()
	select {
	case err := <-errs:
		if !strings.Contains(strings.ToLower(err.Error()), "permissions violation") {
			t.Fatalf("%s: want permissions violation, got %v", what, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("%s: no permissions violation", what)
	}
}
