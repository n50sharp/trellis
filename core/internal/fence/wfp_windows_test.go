//go:build windows

package fence

import (
	"testing"
	"unsafe"
)

// TestWindowsABIStructLayouts verifies that every manually defined Windows WFP C struct
// matches the exact size and field offsets expected by fwpuclnt.dll on amd64.
func TestWindowsABIStructLayouts(t *testing.T) {
	if unsafe.Sizeof(uintptr(0)) != 8 {
		t.Skip("amd64 ABI offset assertions only apply to 64-bit targets")
	}

	checks := []struct {
		name     string
		gotSize  uintptr
		wantSize uintptr
	}{
		{"fwpValue0", unsafe.Sizeof(fwpValue0{}), 16},
		{"fwpPtrValue0", unsafe.Sizeof(fwpPtrValue0{}), 16},
		{"fwpByteBlob", unsafe.Sizeof(fwpByteBlob{}), 16},
		{"fwpRange0", unsafe.Sizeof(fwpRange0{}), 32},
		{"fwpV4AddrAndMask", unsafe.Sizeof(fwpV4AddrAndMask{}), 8},
		{"fwpV6AddrAndMask", unsafe.Sizeof(fwpV6AddrAndMask{}), 17},
		{"fwpmDisplayData0", unsafe.Sizeof(fwpmDisplayData0{}), 16},
		{"fwpmSession0", unsafe.Sizeof(fwpmSession0{}), 72},
		{"fwpmProvider0", unsafe.Sizeof(fwpmProvider0{}), 64},
		{"fwpmSubLayer0", unsafe.Sizeof(fwpmSubLayer0{}), 72},
		{"fwpmAction0", unsafe.Sizeof(fwpmAction0{}), 20},
		{"fwpmFilterCondition0", unsafe.Sizeof(fwpmFilterCondition0{}), 40},
		{"fwpmFilter0", unsafe.Sizeof(fwpmFilter0{}), 200},
		{"fwpmFilterEnumTemplate0", unsafe.Sizeof(fwpmFilterEnumTemplate0{}), 72},
	}

	for _, c := range checks {
		if c.gotSize != c.wantSize {
			t.Errorf("sizeof(%s) = %d, want %d", c.name, c.gotSize, c.wantSize)
		}
	}

	var f fwpmFilter0
	offsets := []struct {
		name string
		got  uintptr
		want uintptr
	}{
		{"fwpmFilter0.FilterKey", unsafe.Offsetof(f.FilterKey), 0},
		{"fwpmFilter0.DisplayData", unsafe.Offsetof(f.DisplayData), 16},
		{"fwpmFilter0.Flags", unsafe.Offsetof(f.Flags), 32},
		{"fwpmFilter0.ProviderKey", unsafe.Offsetof(f.ProviderKey), 40},
		{"fwpmFilter0.ProviderData", unsafe.Offsetof(f.ProviderData), 48},
		{"fwpmFilter0.LayerKey", unsafe.Offsetof(f.LayerKey), 64},
		{"fwpmFilter0.SubLayerKey", unsafe.Offsetof(f.SubLayerKey), 80},
		{"fwpmFilter0.Weight", unsafe.Offsetof(f.Weight), 96},
		{"fwpmFilter0.NumFilterConditions", unsafe.Offsetof(f.NumFilterConditions), 112},
		{"fwpmFilter0.FilterCondition", unsafe.Offsetof(f.FilterCondition), 120},
		{"fwpmFilter0.Action", unsafe.Offsetof(f.Action), 128},
		{"fwpmFilter0.RawContextOrProviderContextKey", unsafe.Offsetof(f.RawContextOrProviderContextKey), 152},
		{"fwpmFilter0.Reserved", unsafe.Offsetof(f.Reserved), 168},
		{"fwpmFilter0.FilterId", unsafe.Offsetof(f.FilterId), 176},
		{"fwpmFilter0.EffectiveWeight", unsafe.Offsetof(f.EffectiveWeight), 184},
	}
	for _, o := range offsets {
		if o.got != o.want {
			t.Errorf("offsetof(%s) = %d, want %d", o.name, o.got, o.want)
		}
	}

	var cond fwpmFilterCondition0
	if got := unsafe.Offsetof(cond.ConditionValue); got != 24 {
		t.Errorf("offsetof(fwpmFilterCondition0.ConditionValue) = %d, want 24", got)
	}

	var tpl fwpmFilterEnumTemplate0
	tplOffsets := []struct {
		name string
		got  uintptr
		want uintptr
	}{
		{"fwpmFilterEnumTemplate0.ProviderKey", unsafe.Offsetof(tpl.ProviderKey), 0},
		{"fwpmFilterEnumTemplate0.LayerKey", unsafe.Offsetof(tpl.LayerKey), 8},
		{"fwpmFilterEnumTemplate0.EnumType", unsafe.Offsetof(tpl.EnumType), 24},
		{"fwpmFilterEnumTemplate0.Flags", unsafe.Offsetof(tpl.Flags), 28},
		{"fwpmFilterEnumTemplate0.ProviderContextTemplate", unsafe.Offsetof(tpl.ProviderContextTemplate), 32},
		{"fwpmFilterEnumTemplate0.NumFilterConditions", unsafe.Offsetof(tpl.NumFilterConditions), 40},
		{"fwpmFilterEnumTemplate0.FilterCondition", unsafe.Offsetof(tpl.FilterCondition), 48},
		{"fwpmFilterEnumTemplate0.ActionMask", unsafe.Offsetof(tpl.ActionMask), 56},
		{"fwpmFilterEnumTemplate0.CalloutKey", unsafe.Offsetof(tpl.CalloutKey), 64},
	}
	for _, o := range tplOffsets {
		if o.got != o.want {
			t.Errorf("offsetof(%s) = %d, want %d", o.name, o.got, o.want)
		}
	}
}

func TestFWPDataTypeConstants(t *testing.T) {
	// fwptypes.h defines FWP_SINGLE_DATA_TYPE_MAX = 0xff, followed by
	// FWP_V4_ADDR_MASK = 0x100, FWP_V6_ADDR_MASK = 0x101, FWP_RANGE_TYPE = 0x102.
	if fwpV4AddrMask != 0x100 {
		t.Errorf("fwpV4AddrMask = %#x, want 0x100", fwpV4AddrMask)
	}
	if fwpV6AddrMask != 0x101 {
		t.Errorf("fwpV6AddrMask = %#x, want 0x101", fwpV6AddrMask)
	}
	if fwpRangeType != 0x102 {
		t.Errorf("fwpRangeType = %#x, want 0x102", fwpRangeType)
	}
	if fwpmProviderFlagPersistent != 0x1 || fwpmSubLayerFlagPersistent != 0x1 || fwpmFilterFlagPersistent != 0x1 {
		t.Errorf("persistent flags must all equal 0x1")
	}
}

func TestLoopbackConditionHelpers(t *testing.T) {
	if got := ipv4HostOrder(127, 0, 0, 1); got != 0x7F000001 {
		t.Fatalf("ipv4HostOrder(127,0,0,1) = %#x, want 0x7f000001", got)
	}
	if sddl := WFPUserMatchSDDL("S-1-5-21-1-2-3-1001"); sddl != "O:SYG:SYD:(A;;CC;;;S-1-5-21-1-2-3-1001)" {
		t.Fatalf("unexpected WFPUserMatchSDDL: %q", sddl)
	}
}
