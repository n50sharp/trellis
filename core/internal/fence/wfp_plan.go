// Cross-platform WFP wanted-set builder and drift evaluator for Windows outbound fencing
// (docs/spec/01-prd.md E05-S10, docs/spec/03-architecture.md section 3.4,
// docs/spikes/W1-windows-fence.md).
package fence

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"trellis.dev/core/internal/errs"
)

const (
	// TrellisProviderName and TrellisSubLayerName identify Trellis-owned WFP objects.
	TrellisProviderName = "Trellis"
	TrellisSubLayerName = "Trellis Outbound Fence"

	// TrellisSubLayerWeight is the fixed sublayer arbitration weight (architecture 3.4, spike W1).
	TrellisSubLayerWeight uint16 = 0x7FFF

	// WFPWeightPermit and WFPWeightBlock order loopback permits above the per-SID block.
	WFPWeightPermit uint8 = 10
	WFPWeightBlock  uint8 = 1
)

// GUID mirrors Windows GUID binary layout across platforms for deterministic planning and tests.
type GUID struct {
	Data1 uint32
	Data2 uint16
	Data3 uint16
	Data4 [8]byte
}

// String formats GUID in standard registry notation.
func (g GUID) String() string {
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		g.Data1, g.Data2, g.Data3,
		binary.BigEndian.Uint16(g.Data4[0:2]),
		g.Data4[2:8],
	)
}

var (
	// TrellisProviderGUID is the fixed deterministic GUID for the Trellis WFP provider.
	TrellisProviderGUID = GUID{
		Data1: 0x7f9a1c10,
		Data2: 0x54b2,
		Data3: 0x4d3a,
		Data4: [8]byte{0x9e, 0x02, 0x74, 0x72, 0x65, 0x6c, 0x00, 0x01},
	}

	// TrellisSubLayerGUID is the fixed deterministic GUID for the Trellis WFP sublayer.
	TrellisSubLayerGUID = GUID{
		Data1: 0x7f9a1c10,
		Data2: 0x54b2,
		Data3: 0x4d3a,
		Data4: [8]byte{0x9e, 0x02, 0x74, 0x72, 0x65, 0x6c, 0x00, 0x02},
	}
)

// WFPLayer names the ALE connect layer targeted by a filter.
type WFPLayer string

const (
	WFPLayerV4    WFPLayer = "v4"
	WFPLayerV6    WFPLayer = "v6"
	WFPLayerOther WFPLayer = "other"
)

// WFPAction names the filter verdict.
type WFPAction string

const (
	WFPActionPermit WFPAction = "permit"
	WFPActionBlock  WFPAction = "block"
	WFPActionOther  WFPAction = "other"
)

// WFPFilterKind enumerates the four filters created per agent SID.
type WFPFilterKind string

const (
	WFPFilterV4Permit WFPFilterKind = "v4_permit"
	WFPFilterV4Block  WFPFilterKind = "v4_block"
	WFPFilterV6Permit WFPFilterKind = "v6_permit"
	WFPFilterV6Block  WFPFilterKind = "v6_block"
)

// WantedFilter describes one persistent WFP filter expected for an agent SID.
type WantedFilter struct {
	Key        GUID
	Name       string
	UserName   string
	SID        string
	SDDL       string
	Kind       WFPFilterKind
	Layer      WFPLayer
	Action     WFPAction
	Weight     uint8
	Persistent bool
	PortStart  uint16
	PortEnd    uint16
}

// ObservedFilter captures the relevant fields of an existing filter enumerated from WFP.
type ObservedFilter struct {
	Key             GUID
	Name            string
	ProviderKey     GUID
	HasProviderKey  bool
	Layer           WFPLayer
	Action          WFPAction
	Weight          uint8
	HasUint8Weight  bool
	Persistent      bool
	SID             string
	SDDL            string
	HasUserCond     bool
	RemoteLoopback  bool
	HasAddrCond     bool
	PortStart       uint16
	PortEnd         uint16
	HasPortCond     bool
	ExtraConditions int
}

// ObservedWFPState holds the enumerated provider, sublayer, and filter state from WFP.
type ObservedWFPState struct {
	ProviderPresent    bool
	ProviderPersistent bool
	SubLayerPresent    bool
	SubLayerPersistent bool
	SubLayerWeight     uint16
	SubLayerProviderOK bool
	Filters            []ObservedFilter
}

