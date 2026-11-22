package netpolicy

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// Finding codes returned by Check and Probe.
const (
	CodeMissingTagOwner     = "missing_tag_owner"
	CodeWildcardGrant       = "wildcard_src_grant"
	CodeMinionExcessDst     = "minion_excess_destination"
	CodeMinionExcessPort    = "minion_excess_port"
	CodeOverlordDialsMinion = "overlord_dials_minion"

	CodeOverlordPortBlocked = "overlord_port_blocked"
	CodeOverlordPortExposed = "overlord_unexpected_port_open"
	CodePeerReachable       = "peer_reachable"
)

const (
	templateMemberGrantLine = `{"src": ["autogroup:member"], "dst": ["*"], "ip": ["*"]},`
	templateMinionGrantLine = `{"src": ["tag:trellis-pending", "tag:trellis-minion"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:443", "tcp:4443", "tcp:4222"]},`
)

// Finding describes a tailnet policy or reachability mismatch and its exact fix.
type Finding struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Fix     string `json:"fix"`
}

type tailnetPolicy struct {
	TagOwners map[string][]string `json:"tagOwners"`
	Grants    []grantRule         `json:"grants"`
}

type grantRule struct {
	Src []string `json:"src"`
	Dst []string `json:"dst"`
	IP  []string `json:"ip"`
}

// Check inspects a Tailscale policy file (HuJSON or JSON) against the Trellis
// tailnet policy rules and returns any mismatches with exact fixes.
func Check(policyJSON []byte) ([]Finding, error) {
	std, err := StripHuJSON(policyJSON)
	if err != nil {
		return nil, err
	}
	var p tailnetPolicy
	if err := json.Unmarshal(std, &p); err != nil {
		return nil, fmt.Errorf("netpolicy: parse policy JSON: %w", err)
	}

	var findings []Finding
	for _, tag := range RequiredTags {
		if len(p.TagOwners[tag]) == 0 {
			findings = append(findings, Finding{
				Code:    CodeMissingTagOwner,
				Message: fmt.Sprintf("Policy is missing a tagOwners entry for %s.", tag),
				Fix:     fmt.Sprintf("Add to \"tagOwners\": %s", tagOwnerFixLine(tag)),
			})
		}
	}

	for _, g := range p.Grants {
		findings = append(findings, checkGrant(g)...)
	}
	return findings, nil
}

func checkGrant(g grantRule) []Finding {
	var findings []Finding

	if slices.Contains(g.Src, "*") || slices.Contains(g.Src, "autogroup:tagged") {
		return []Finding{{
			Code:    CodeWildcardGrant,
			Message: `A grant with src "*" lets trellis-minion and trellis-pending nodes reach everything on the tailnet.`,
			Fix:     "Replace the wildcard grant line with: " + templateMemberGrantLine,
		}}
	}

	var minionSrcs []string
	for _, s := range g.Src {
		if s == "tag:trellis-minion" || s == "tag:trellis-pending" {
			minionSrcs = append(minionSrcs, s)
		}
	}
	if len(minionSrcs) > 0 {
		srcLabel := strings.Join(minionSrcs, ", ")
		var badDsts []string
		for _, dst := range g.Dst {
			if dst != "tag:trellis-overlord" {
				badDsts = append(badDsts, dst)
			}
		}
		if len(badDsts) > 0 {
			findings = append(findings, Finding{
				Code:    CodeMinionExcessDst,
				Message: fmt.Sprintf("Grant lets %s reach %s; minions and pending nodes may only reach tag:trellis-overlord.", srcLabel, strings.Join(badDsts, ", ")),
				Fix:     "Replace the minion grant with: " + templateMinionGrantLine,
			})
		}

		var badPorts []string
		for _, ipSpec := range g.IP {
			if !isAllowedOverlordPort(ipSpec) {
				badPorts = append(badPorts, ipSpec)
			}
		}
		if len(badPorts) > 0 {
			findings = append(findings, Finding{
				Code:    CodeMinionExcessPort,
				Message: fmt.Sprintf("Grant lets %s reach %s; only tcp:443, tcp:4443, and tcp:4222 are allowed.", srcLabel, strings.Join(badPorts, ", ")),
				Fix:     "Restrict the minion grant to: " + templateMinionGrantLine,
			})
		}
	}

	if slices.Contains(g.Src, "tag:trellis-overlord") {
		var dialedMinions []string
		for _, dst := range g.Dst {
			if dst == "tag:trellis-minion" || dst == "tag:trellis-pending" || dst == "*" || dst == "autogroup:tagged" {
				dialedMinions = append(dialedMinions, dst)
			}
		}
		if len(dialedMinions) > 0 {
			findings = append(findings, Finding{
				Code:    CodeOverlordDialsMinion,
				Message: fmt.Sprintf("Grant lets tag:trellis-overlord dial %s; the overlord must not dial minions.", strings.Join(dialedMinions, ", ")),
				Fix:     `Remove "tag:trellis-minion", "tag:trellis-pending", "*", and "autogroup:tagged" from dst on grants with src "tag:trellis-overlord".`,
			})
		}
	}

	return findings
}

func isAllowedOverlordPort(ipSpec string) bool {
	switch ipSpec {
	case "tcp:443", "tcp:4443", "tcp:4222":
		return true
	default:
		return false
	}
}

func tagOwnerFixLine(tag string) string {
	switch tag {
	case "tag:trellis-overlord":
		return `"tag:trellis-overlord": ["autogroup:admin"],`
	case "tag:trellis-minion":
		return `"tag:trellis-minion":   ["autogroup:admin", "tag:trellis-overlord"],`
	case "tag:trellis-pending":
		return `"tag:trellis-pending":  ["autogroup:admin"],`
	default:
		return fmt.Sprintf(`%q: ["autogroup:admin"],`, tag)
	}
}
