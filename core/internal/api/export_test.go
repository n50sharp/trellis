//go:build linux

package api

// Test hooks for the Linux transport (see api_accept_test.go).

// SetPeerCredHook makes ln pass every SO_PEERCRED result through hook, so a test
// can inject a peer-credential failure for one connection.
func SetPeerCredHook(ln Listener, hook func(Peer, error) (Peer, error)) {
	ln.(*unixListener).credHook = hook
}

// ClientFailed and AcceptTemporary build the typed Accept errors a transport returns.
var (
	ClientFailed    = clientFailed
	AcceptTemporary = acceptTemporary
)