// WFPUserMatchSDDL builds the self-relative SDDL granting FWP_ACTRL_MATCH_FILTER (0x1 = CC)
// to sid with SYSTEM as owner and primary group.
func WFPUserMatchSDDL(sid string) string {
	return fmt.Sprintf("O:SYG:SYD:(A;;CC;;;%s)", sid)
}

// ValidateSID parses a canonical Windows SID string (S-1-<auth>-<sub1>...) and returns
// its normalized uppercase representation. Empty or unparsable SIDs return E_BAD_REQUEST
// (the shared schema/v1/errors.json code for malformed input, mapped from E_INVALID).
func ValidateSID(raw string) (string, error) {
	if raw == "" || strings.TrimSpace(raw) != raw {
		return "", errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: invalid or empty Windows SID %q", raw))
	}
	parts := strings.Split(raw, "-")
	// Minimum valid SID: S-1-<auth>-<sub1> (4 parts); max 15 subauthorities (18 parts).
	if len(parts) < 4 || len(parts) > 18 {
		return "", errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: invalid Windows SID %q", raw))
	}
	if !strings.EqualFold(parts[0], "S") || parts[1] != "1" {
		return "", errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: invalid Windows SID %q", raw))
	}
	auth, err := parseSIDUint(parts[2], 48)
	if err != nil {
		return "", errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: invalid Windows SID authority in %q: %v", raw, err))
	}
	var b strings.Builder
	fmt.Fprintf(&b, "S-1-%d", auth)
	for _, subStr := range parts[3:] {
		sub, err := parseSIDUint(subStr, 32)
		if err != nil {
			return "", errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: invalid Windows SID subauthority in %q: %v", raw, err))
		}
		fmt.Fprintf(&b, "-%d", sub)
	}
	return b.String(), nil
}

func parseSIDUint(s string, bitSize int) (uint64, error) {
	if s == "" {
		return 0, fmt.Errorf("empty component")
	}
	if strings.HasPrefix(s, "0x") || strings.HasPrefix(s, "0X") {
		return strconv.ParseUint(s[2:], 16, bitSize)
	}
	if len(s) > 1 && s[0] == '0' {
		return 0, fmt.Errorf("leading zero in decimal component %q", s)
	}
	return strconv.ParseUint(s, 10, bitSize)
}

// FilterKeyForUser returns the deterministic WFP filter GUID for a canonical SID and filter kind.
func FilterKeyForUser(sid string, kind WFPFilterKind) GUID {
	sum := sha256.Sum256([]byte("trellis-wfp-filter-v1:" + sid + ":" + string(kind)))
	b := sum[:16]
	b[6] = (b[6] & 0x0f) | 0x50
	b[8] = (b[8] & 0x3f) | 0x80
	var g GUID
	g.Data1 = binary.BigEndian.Uint32(b[0:4])
	g.Data2 = binary.BigEndian.Uint16(b[4:6])
	g.Data3 = binary.BigEndian.Uint16(b[6:8])
	copy(g.Data4[:], b[8:16])
	return g
}

