// Package fence enforces per-agent outbound network isolation as specified in
// docs/spec/01-prd.md (E05-S05, E05-S10), docs/spec/03-architecture.md (sections 3.3, 3.4),
// and docs/spec/05-design.md (section 8).
package fence

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

const (
	// TableFamily and TableName identify the nftables table owned by Trellis on Linux.
	TableFamily = "inet"
	TableName   = "trellis"
	ChainName   = "output"

	// DefaultLoopbackPortBase is the base port for agent loopback ranges (architecture 3.3, 3.4).
	DefaultLoopbackPortBase = 20000

	// PortRangeSize is the number of loopback ports allocated to each agent slot.
	PortRangeSize = 100
)

// UserRange identifies an agent UID (Linux) or SID (Windows) and its assigned loopback port slot.
type UserRange struct {
	Name string `json:"name,omitempty"`
	UID  uint32 `json:"uid"`
	SID  string `json:"sid,omitempty"`
	Slot int    `json:"slot"`
}

// PortRange returns the inclusive [start, end] loopback port range for this user slot.
func (u UserRange) PortRange(base int) (int, int) {
	if base <= 0 {
		base = DefaultLoopbackPortBase
	}
	start := base + PortRangeSize*u.Slot
	return start, start + PortRangeSize - 1
}

// Status describes whether the fence table is present and matches expected policy.
type Status struct {
	TablePresent bool     `json:"table_present"`
	Drift        bool     `json:"drift"`
	Reason       string   `json:"reason,omitempty"`
	Details      []string `json:"details,omitempty"`
}

// Render produces an atomic `nft -f -` script that replaces `table inet trellis`.
func Render(users []UserRange, base int) string {
	if base <= 0 {
		base = DefaultLoopbackPortBase
	}
	sorted := make([]UserRange, len(users))
	copy(sorted, users)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].Slot != sorted[j].Slot {
			return sorted[i].Slot < sorted[j].Slot
		}
		return sorted[i].UID < sorted[j].UID
	})

	var b strings.Builder
	b.WriteString("table inet trellis\n")
	b.WriteString("delete table inet trellis\n")
	b.WriteString("table inet trellis {\n")
	b.WriteString("\tchain output {\n")
	b.WriteString("\t\ttype filter hook output priority 0; policy accept;\n")
	if len(sorted) > 0 {
		b.WriteString("\t\toif \"lo\" ct state established,related accept\n")
	}
	for _, u := range sorted {
		start, end := u.PortRange(base)
		fmt.Fprintf(&b, "\t\tmeta skuid %d oif \"lo\" tcp dport %d-%d accept\n", u.UID, start, end)
		fmt.Fprintf(&b, "\t\tmeta skuid %d oif \"lo\" udp dport %d-%d accept\n", u.UID, start, end)
		fmt.Fprintf(&b, "\t\tmeta skuid %d drop\n", u.UID)
	}
	b.WriteString("\t}\n")
	b.WriteString("}\n")
	return b.String()
}

// Apply atomically installs or replaces table `inet trellis` using DefaultLoopbackPortBase.
func Apply(users []UserRange) error {
	return ApplyWithBase(users, DefaultLoopbackPortBase)
}

// ApplyWithBase atomically installs or replaces table `inet trellis` using base.
func ApplyWithBase(users []UserRange, base int) error {
	if base <= 0 {
		base = DefaultLoopbackPortBase
	}
	return applyOS(users, base)
}

// Check inspects `nft -j list table inet trellis` and reports structural drift.
func Check() (Status, error) {
	return checkOS(nil, DefaultLoopbackPortBase, false)
}

// CheckUsers inspects `nft -j list table inet trellis` and checks drift against expectedUsers.
func CheckUsers(users []UserRange, base int) (Status, error) {
	if base <= 0 {
		base = DefaultLoopbackPortBase
	}
	return checkOS(users, base, true)
}

// Remove deletes the OS network fence if present.
func Remove() error {
	return removeOS()
}

// LookupUserSID resolves a local OS account name to its canonical Windows SID string.
// Returns E_UNAVAILABLE on non-Windows platforms.
func LookupUserSID(osUser string) (string, error) {
	return lookupUserSIDOS(osUser)
}

type uidRuleSummary struct {
	TCPAccept [2]int
	HasTCP    bool
	UDPAccept [2]int
	HasUDP    bool
	HasDrop   bool
	Unknown   int
}

type parsedNFT struct {
	HasTable    bool
	HasChain    bool
	ChainAccept bool
	HasCTLo     bool
	UIDs        map[uint32]*uidRuleSummary
	OtherRules  int
}

