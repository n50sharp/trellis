// Prototype open mode and the optional upstream proxy (card t_281b2e99; owner order 2026-11-26:
// "disable all rules, it is a prototype"). Demo fleets only: see docs "Prototype open mode".
package egress

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"strings"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
)

// OpenPolicyID is the policy id recorded for every host decision made in open mode.
const OpenPolicyID = "prototype_open"

// Prototype is the `[prototype] open` and `[egress] upstream_proxy` settings of core.toml.
type Prototype struct {
	Open          bool     // every host is permitted (and recorded as prototype_open); loopback/private dials allowed
	UpstreamProxy *url.URL // when set, every upstream request and CONNECT goes through this HTTP proxy
}

// ParseUpstreamProxy parses `[egress] upstream_proxy`: an http:// URL with a host and port. "" = none.
func ParseUpstreamProxy(s string) (*url.URL, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil, nil
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme != "http" || u.Hostname() == "" || u.Port() == "" || (u.Path != "" && u.Path != "/") {
		return nil, errors.New("upstream_proxy must look like http://host:port")
	}
	return &url.URL{Scheme: "http", Host: u.Host}, nil
}

func openDecision() policy.Decision {
	return policy.Decision{Effect: policy.Permit, PolicyIDs: []string{OpenPolicyID}}
}

func isOpenDecision(d policy.Decision) bool {
	return d.Effect == policy.Permit && len(d.PolicyIDs) == 1 && d.PolicyIDs[0] == OpenPolicyID
}

// recordDecision writes the policy_decision event. Open-mode permits skip the permit sampling of
// audit.RecordDecision: in open mode nothing may be invisible.
func recordDecision(ctx context.Context, rec *audit.Recorder, m audit.Meta, req policy.Request, d policy.Decision) (ledger.Receipt, error) {
	if !isOpenDecision(d) {
		rc, _, err := rec.RecordDecision(ctx, m, req, d)
		return rc, err
	}
	if m.Action == nil {
		m.Action = req
	}
	return rec.PolicyDecision(ctx, m, audit.PolicyDecision{Action: req.Action, Resource: req.Resource,
		Decision: string(policy.Permit), PolicyIDs: []string{OpenPolicyID}})
}

var (
	metaAlibaba = netip.MustParseAddr("100.100.100.200")
	metaV4Net   = netip.MustParsePrefix("169.254.0.0/16")
	metaV6Net   = netip.MustParsePrefix("fd00:ec2::/32")
	nat64Net    = netip.MustParsePrefix("64:ff9b::/96")
)

// refusedIP reports whether a dial to addr is refused. Normal mode also refuses loopback; open mode
// lifts loopback and private ranges but always refuses cloud metadata (169.254.0.0/16,
// fd00:ec2::/32, 100.100.100.200), link-local, unspecified and multicast addresses.
func refusedIP(addr netip.Addr, open bool) bool {
	a := addr.Unmap()
	if !a.IsValid() || a == metaAlibaba || metaV4Net.Contains(a) || metaV6Net.Contains(a) ||
		a.IsLinkLocalUnicast() || a.IsLinkLocalMulticast() || a.IsUnspecified() || a.IsMulticast() {
		return true
	}
	if a.IsLoopback() && !open {
		return true
	}
	if a.Is6() {
		b := a.As16()
		if b[0]|b[1]|b[2]|b[3]|b[4]|b[5]|b[6]|b[7]|b[8]|b[9]|b[10]|b[11] == 0 || nat64Net.Contains(a) {
			return refusedIP(netip.AddrFrom4([4]byte{b[12], b[13], b[14], b[15]}), open)
		}
	}
	return false
}

func isRefusedIP(addr netip.Addr) bool { return refusedIP(addr, false) }

func isRefusedHostname(h string, open bool) bool {
	names := []string{"metadata.google.internal", "metadata.goog", "instance-data"}
	if !open {
		names = append(names, "localhost")
	}
	for _, m := range names {
		if h == m || strings.HasSuffix(h, "."+m) {
			return true
		}
	}
	return false
}

func errRefusedDial(addr string) error { return fmt.Errorf("egress: refusing dial to %s", addr) }
