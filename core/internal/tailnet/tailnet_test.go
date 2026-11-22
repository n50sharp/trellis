package tailnet

import (
	"net/netip"
	"path/filepath"
	"testing"
)

func TestPeerHelpers(t *testing.T) {
	v6 := netip.MustParseAddr("fd7a:115c:a1e0::1")
	v4 := netip.MustParseAddr("100.64.0.10")
	p := Peer{
		NodeKey: "nodekey:abc",
		Host:    "trellis-overlord-box",
		Addrs:   []netip.Addr{v6, v4},
		Tags:    []string{TagOverlord},
		Online:  true,
		OS:      "linux",
	}

	if !p.HasTag(TagOverlord) {
		t.Fatalf("expected HasTag(%q) = true", TagOverlord)
	}
	if p.HasTag(TagMinion) {
		t.Fatalf("expected HasTag(%q) = false", TagMinion)
	}

	gotAddr, ok := p.Addr()
	if !ok || gotAddr != v4 {
		t.Fatalf("Addr() = (%v, %v), want (%v, true)", gotAddr, ok, v4)
	}

	empty := Peer{}
	if _, ok := empty.Addr(); ok {
		t.Fatalf("expected empty Peer.Addr() to return ok=false")
	}

	cp := p.Clone()
	cp.Addrs[0] = netip.MustParseAddr("100.64.0.99")
	cp.Tags[0] = TagMinion
	if p.Addrs[0] != v6 || p.Tags[0] != TagOverlord {
		t.Fatalf("Clone() mutated original peer slices")
	}
}

func TestConfigTailnetDir(t *testing.T) {
	if _, err := (Config{}).TailnetDir(); err == nil {
		t.Fatalf("expected error for empty StateDir")
	}
	if _, err := (Config{StateDir: "   "}).TailnetDir(); err == nil {
		t.Fatalf("expected error for whitespace StateDir")
	}

	base := t.TempDir()
	got, err := (Config{StateDir: base}).TailnetDir()
	if err != nil {
		t.Fatalf("TailnetDir() unexpected error: %v", err)
	}
	want := filepath.Join(base, "tailnet")
	if got != want {
		t.Fatalf("TailnetDir() = %q, want %q", got, want)
	}
}
