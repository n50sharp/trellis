package netpolicy

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"syscall"
	"testing"
	"time"
)

type fakeConn struct {
	closed bool
}

func (c *fakeConn) Read([]byte) (int, error)         { return 0, io.EOF }
func (c *fakeConn) Write(b []byte) (int, error)      { return len(b), nil }
func (c *fakeConn) Close() error                     { c.closed = true; return nil }
func (c *fakeConn) LocalAddr() net.Addr              { return &net.TCPAddr{} }
func (c *fakeConn) RemoteAddr() net.Addr             { return &net.TCPAddr{} }
func (c *fakeConn) SetDeadline(time.Time) error      { return nil }
func (c *fakeConn) SetReadDeadline(time.Time) error  { return nil }
func (c *fakeConn) SetWriteDeadline(time.Time) error { return nil }

func TestProbe(t *testing.T) {
	const overlord = "100.64.0.10"
	const peerA = "100.64.0.21"
	const peerB = "100.64.0.22"

	refusedErr := &net.OpError{Op: "dial", Net: "tcp", Err: syscall.ECONNREFUSED}
	// tsnet words a refused dial differently from the standard library; doctor must still
	// treat it as "allowed by policy, nothing listening" rather than a blocked port
	// (seen on the real tailnet: "connect tcp 100.90.90.51:443: connection was refused").
	refusedWordingErr := fmt.Errorf("connect tcp %s:443: connection was refused", overlord)
	timeoutErr := context.DeadlineExceeded

	tests := []struct {
		name      string
		targets   ProbeTargets
		responses map[string]error // nil => open
		wantCodes []string
		wantFix   string
		wantErr   bool
	}{
		{
			name: "matching policy: overlord 443/4443/4222 open or refused, overlord 22 and peers timeout",
			targets: ProbeTargets{
				OverlordAddr: overlord,
				OtherPeers: []PeerTarget{
					{Name: "minion-b", Addr: peerA},
					{Name: "owner-pc", Addr: peerB},
				},
				DialTimeout: 20 * time.Millisecond,
			},
			responses: map[string]error{
				overlord + ":443":  nil,        // open
				overlord + ":4443": refusedErr, // refused (allowed by ACL, nothing listening)
				overlord + ":4222": nil,        // open
				overlord + ":22":   timeoutErr, // blocked
				peerA + ":22":      timeoutErr,
				peerA + ":4222":    timeoutErr,
				peerB + ":22":      timeoutErr,
				peerB + ":4222":    timeoutErr,
			},
			wantCodes: nil,
		},
		{
			name: "overlord 4222 blocked by policy timeout",
			targets: ProbeTargets{
				OverlordAddr: overlord,
				DialTimeout:  20 * time.Millisecond,
			},
			responses: map[string]error{
				overlord + ":443":  nil,
				overlord + ":4443": nil,
				overlord + ":4222": timeoutErr,
				overlord + ":22":   timeoutErr,
			},
			wantCodes: []string{CodeOverlordPortBlocked},
			wantFix:   templateMinionGrantLine,
		},
		{
			name: "overlord non-trellis port 22 exposed (open)",
			targets: ProbeTargets{
				OverlordAddr: overlord,
				DialTimeout:  20 * time.Millisecond,
			},
			responses: map[string]error{
				overlord + ":443":  nil,
				overlord + ":4443": nil,
				overlord + ":4222": nil,
				overlord + ":22":   nil,
			},
			wantCodes: []string{CodeOverlordPortExposed},
			wantFix:   templateMinionGrantLine,
		},
		{
			name: "refused wording from tsnet is allowed by policy, not a blocked port",
			targets: ProbeTargets{
				OverlordAddr: overlord,
			},
			responses: map[string]error{
				overlord + ":443":  refusedWordingErr,
				overlord + ":4443": refusedWordingErr,
				overlord + ":4222": refusedWordingErr,
				overlord + ":22":   timeoutErr,
				overlord + ":8080": timeoutErr,
			},
			wantCodes: nil,
		},
		{
			name: "overlord custom other port 8080 exposed (refused proves ACL allowed packet)",
			targets: ProbeTargets{
				OverlordAddr:      overlord,
				OtherOverlordPort: 8080,
				DialTimeout:       20 * time.Millisecond,
			},
			responses: map[string]error{
				overlord + ":443":  nil,
				overlord + ":4443": nil,
				overlord + ":4222": nil,
				overlord + ":8080": refusedErr,
			},
			wantCodes: []string{CodeOverlordPortExposed},
		},
		{
			name: "minion can reach another peer on 22 and 4222",
			targets: ProbeTargets{
				OverlordAddr: overlord,
				OtherPeers: []PeerTarget{
					{Name: "minion-b", Addr: peerA},
				},
				DialTimeout: 20 * time.Millisecond,
			},
			responses: map[string]error{
				overlord + ":443":  nil,
				overlord + ":4443": nil,
				overlord + ":4222": nil,
				overlord + ":22":   timeoutErr,
				peerA + ":22":      nil,
				peerA + ":4222":    refusedErr,
			},
			wantCodes: []string{CodePeerReachable, CodePeerReachable},
			wantFix:   templateMemberGrantLine,
		},
		{
			name: "invalid OtherOverlordPort matching required port",
			targets: ProbeTargets{
				OverlordAddr:      overlord,
				OtherOverlordPort: 443,
			},
			wantErr: true,
		},
		{
			name:    "empty targets returns error",
			targets: ProbeTargets{},
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var dialed []string
			var conns []*fakeConn
			dialer := func(ctx context.Context, network, addr string) (net.Conn, error) {
				if network != "tcp" {
					t.Errorf("unexpected network %q", network)
				}
				dialed = append(dialed, addr)
				err, ok := tc.responses[addr]
				if !ok {
					return nil, timeoutErr
				}
				if err != nil {
					return nil, err
				}
				c := &fakeConn{}
				conns = append(conns, c)
				return c, nil
			}

			findings, err := Probe(context.Background(), dialer, tc.targets)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got nil")
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}

			for i, c := range conns {
				if !c.closed {
					t.Errorf("conn[%d] was not closed by Probe", i)
				}
			}

			if len(findings) != len(tc.wantCodes) {
				t.Fatalf("got %d findings %+v, want %d codes %v (dialed=%v)", len(findings), findings, len(tc.wantCodes), tc.wantCodes, dialed)
			}
			for i, f := range findings {
				if f.Code != tc.wantCodes[i] {
					t.Errorf("finding[%d].Code = %q, want %q", i, f.Code, tc.wantCodes[i])
				}
				if strings.TrimSpace(f.Message) == "" || strings.TrimSpace(f.Fix) == "" {
					t.Errorf("finding[%d] missing Message or Fix: %+v", i, f)
				}
			}
			if tc.wantFix != "" {
				matched := false
				for _, f := range findings {
					if strings.Contains(f.Fix, tc.wantFix) {
						matched = true
						break
					}
				}
				if !matched {
					t.Errorf("no finding Fix contained %q; findings=%+v", tc.wantFix, findings)
				}
			}
		})
	}
}