// EvaluateNFTJSON parses `nft -j list table inet trellis` output and evaluates drift.
func EvaluateNFTJSON(data []byte, expectedUsers []UserRange, base int, checkUsers bool) (Status, error) {
	if base <= 0 {
		base = DefaultLoopbackPortBase
	}
	parsed, err := parseNFTJSON(data)
	if err != nil {
		return Status{}, err
	}
	if !parsed.HasTable {
		return Status{TablePresent: false, Drift: false, Reason: "table inet trellis not present"}, nil
	}

	var details []string
	if !parsed.HasChain {
		details = append(details, "missing output filter chain")
	} else if !parsed.ChainAccept {
		details = append(details, "output chain must have hook=output type=filter policy=accept")
	}
	if parsed.OtherRules > 0 {
		details = append(details, fmt.Sprintf("found %d unexpected rule(s) in output chain", parsed.OtherRules))
	}

	if checkUsers {
		expectedByUID := make(map[uint32]UserRange, len(expectedUsers))
		for _, u := range expectedUsers {
			expectedByUID[u.UID] = u
		}
		if len(expectedUsers) > 0 && !parsed.HasCTLo {
			details = append(details, "missing loopback ct established,related rule")
		}
		for uid, u := range expectedByUID {
			start, end := u.PortRange(base)
			sum, ok := parsed.UIDs[uid]
			if !ok {
				details = append(details, fmt.Sprintf("missing fence rules for uid %d", uid))
				continue
			}
			if !sum.HasTCP || sum.TCPAccept != [2]int{start, end} {
				details = append(details, fmt.Sprintf("uid %d tcp range = %v, want %d-%d", uid, sum.TCPAccept, start, end))
			}
			if !sum.HasUDP || sum.UDPAccept != [2]int{start, end} {
				details = append(details, fmt.Sprintf("uid %d udp range = %v, want %d-%d", uid, sum.UDPAccept, start, end))
			}
			if !sum.HasDrop {
				details = append(details, fmt.Sprintf("uid %d missing drop rule", uid))
			}
			if sum.Unknown > 0 {
				details = append(details, fmt.Sprintf("uid %d has %d unexpected rule(s)", uid, sum.Unknown))
			}
		}
		for uid := range parsed.UIDs {
			if _, ok := expectedByUID[uid]; !ok {
				details = append(details, fmt.Sprintf("unexpected fence rules for uid %d", uid))
			}
		}
	} else {
		for uid, sum := range parsed.UIDs {
			if !sum.HasTCP || !sum.HasUDP || !sum.HasDrop || sum.Unknown > 0 {
				details = append(details, fmt.Sprintf("incomplete or unexpected rules for uid %d", uid))
			}
		}
	}

	if len(details) > 0 {
		sort.Strings(details)
		return Status{
			TablePresent: true,
			Drift:        true,
			Reason:       strings.Join(details, "; "),
			Details:      details,
		}, nil
	}
	return Status{TablePresent: true, Drift: false}, nil
}

