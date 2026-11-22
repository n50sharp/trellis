// Package tailnet defines the core Tailscale tailnet abstraction, its tsnet
// implementation, an in-memory fake for unit tests, overlord discovery by tag
// and pin, and cached-overlord reconnection.
//
// Implements docs/spec/03-architecture.md section 3.2 and ADR-009,
// docs/spec/05-design.md section 6.3, and specs/006-m2-the-fleet/spec.md
// design decision 1 and scenarios 1-3 (stories E09-S01, E09-S02).
package tailnet

import (
	"context"
	"net"
	"net/netip"
	"path/filepath"
	"strings"

	"trellis.dev/core/internal/errs"
)

// Standard tailnet ACL tags for Trellis nodes (specs/006-m2-the-fleet/spec.md).
const (
	TagOverlord = "tag:trellis-overlord"
	TagMinion   = "tag:trellis-minion"
	TagPending  = "tag:trellis-pending"
)

// Node is the tailnet transport and identity interface used by all core
// packages so unit tests run without a live tailnet.
type Node interface {
	Start(ctx context.Context) error
	Self() Peer
	Peers(ctx context.Context) ([]Peer, error)
	WhoIs(ctx context.Context, remoteAddr string) (Peer, error)
	Dial(ctx context.Context, network, addr string) (net.Conn, error)
	Listen(network, addr string) (net.Listener, error)
	Close() error
}

// Peer describes a node on the tailnet.
type Peer struct {
	NodeKey string       `json:"node_key"`
	Host    string       `json:"host"`
	Addrs   []netip.Addr `json:"addrs,omitempty"`
	Tags    []string     `json:"tags,omitempty"`
	Online  bool         `json:"online"`
	OS      string       `json:"os,omitempty"`
}

// HasTag reports whether p carries the given ACL tag.
func (p Peer) HasTag(tag string) bool {
	for _, t := range p.Tags {
		if t == tag {
			return true
		}
	}
	return false
}

// Addr returns the first valid IP address of p, preferring IPv4 when present.
func (p Peer) Addr() (netip.Addr, bool) {
	for _, a := range p.Addrs {
		if a.IsValid() && a.Is4() {
			return a, true
		}
	}
	for _, a := range p.Addrs {
		if a.IsValid() {
			return a, true
		}
	}
	return netip.Addr{}, false
}

// Clone returns a deep copy of p so callers cannot mutate internal slices.
func (p Peer) Clone() Peer {
	cp := p
	if len(p.Addrs) > 0 {
		cp.Addrs = append([]netip.Addr(nil), p.Addrs...)
	}
	if len(p.Tags) > 0 {
		cp.Tags = append([]string(nil), p.Tags...)
	}
	return cp
}

// Config configures a core tailnet node.
type Config struct {
	StateDir   string
	Hostname   string
	AuthKey    string // path to file containing the auth key; never logged
	Ephemeral  bool
	ControlURL string // empty = Tailscale default
}

// TailnetDir returns the tailnet subdirectory (<StateDir>/tailnet).
func (c Config) TailnetDir() (string, error) {
	dir := strings.TrimSpace(c.StateDir)
	if dir == "" {
		return "", errs.New(errs.EBadRequest, "tailnet: state dir is required")
	}
	return filepath.Join(filepath.Clean(dir), "tailnet"), nil
}