func TestProbeRespectsContextCancellationAndTimeout(t *testing.T) {
	t.Run("per-dial timeout blocks hanging dial", func(t *testing.T) {
		dialer := func(ctx context.Context, network, addr string) (net.Conn, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		}
		findings, err := Probe(context.Background(), dialer, ProbeTargets{
			OverlordAddr: "100.64.0.10",
			OtherPeers:   []PeerTarget{{Addr: "100.64.0.21"}},
			DialTimeout:  15 * time.Millisecond,
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		// All 3 required overlord ports timed out; other overlord port and peer ports timed out (expected).
		if len(findings) != 3 {
			t.Fatalf("expected 3 findings for blocked overlord ports, got %d: %+v", len(findings), findings)
		}
	})

	t.Run("parent context canceled stops immediately", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		dialer := func(ctx context.Context, network, addr string) (net.Conn, error) {
			return nil, ctx.Err()
		}
		_, err := Probe(ctx, dialer, ProbeTargets{
			OverlordAddr: "100.64.0.10",
			DialTimeout:  15 * time.Millisecond,
		})
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
	})

	t.Run("nil dialer returns error", func(t *testing.T) {
		_, err := Probe(context.Background(), nil, ProbeTargets{OverlordAddr: "100.64.0.10"})
		if err == nil {
			t.Fatal("expected error for nil dialer")
		}
	})
}