// BuildWantedFilters validates users and builds the deterministic set of 4 WFP filters per SID.
func BuildWantedFilters(users []UserRange, base int) ([]WantedFilter, error) {
	if base <= 0 {
		base = DefaultLoopbackPortBase
	}
	type normalizedUser struct {
		user  UserRange
		sid   string
		start uint16
		end   uint16
	}
	seen := make(map[string]struct{}, len(users))
	norm := make([]normalizedUser, 0, len(users))

	for _, u := range users {
		sid, err := ValidateSID(u.SID)
		if err != nil {
			return nil, err
		}
		if _, dup := seen[sid]; dup {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: duplicate Windows SID %q", sid))
		}
		seen[sid] = struct{}{}

		if u.Slot < 0 {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: negative slot %d for SID %s", u.Slot, sid))
		}
		start, end := u.PortRange(base)
		if start < 1 || end > 65535 || start > end {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: port range %d-%d out of 1..65535 for SID %s", start, end, sid))
		}
		norm = append(norm, normalizedUser{
			user:  u,
			sid:   sid,
			start: uint16(start),
			end:   uint16(end),
		})
	}

	sort.Slice(norm, func(i, j int) bool {
		if norm[i].user.Slot != norm[j].user.Slot {
			return norm[i].user.Slot < norm[j].user.Slot
		}
		return norm[i].sid < norm[j].sid
	})

	wanted := make([]WantedFilter, 0, len(norm)*4)
	for _, nu := range norm {
		sddl := WFPUserMatchSDDL(nu.sid)
		label := nu.user.Name
		if label == "" {
			label = nu.sid
		}
		wanted = append(wanted,
			WantedFilter{
				Key:        FilterKeyForUser(nu.sid, WFPFilterV4Permit),
				Name:       fmt.Sprintf("Trellis Allow v4 Loopback %d-%d (%s)", nu.start, nu.end, label),
				UserName:   nu.user.Name,
				SID:        nu.sid,
				SDDL:       sddl,
				Kind:       WFPFilterV4Permit,
				Layer:      WFPLayerV4,
				Action:     WFPActionPermit,
				Weight:     WFPWeightPermit,
				Persistent: true,
				PortStart:  nu.start,
				PortEnd:    nu.end,
			},
			WantedFilter{
				Key:        FilterKeyForUser(nu.sid, WFPFilterV4Block),
				Name:       fmt.Sprintf("Trellis Block v4 Outbound (%s)", label),
				UserName:   nu.user.Name,
				SID:        nu.sid,
				SDDL:       sddl,
				Kind:       WFPFilterV4Block,
				Layer:      WFPLayerV4,
				Action:     WFPActionBlock,
				Weight:     WFPWeightBlock,
				Persistent: true,
			},
			WantedFilter{
				Key:        FilterKeyForUser(nu.sid, WFPFilterV6Permit),
				Name:       fmt.Sprintf("Trellis Allow v6 Loopback %d-%d (%s)", nu.start, nu.end, label),
				UserName:   nu.user.Name,
				SID:        nu.sid,
				SDDL:       sddl,
				Kind:       WFPFilterV6Permit,
				Layer:      WFPLayerV6,
				Action:     WFPActionPermit,
				Weight:     WFPWeightPermit,
				Persistent: true,
				PortStart:  nu.start,
				PortEnd:    nu.end,
			},
			WantedFilter{
				Key:        FilterKeyForUser(nu.sid, WFPFilterV6Block),
				Name:       fmt.Sprintf("Trellis Block v6 Outbound (%s)", label),
				UserName:   nu.user.Name,
				SID:        nu.sid,
				SDDL:       sddl,
				Kind:       WFPFilterV6Block,
				Layer:      WFPLayerV6,
				Action:     WFPActionBlock,
				Weight:     WFPWeightBlock,
				Persistent: true,
			},
		)
	}
	return wanted, nil
}