func parseNFTJSON(data []byte) (*parsedNFT, error) {
	var doc struct {
		Nftables []map[string]json.RawMessage `json:"nftables"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("fence: parse nft json: %w", err)
	}
	out := &parsedNFT{UIDs: make(map[uint32]*uidRuleSummary)}
	for _, entry := range doc.Nftables {
		if raw, ok := entry["table"]; ok {
			var tbl struct {
				Family string `json:"family"`
				Name   string `json:"name"`
			}
			if err := json.Unmarshal(raw, &tbl); err == nil && tbl.Family == TableFamily && tbl.Name == TableName {
				out.HasTable = true
			}
		}
		if raw, ok := entry["chain"]; ok {
			var ch struct {
				Family string `json:"family"`
				Table  string `json:"table"`
				Name   string `json:"name"`
				Type   string `json:"type"`
				Hook   string `json:"hook"`
				Policy string `json:"policy"`
			}
			if err := json.Unmarshal(raw, &ch); err == nil && ch.Table == TableName && ch.Name == ChainName {
				out.HasChain = true
				if ch.Type == "filter" && ch.Hook == "output" && ch.Policy == "accept" {
					out.ChainAccept = true
				}
			}
		}
		if raw, ok := entry["rule"]; ok {
			var rule struct {
				Table string            `json:"table"`
				Chain string            `json:"chain"`
				Expr  []json.RawMessage `json:"expr"`
			}
			if err := json.Unmarshal(raw, &rule); err != nil || rule.Table != TableName || rule.Chain != ChainName {
				continue
			}
			classifyRule(out, rule.Expr)
		}
	}
	return out, nil
}

func classifyRule(out *parsedNFT, exprs []json.RawMessage) {
	var (
		hasUID    bool
		uid       uint32
		hasLo     bool
		hasCT     bool
		proto     string
		portRange [2]int
		hasPorts  bool
		verdict   string
		unknown   bool
	)

	for _, raw := range exprs {
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(raw, &obj); err != nil {
			unknown = true
			continue
		}
		if _, ok := obj["accept"]; ok {
			verdict = "accept"
			continue
		}
		if _, ok := obj["drop"]; ok {
			verdict = "drop"
			continue
		}
		mRaw, ok := obj["match"]
		if !ok {
			unknown = true
			continue
		}
		var m struct {
			Op    string          `json:"op"`
			Left  json.RawMessage `json:"left"`
			Right json.RawMessage `json:"right"`
		}
		if err := json.Unmarshal(mRaw, &m); err != nil {
			unknown = true
			continue
		}
		var leftMap map[string]json.RawMessage
		if err := json.Unmarshal(m.Left, &leftMap); err != nil {
			unknown = true
			continue
		}
		if metaRaw, ok := leftMap["meta"]; ok {
			var meta struct {
				Key string `json:"key"`
			}
			_ = json.Unmarshal(metaRaw, &meta)
			switch meta.Key {
			case "skuid":
				var v uint32
				if err := json.Unmarshal(m.Right, &v); err == nil {
					hasUID = true
					uid = v
				} else {
					unknown = true
				}
			case "oif", "oifname":
				var iface string
				if err := json.Unmarshal(m.Right, &iface); err == nil && iface == "lo" {
					hasLo = true
				} else {
					unknown = true
				}
			default:
				unknown = true
			}
		} else if _, ok := leftMap["ct"]; ok {
			if isEstablishedRelated(m.Right) {
				hasCT = true
			} else {
				unknown = true
			}
		} else if payloadRaw, ok := leftMap["payload"]; ok {
			var pl struct {
				Protocol string `json:"protocol"`
				Field    string `json:"field"`
			}
			if err := json.Unmarshal(payloadRaw, &pl); err == nil && pl.Field == "dport" && (pl.Protocol == "tcp" || pl.Protocol == "udp") {
				var rng struct {
					Range []int `json:"range"`
				}
				if err := json.Unmarshal(m.Right, &rng); err == nil && len(rng.Range) == 2 {
					proto = pl.Protocol
					portRange = [2]int{rng.Range[0], rng.Range[1]}
					hasPorts = true
				} else {
					var single int
					if err := json.Unmarshal(m.Right, &single); err == nil {
						proto = pl.Protocol
						portRange = [2]int{single, single}
						hasPorts = true
					} else {
						unknown = true
					}
				}
			} else {
				unknown = true
			}
		} else {
			unknown = true
		}
	}

	if unknown {
		if hasUID {
			sum := ensureUIDSummary(out, uid)
			sum.Unknown++
		} else {
			out.OtherRules++
		}
		return
	}

	if !hasUID && hasLo && hasCT && verdict == "accept" && !hasPorts {
		out.HasCTLo = true
		return
	}
	if !hasUID {
		out.OtherRules++
		return
	}

	sum := ensureUIDSummary(out, uid)
	if verdict == "drop" && !hasLo && !hasPorts && !hasCT {
		sum.HasDrop = true
		return
	}
	if verdict == "accept" && hasLo && hasPorts && !hasCT {
		switch proto {
		case "tcp":
			sum.HasTCP = true
			sum.TCPAccept = portRange
			return
		case "udp":
			sum.HasUDP = true
			sum.UDPAccept = portRange
			return
		}
	}
	sum.Unknown++
}

func ensureUIDSummary(out *parsedNFT, uid uint32) *uidRuleSummary {
	sum, ok := out.UIDs[uid]
	if !ok {
		sum = &uidRuleSummary{}
		out.UIDs[uid] = sum
	}
	return sum
}

func isEstablishedRelated(raw json.RawMessage) bool {
	var arr []string
	if err := json.Unmarshal(raw, &arr); err == nil {
		return containsBoth(arr, "established", "related")
	}
	var setObj struct {
		Set []string `json:"set"`
	}
	if err := json.Unmarshal(raw, &setObj); err == nil {
		return containsBoth(setObj.Set, "established", "related")
	}
	return false
}

func containsBoth(items []string, a, b string) bool {
	var hasA, hasB bool
	for _, s := range items {
		if s == a {
			hasA = true
		}
		if s == b {
			hasB = true
		}
	}
	return hasA && hasB && len(items) == 2
}
