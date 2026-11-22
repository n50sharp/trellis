package netpolicy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	defaultOtherOverlordPort = 22
	defaultDialTimeout       = 2 * time.Second
)

// DialFunc dials a tailnet address (for example tailnet.Node.Dial).
type DialFunc = func(ctx context.Context, network, addr string) (net.Conn, error)

// PeerTarget identifies a non-overlord tailnet peer to verify isolation against.
type PeerTarget struct {
	Name string `json:"name,omitempty"`
	Addr string `json:"addr"`
}

// ProbeTargets lists the overlord and peer addresses probed by a minion.
type ProbeTargets struct {
	OverlordAddr      string        `json:"overlord_addr"`
	OtherPeers        []PeerTarget  `json:"other_peers,omitempty"`
	OtherOverlordPort int           `json:"other_overlord_port,omitempty"`
	DialTimeout       time.Duration `json:"dial_timeout,omitempty"`
}

type dialOutcome int

const (
	outcomeOpen dialOutcome = iota
	outcomeRefused
	outcomeTimeout
	outcomeOtherErr
)

func (o dialOutcome) String() string {
	switch o {
	case outcomeOpen:
		return "open"
	case outcomeRefused:
		return "connection refused"
	case outcomeTimeout:
		return "timeout"
	default:
		return "error"
	}
}

// Probe checks live tailnet reachability from a minion for `trellisd doctor`.
// It verifies the overlord's required ports (443, 4443, 4222) are open or
// refused (not timeout-blocked), and that one non-Trellis overlord port plus
// ports 22 and 4222 on other peers time out as blocked by tailnet policy.
func Probe(ctx context.Context, dialer DialFunc, targets ProbeTargets) ([]Finding, error) {
	if dialer == nil {
		return nil, errors.New("netpolicy: dialer must not be nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(targets.OverlordAddr) == "" && len(targets.OtherPeers) == 0 {
		return nil, errors.New("netpolicy: at least one overlord or peer target is required")
	}

	otherPort := targets.OtherOverlordPort
	if otherPort <= 0 {
		otherPort = defaultOtherOverlordPort
	}
	if slices.Contains(RequiredPorts, otherPort) {
		return nil, fmt.Errorf("netpolicy: OtherOverlordPort %d cannot be one of RequiredPorts %v", otherPort, RequiredPorts)
	}

	timeout := targets.DialTimeout
	if timeout <= 0 {
		timeout = defaultDialTimeout
	}

	var findings []Finding

	if host := normalizeHost(targets.OverlordAddr); host != "" {
		for _, port := range RequiredPorts {
			outcome, dialErr := dialPort(ctx, dialer, host, port, timeout)
			if errors.Is(dialErr, context.Canceled) || (ctx.Err() != nil && errors.Is(dialErr, ctx.Err())) {
				return nil, ctx.Err()
			}
			switch outcome {
			case outcomeOpen, outcomeRefused:
				// Allowed by tailnet policy.
			case outcomeTimeout:
				findings = append(findings, Finding{
					Code:    CodeOverlordPortBlocked,
					Message: fmt.Sprintf("Minion cannot reach overlord %s on tcp:%d (timed out; blocked by tailnet policy).", host, port),
					Fix:     "Ensure tagOwners defines all three Trellis tags and grants includes: " + templateMinionGrantLine,
				})
			default:
				findings = append(findings, Finding{
					Code:    CodeOverlordPortBlocked,
					Message: fmt.Sprintf("Minion failed to reach overlord %s on tcp:%d: %v.", host, port, dialErr),
					Fix:     "Ensure tagOwners defines all three Trellis tags and grants includes: " + templateMinionGrantLine,
				})
			}
		}

		outcome, dialErr := dialPort(ctx, dialer, host, otherPort, timeout)
		if errors.Is(dialErr, context.Canceled) || (ctx.Err() != nil && errors.Is(dialErr, ctx.Err())) {
			return nil, ctx.Err()
		}
		if outcome == outcomeOpen || outcome == outcomeRefused {
			findings = append(findings, Finding{
				Code:    CodeOverlordPortExposed,
				Message: fmt.Sprintf("Minion reached overlord %s on disallowed port tcp:%d (%s); only tcp:443, tcp:4443, and tcp:4222 may be open.", host, otherPort, outcome),
				Fix:     "Remove any wildcard src \"*\" grant and restrict minion grants to: " + templateMinionGrantLine,
			})
		}
	}

	peerPorts := []int{22, 4222}
	for _, peer := range targets.OtherPeers {
		host := normalizeHost(peer.Addr)
		if host == "" {
			return nil, errors.New("netpolicy: peer target addr must not be empty")
		}
		label := host
		if peer.Name != "" {
			label = fmt.Sprintf("%s (%s)", peer.Name, host)
		}
		for _, port := range peerPorts {
			outcome, dialErr := dialPort(ctx, dialer, host, port, timeout)
			if errors.Is(dialErr, context.Canceled) || (ctx.Err() != nil && errors.Is(dialErr, ctx.Err())) {
				return nil, ctx.Err()
			}
			if outcome == outcomeOpen || outcome == outcomeRefused {
				findings = append(findings, Finding{
					Code:    CodePeerReachable,
					Message: fmt.Sprintf("Minion reached peer %s on tcp:%d (%s); minions must be isolated from other peers.", label, port, outcome),
					Fix:     "Replace any wildcard grant with " + templateMemberGrantLine + " and restrict minions to: " + templateMinionGrantLine,
				})
			}
		}
	}

	return findings, nil
}

func dialPort(ctx context.Context, dialer DialFunc, host string, port int, timeout time.Duration) (dialOutcome, error) {
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	dialCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	conn, err := dialer(dialCtx, "tcp", addr)
	if err == nil {
		if conn != nil {
			_ = conn.Close()
		}
		return outcomeOpen, nil
	}
	if ctx.Err() != nil {
		return outcomeOtherErr, ctx.Err()
	}
	if isTimeoutErr(err) || errors.Is(dialCtx.Err(), context.DeadlineExceeded) {
		return outcomeTimeout, nil
	}
	if isConnRefusedErr(err) {
		return outcomeRefused, nil
	}
	return outcomeOtherErr, err
}

func normalizeHost(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(raw); err == nil {
		return host
	}
	return strings.Trim(raw, "[]")
}

func isTimeoutErr(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, os.ErrDeadlineExceeded) {
		return true
	}
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout()
}

func isConnRefusedErr(err error) bool {
	if errors.Is(err, syscall.ECONNREFUSED) {
		return true
	}
	// tsnet and some platforms word this differently ("connection refused",
	// "connection was refused", "No connection could be made because the target
	// machine actively refused it"), so match the word rather than one phrasing.
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "refused")
}