// EvaluateWFPState compares observed WFP provider, sublayer, and filter state against
// either expectedUsers (when checkUsers is true) or structural invariants (when false).
func EvaluateWFPState(obs ObservedWFPState, expectedUsers []UserRange, base int, checkUsers bool) (Status, error) {
	if base <= 0 {
		base = DefaultLoopbackPortBase
	}
	var wanted []WantedFilter
	if checkUsers {
		var err error
		wanted, err = BuildWantedFilters(expectedUsers, base)
		if err != nil {
			return Status{}, err
		}
	}

	if !obs.ProviderPresent && !obs.SubLayerPresent {
		if len(obs.Filters) == 0 {
			return Status{
				TablePresent: false,
				Drift:        false,
				Reason:       "WFP provider and sublayer Trellis not present",
			}, nil
		}
	}

	if !obs.ProviderPresent || !obs.SubLayerPresent {
		var details []string
		if !obs.ProviderPresent {
			details = append(details, "missing WFP provider Trellis")
		}
		if !obs.SubLayerPresent {
			details = append(details, "missing WFP sublayer")
		}
		if len(obs.Filters) > 0 {
			details = append(details, fmt.Sprintf("found %d orphaned filter(s) in sublayer", len(obs.Filters)))
		}
		sort.Strings(details)
		return Status{
			TablePresent: false,
			Drift:        true,
			Reason:       strings.Join(details, "; "),
			Details:      details,
		}, nil
	}

	var details []string
	if !obs.ProviderPersistent {
		details = append(details, "WFP provider Trellis is not persistent")
	}
	if !obs.SubLayerPersistent {
		details = append(details, "WFP sublayer is not persistent")
	}
	// The sublayer weight is NOT drift: a real Windows 11 host (with third-party
	// WFP security products) stored our requested 0x7FFF as 0x7FFC. Block beats
	// permit across sublayers, so the weight does not change enforcement.
	if !obs.SubLayerProviderOK {
		details = append(details, "WFP sublayer provider key mismatch")
	}

	if checkUsers {
		actualByKey := make(map[GUID]ObservedFilter, len(obs.Filters))
		dupKeys := make(map[GUID]int)
		for _, f := range obs.Filters {
			if _, exists := actualByKey[f.Key]; exists {
				dupKeys[f.Key]++
				continue
			}
			actualByKey[f.Key] = f
		}
		for k, n := range dupKeys {
			details = append(details, fmt.Sprintf("duplicate filter key %s (%d extra)", k.String(), n))
		}

		wantedByKey := make(map[GUID]WantedFilter, len(wanted))
		for _, w := range wanted {
			wantedByKey[w.Key] = w
			actual, ok := actualByKey[w.Key]
			if !ok {
				details = append(details, fmt.Sprintf("user %s: missing %s filter", formatWantedUser(w), w.Kind))
				continue
			}
			if diffs := diffWantedFilter(w, actual); len(diffs) > 0 {
				details = append(details, fmt.Sprintf("user %s: %s filter changed (%s)", formatWantedUser(w), w.Kind, strings.Join(diffs, ", ")))
			}
		}

		for _, f := range obs.Filters {
			if _, expected := wantedByKey[f.Key]; expected {
				continue
			}
			if f.HasUserCond && f.SID != "" {
				details = append(details, fmt.Sprintf("user %s: unexpected extra filter %s (layer=%s action=%s)", f.SID, f.Key.String(), f.Layer, f.Action))
			} else {
				details = append(details, fmt.Sprintf("unexpected filter %s (%q) in sublayer", f.Key.String(), f.Name))
			}
		}
	} else {
		details = append(details, evaluateWFPStructural(obs.Filters)...)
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

func evaluateWFPStructural(filters []ObservedFilter) []string {
	type sidSummary struct {
		v4Permit int
		v4Block  int
		v6Permit int
		v6Block  int
		v4Range  [2]uint16
		v6Range  [2]uint16
		bad      []string
	}
	bySID := make(map[string]*sidSummary)
	var details []string

	for _, f := range filters {
		if !f.HasUserCond || f.SID == "" {
			details = append(details, fmt.Sprintf("filter %s (%q) missing valid ALE_USER_ID condition", f.Key.String(), f.Name))
			continue
		}
		sum := bySID[f.SID]
		if sum == nil {
			sum = &sidSummary{}
			bySID[f.SID] = sum
		}
		if !f.HasProviderKey || f.ProviderKey != TrellisProviderGUID {
			sum.bad = append(sum.bad, fmt.Sprintf("filter %s has wrong provider key", f.Key.String()))
		}
		if !f.Persistent {
			sum.bad = append(sum.bad, fmt.Sprintf("filter %s is not persistent", f.Key.String()))
		}
		if f.ExtraConditions > 0 {
			sum.bad = append(sum.bad, fmt.Sprintf("filter %s has %d unexpected condition(s)", f.Key.String(), f.ExtraConditions))
		}
		if f.SDDL != WFPUserMatchSDDL(f.SID) {
			sum.bad = append(sum.bad, fmt.Sprintf("filter %s user SD %q != %q", f.Key.String(), f.SDDL, WFPUserMatchSDDL(f.SID)))
		}
		switch {
		case f.Layer == WFPLayerV4 && f.Action == WFPActionPermit:
			sum.v4Permit++
			if !f.HasUint8Weight || f.Weight != WFPWeightPermit {
				sum.bad = append(sum.bad, fmt.Sprintf("v4 permit weight = %d, want %d", f.Weight, WFPWeightPermit))
			}
			if !f.HasAddrCond || !f.RemoteLoopback || !f.HasPortCond || int(f.PortEnd)-int(f.PortStart)+1 != PortRangeSize || f.PortStart < 1 {
				sum.bad = append(sum.bad, "v4 permit condition mismatch")
			}
			sum.v4Range = [2]uint16{f.PortStart, f.PortEnd}
		case f.Layer == WFPLayerV4 && f.Action == WFPActionBlock:
			sum.v4Block++
			if !f.HasUint8Weight || f.Weight != WFPWeightBlock {
				sum.bad = append(sum.bad, fmt.Sprintf("v4 block weight = %d, want %d", f.Weight, WFPWeightBlock))
			}
			if f.HasAddrCond || f.HasPortCond {
				sum.bad = append(sum.bad, "v4 block has unexpected address/port conditions")
			}
		case f.Layer == WFPLayerV6 && f.Action == WFPActionPermit:
			sum.v6Permit++
			if !f.HasUint8Weight || f.Weight != WFPWeightPermit {
				sum.bad = append(sum.bad, fmt.Sprintf("v6 permit weight = %d, want %d", f.Weight, WFPWeightPermit))
			}
			if !f.HasAddrCond || !f.RemoteLoopback || !f.HasPortCond || int(f.PortEnd)-int(f.PortStart)+1 != PortRangeSize || f.PortStart < 1 {
				sum.bad = append(sum.bad, "v6 permit condition mismatch")
			}
			sum.v6Range = [2]uint16{f.PortStart, f.PortEnd}
		case f.Layer == WFPLayerV6 && f.Action == WFPActionBlock:
			sum.v6Block++
			if !f.HasUint8Weight || f.Weight != WFPWeightBlock {
				sum.bad = append(sum.bad, fmt.Sprintf("v6 block weight = %d, want %d", f.Weight, WFPWeightBlock))
			}
			if f.HasAddrCond || f.HasPortCond {
				sum.bad = append(sum.bad, "v6 block has unexpected address/port conditions")
			}
		default:
			sum.bad = append(sum.bad, fmt.Sprintf("filter %s has unexpected layer=%s action=%s", f.Key.String(), f.Layer, f.Action))
		}
	}

	for sid, sum := range bySID {
		if sum.v4Permit != 1 || sum.v4Block != 1 || sum.v6Permit != 1 || sum.v6Block != 1 {
			details = append(details, fmt.Sprintf("user %s: expected 1 filter each for v4/v6 permit/block, got v4=(%d,%d) v6=(%d,%d)",
				sid, sum.v4Permit, sum.v4Block, sum.v6Permit, sum.v6Block))
		} else if sum.v4Range != sum.v6Range {
			details = append(details, fmt.Sprintf("user %s: v4 port range %d-%d != v6 port range %d-%d",
				sid, sum.v4Range[0], sum.v4Range[1], sum.v6Range[0], sum.v6Range[1]))
		}
		for _, msg := range sum.bad {
			details = append(details, fmt.Sprintf("user %s: %s", sid, msg))
		}
	}
	return details
}

func formatWantedUser(w WantedFilter) string {
	if w.UserName != "" && w.UserName != w.SID {
		return fmt.Sprintf("%s (%s)", w.UserName, w.SID)
	}
	return w.SID
}

func diffWantedFilter(w WantedFilter, f ObservedFilter) []string {
	var diffs []string
	if !f.HasProviderKey || f.ProviderKey != TrellisProviderGUID {
		diffs = append(diffs, "provider key mismatch")
	}
	if f.Persistent != w.Persistent {
		diffs = append(diffs, fmt.Sprintf("persistent=%v want %v", f.Persistent, w.Persistent))
	}
	if f.Layer != w.Layer {
		diffs = append(diffs, fmt.Sprintf("layer=%s want %s", f.Layer, w.Layer))
	}
	if f.Action != w.Action {
		diffs = append(diffs, fmt.Sprintf("action=%s want %s", f.Action, w.Action))
	}
	if !f.HasUint8Weight || f.Weight != w.Weight {
		diffs = append(diffs, fmt.Sprintf("weight=%d want %d", f.Weight, w.Weight))
	}
	if f.ExtraConditions > 0 {
		diffs = append(diffs, fmt.Sprintf("%d extra condition(s)", f.ExtraConditions))
	}
	if !f.HasUserCond || f.SID != w.SID || f.SDDL != w.SDDL {
		diffs = append(diffs, fmt.Sprintf("user SD=%q want %q", f.SDDL, w.SDDL))
	}
	if w.Action == WFPActionPermit {
		if !f.HasAddrCond || !f.RemoteLoopback {
			diffs = append(diffs, "remote loopback address condition mismatch")
		}
		if !f.HasPortCond || f.PortStart != w.PortStart || f.PortEnd != w.PortEnd {
			diffs = append(diffs, fmt.Sprintf("ports=%d-%d want %d-%d", f.PortStart, f.PortEnd, w.PortStart, w.PortEnd))
		}
	} else {
		if f.HasAddrCond || f.HasPortCond {
			diffs = append(diffs, "unexpected address/port condition on block filter")
		}
	}
	return diffs
}
