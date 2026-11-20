//go:build windows

package main

import (
	"fmt"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modFwpuclnt = windows.NewLazySystemDLL("fwpuclnt.dll")

	procFwpmEngineOpen0        = modFwpuclnt.NewProc("FwpmEngineOpen0")
	procFwpmEngineClose0       = modFwpuclnt.NewProc("FwpmEngineClose0")
	procFwpmTransactionBegin0  = modFwpuclnt.NewProc("FwpmTransactionBegin0")
	procFwpmTransactionCommit0 = modFwpuclnt.NewProc("FwpmTransactionCommit0")
	procFwpmTransactionAbort0  = modFwpuclnt.NewProc("FwpmTransactionAbort0")
	procFwpmProviderAdd0       = modFwpuclnt.NewProc("FwpmProviderAdd0")
	procFwpmProviderDeleteKey0 = modFwpuclnt.NewProc("FwpmProviderDeleteByKey0")
	procFwpmSubLayerAdd0       = modFwpuclnt.NewProc("FwpmSubLayerAdd0")
	procFwpmSubLayerDeleteKey0 = modFwpuclnt.NewProc("FwpmSubLayerDeleteByKey0")
	procFwpmFilterAdd0         = modFwpuclnt.NewProc("FwpmFilterAdd0")
	procFwpmFilterDeleteKey0   = modFwpuclnt.NewProc("FwpmFilterDeleteByKey0")
)

const (
	rpcCAuthnWinNT = 10

	fwpEmpty                  = 0
	fwpUint8                  = 1
	fwpUint16                 = 2
	fwpSecurityDescriptorType = 14
	fwpV4AddrMask             = 0x100 // FWP_SINGLE_DATA_TYPE_MAX + 1 (fwptypes.h)
	fwpV6AddrMask             = 0x101
	fwpRangeType              = 0x102

	fwpMatchEqual = 0
	fwpMatchRange = 5

	fwpActionBlock  = 0x00001001
	fwpActionPermit = 0x00001002

	fwpEFailFilterNotFound   = 0x80320003
	fwpESubLayerNotFound     = 0x80320007
	fwpEProviderNotFound     = 0x80320005
	fwpECalloutNotFound      = 0x80320001
	fwpEAlreadyExists        = 0x80320009
	loopbackAllowedPortStart = 20000
	loopbackAllowedPortEnd   = 20099
)

// Well-known WFP layer and condition GUIDs (fwpmu.h).
var (
	fwpmLayerAleAuthConnectV4 = windows.GUID{
		Data1: 0xc38d57d1, Data2: 0x05a7, Data3: 0x4c33,
		Data4: [8]byte{0x90, 0x4f, 0x7f, 0xbc, 0xee, 0xe6, 0x0e, 0x82},
	}
	fwpmLayerAleAuthConnectV6 = windows.GUID{
		Data1: 0x4a72393b, Data2: 0x319f, Data3: 0x44bc,
		Data4: [8]byte{0x84, 0xc3, 0xba, 0x54, 0xdc, 0xb3, 0xb6, 0xb4},
	}
	fwpmConditionAleUserID = windows.GUID{
		Data1: 0xaf043a0a, Data2: 0xb34d, Data3: 0x4f86,
		Data4: [8]byte{0x97, 0x9c, 0xc9, 0x03, 0x71, 0xaf, 0x6e, 0x66},
	}
	fwpmConditionIPRemoteAddress = windows.GUID{
		Data1: 0xb235ae9a, Data2: 0x1d64, Data3: 0x49b8,
		Data4: [8]byte{0xa4, 0x4c, 0x5f, 0xf3, 0xd9, 0x09, 0x50, 0x45},
	}
	fwpmConditionIPRemotePort = windows.GUID{
		Data1: 0xc35a604d, Data2: 0xd22b, Data3: 0x4e1a,
		Data4: [8]byte{0x91, 0xb4, 0x68, 0xf6, 0x74, 0xee, 0x67, 0x4b},
	}
)

// Fixed deterministic keys for Trellis Spike W1 so interrupted runs clean up cleanly.
var (
	trellisProviderKey = windows.GUID{
		Data1: 0x7f9a1c10, Data2: 0x54b2, Data3: 0x4d3a,
		Data4: [8]byte{0x9e, 0x01, 0x74, 0x72, 0x65, 0x6c, 0x00, 0x01},
	}
	trellisSubLayerKey = windows.GUID{
		Data1: 0x7f9a1c10, Data2: 0x54b2, Data3: 0x4d3a,
		Data4: [8]byte{0x9e, 0x01, 0x74, 0x72, 0x65, 0x6c, 0x00, 0x02},
	}
	filterV4AllowLoopbackKey = windows.GUID{
		Data1: 0x7f9a1c10, Data2: 0x54b2, Data3: 0x4d3a,
		Data4: [8]byte{0x9e, 0x01, 0x74, 0x72, 0x65, 0x6c, 0x00, 0x11},
	}
	filterV4BlockAllKey = windows.GUID{
		Data1: 0x7f9a1c10, Data2: 0x54b2, Data3: 0x4d3a,
		Data4: [8]byte{0x9e, 0x01, 0x74, 0x72, 0x65, 0x6c, 0x00, 0x12},
	}
	filterV6AllowLoopbackKey = windows.GUID{
		Data1: 0x7f9a1c10, Data2: 0x54b2, Data3: 0x4d3a,
		Data4: [8]byte{0x9e, 0x01, 0x74, 0x72, 0x65, 0x6c, 0x00, 0x21},
	}
	filterV6BlockAllKey = windows.GUID{
		Data1: 0x7f9a1c10, Data2: 0x54b2, Data3: 0x4d3a,
		Data4: [8]byte{0x9e, 0x01, 0x74, 0x72, 0x65, 0x6c, 0x00, 0x22},
	}
)

type fwpValue0 struct {
	Type  uint32
	Value uint64
}

type fwpByteBlob struct {
	Size uint32
	Data *byte
}

type fwpRange0 struct {
	ValueLow  fwpValue0
	ValueHigh fwpValue0
}

type fwpV4AddrAndMask struct {
	Addr uint32
	Mask uint32
}

type fwpV6AddrAndMask struct {
	Addr         [16]byte
	PrefixLength uint8
}

type fwpmDisplayData0 struct {
	Name        *uint16
	Description *uint16
}

type fwpmSession0 struct {
	SessionKey           windows.GUID
	DisplayData          fwpmDisplayData0
	Flags                uint32
	TxnWaitTimeoutInMSec uint32
	ProcessID            uint32
	SID                  *windows.SID
	Username             *uint16
	KernelMode           int32
}

type fwpmProvider0 struct {
	ProviderKey  windows.GUID
	DisplayData  fwpmDisplayData0
	Flags        uint32
	ProviderData fwpByteBlob
	ServiceName  *uint16
}

type fwpmSubLayer0 struct {
	SubLayerKey  windows.GUID
	DisplayData  fwpmDisplayData0
	Flags        uint32
	ProviderKey  *windows.GUID
	ProviderData fwpByteBlob
	Weight       uint16
}

type fwpmAction0 struct {
	Type       uint32
	FilterType windows.GUID
}

type fwpmFilterCondition0 struct {
	FieldKey       windows.GUID
	MatchType      uint32
	ConditionValue fwpValue0
}

type fwpmFilter0 struct {
	FilterKey                      windows.GUID
	DisplayData                    fwpmDisplayData0
	Flags                          uint32
	ProviderKey                    *windows.GUID
	ProviderData                   fwpByteBlob
	LayerKey                       windows.GUID
	SubLayerKey                    windows.GUID
	Weight                         fwpValue0
	NumFilterConditions            uint32
	FilterCondition                *fwpmFilterCondition0
	Action                         fwpmAction0
	RawContextOrProviderContextKey [2]uint64 // union { UINT64 rawContext; GUID providerContextKey; } (align 8, size 16)
	Reserved                       *windows.GUID
	FilterId                       uint64
	EffectiveWeight                fwpValue0
}

type wfpFence struct {
	engine    windows.Handle
	filterIDs [4]uint64
}

func ipv4HostOrder(a, b, c, d byte) uint32 {
	return uint32(a)<<24 | uint32(b)<<16 | uint32(c)<<8 | uint32(d)
}

// wfpUserMatchSDDL builds a self-relative SDDL granting FWP_ACTRL_MATCH_FILTER (0x1 = CC)
// to the target user SID, with SYSTEM as owner and primary group.
func wfpUserMatchSDDL(sid string) string {
	return fmt.Sprintf("O:SYG:SYD:(A;;CC;;;%s)", sid)
}

func fwpCallErr(op string, code uintptr) error {
	return fmt.Errorf("%s: fwp/win32 error 0x%08x (%w)", op, uint32(code), windows.Errno(code))
}

func installWFPFence(sidStr string) (*wfpFence, error) {
	sessName, err := windows.UTF16PtrFromString("Trellis W1 Spike Session")
	if err != nil {
		return nil, err
	}
	provName, err := windows.UTF16PtrFromString("Trellis")
	if err != nil {
		return nil, err
	}
	subLayerName, err := windows.UTF16PtrFromString("Trellis W1 Fence Sublayer")
	if err != nil {
		return nil, err
	}

	sd, err := windows.SecurityDescriptorFromString(wfpUserMatchSDDL(sidStr))
	if err != nil {
		return nil, fmt.Errorf("SecurityDescriptorFromString(wfp user): %w", err)
	}
	sdBlob := fwpByteBlob{
		Size: sd.Length(),
		Data: (*byte)(unsafe.Pointer(sd)),
	}

	sess := fwpmSession0{
		DisplayData: fwpmDisplayData0{Name: sessName},
	}
	var engine windows.Handle
	r, _, _ := procFwpmEngineOpen0.Call(
		0,
		rpcCAuthnWinNT,
		0,
		uintptr(unsafe.Pointer(&sess)),
		uintptr(unsafe.Pointer(&engine)),
	)
	runtime.KeepAlive(sessName)
	runtime.KeepAlive(&sess)
	if r != 0 {
		return nil, fwpCallErr("FwpmEngineOpen0", r)
	}

	// Best-effort cleanup of any stale W1 spike objects before starting.
	_ = deleteWFPObjects(engine)

	if r, _, _ := procFwpmTransactionBegin0.Call(uintptr(engine), 0); r != 0 {
		procFwpmEngineClose0.Call(uintptr(engine))
		return nil, fwpCallErr("FwpmTransactionBegin0", r)
	}
	committed := false
	defer func() {
		if !committed {
			procFwpmTransactionAbort0.Call(uintptr(engine))
			procFwpmEngineClose0.Call(uintptr(engine))
		}
	}()

	prov := fwpmProvider0{
		ProviderKey: trellisProviderKey,
		DisplayData: fwpmDisplayData0{Name: provName},
	}
	if r, _, _ := procFwpmProviderAdd0.Call(uintptr(engine), uintptr(unsafe.Pointer(&prov)), 0); r != 0 {
		return nil, fwpCallErr("FwpmProviderAdd0", r)
	}

	sub := fwpmSubLayer0{
		SubLayerKey: trellisSubLayerKey,
		DisplayData: fwpmDisplayData0{Name: subLayerName},
		ProviderKey: &trellisProviderKey,
		Weight:      0x7FFF,
	}
	if r, _, _ := procFwpmSubLayerAdd0.Call(uintptr(engine), uintptr(unsafe.Pointer(&sub)), 0); r != 0 {
		return nil, fwpCallErr("FwpmSubLayerAdd0", r)
	}

	v4Mask := fwpV4AddrAndMask{
		Addr: ipv4HostOrder(127, 0, 0, 1),
		Mask: 0xFFFFFFFF,
	}
	v6Mask := fwpV6AddrAndMask{
		Addr:         [16]byte{0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1},
		PrefixLength: 128,
	}
	portRange := fwpRange0{
		ValueLow:  fwpValue0{Type: fwpUint16, Value: loopbackAllowedPortStart},
		ValueHigh: fwpValue0{Type: fwpUint16, Value: loopbackAllowedPortEnd},
	}

	userCond := fwpmFilterCondition0{
		FieldKey:  fwpmConditionAleUserID,
		MatchType: fwpMatchEqual,
		ConditionValue: fwpValue0{
			Type:  fwpSecurityDescriptorType,
			Value: uint64(uintptr(unsafe.Pointer(&sdBlob))),
		},
	}
	portCond := fwpmFilterCondition0{
		FieldKey:  fwpmConditionIPRemotePort,
		MatchType: fwpMatchRange,
		ConditionValue: fwpValue0{
			Type:  fwpRangeType,
			Value: uint64(uintptr(unsafe.Pointer(&portRange))),
		},
	}

	v4AllowConds := []fwpmFilterCondition0{
		userCond,
		{
			FieldKey:  fwpmConditionIPRemoteAddress,
			MatchType: fwpMatchEqual,
			ConditionValue: fwpValue0{
				Type:  fwpV4AddrMask,
				Value: uint64(uintptr(unsafe.Pointer(&v4Mask))),
			},
		},
		portCond,
	}
	v6AllowConds := []fwpmFilterCondition0{
		userCond,
		{
			FieldKey:  fwpmConditionIPRemoteAddress,
			MatchType: fwpMatchEqual,
			ConditionValue: fwpValue0{
				Type:  fwpV6AddrMask,
				Value: uint64(uintptr(unsafe.Pointer(&v6Mask))),
			},
		},
		portCond,
	}
	blockConds := []fwpmFilterCondition0{userCond}

	specs := []struct {
		key    windows.GUID
		name   string
		layer  windows.GUID
		weight uint8
		action uint32
		conds  []fwpmFilterCondition0
	}{
		{filterV4AllowLoopbackKey, "Trellis W1 Allow v4 Loopback 20000-20099", fwpmLayerAleAuthConnectV4, 10, fwpActionPermit, v4AllowConds},
		{filterV4BlockAllKey, "Trellis W1 Block v4 Outbound", fwpmLayerAleAuthConnectV4, 1, fwpActionBlock, blockConds},
		{filterV6AllowLoopbackKey, "Trellis W1 Allow v6 Loopback 20000-20099", fwpmLayerAleAuthConnectV6, 10, fwpActionPermit, v6AllowConds},
		{filterV6BlockAllKey, "Trellis W1 Block v6 Outbound", fwpmLayerAleAuthConnectV6, 1, fwpActionBlock, blockConds},
	}

	fence := &wfpFence{engine: engine}
	for i, sp := range specs {
		fName, nErr := windows.UTF16PtrFromString(sp.name)
		if nErr != nil {
			return nil, nErr
		}
		flt := fwpmFilter0{
			FilterKey:           sp.key,
			DisplayData:         fwpmDisplayData0{Name: fName},
			ProviderKey:         &trellisProviderKey,
			LayerKey:            sp.layer,
			SubLayerKey:         trellisSubLayerKey,
			Weight:              fwpValue0{Type: fwpUint8, Value: uint64(sp.weight)},
			NumFilterConditions: uint32(len(sp.conds)),
			FilterCondition:     &sp.conds[0],
			Action:              fwpmAction0{Type: sp.action},
		}
		var id uint64
		r, _, _ := procFwpmFilterAdd0.Call(
			uintptr(engine),
			uintptr(unsafe.Pointer(&flt)),
			0,
			uintptr(unsafe.Pointer(&id)),
		)
		runtime.KeepAlive(fName)
		runtime.KeepAlive(&flt)
		if r != 0 {
			return nil, fwpCallErr("FwpmFilterAdd0("+sp.name+")", r)
		}
		fence.filterIDs[i] = id
	}

	runtime.KeepAlive(sd)
	runtime.KeepAlive(&sdBlob)
	runtime.KeepAlive(&v4Mask)
	runtime.KeepAlive(&v6Mask)
	runtime.KeepAlive(&portRange)
	runtime.KeepAlive(v4AllowConds)
	runtime.KeepAlive(v6AllowConds)
	runtime.KeepAlive(blockConds)
	runtime.KeepAlive(provName)
	runtime.KeepAlive(subLayerName)
	runtime.KeepAlive(&prov)
	runtime.KeepAlive(&sub)

	if r, _, _ := procFwpmTransactionCommit0.Call(uintptr(engine)); r != 0 {
		return nil, fwpCallErr("FwpmTransactionCommit0", r)
	}
	committed = true
	return fence, nil
}

func (f *wfpFence) Close() error {
	if f == nil || f.engine == 0 {
		return nil
	}
	engine := f.engine
	f.engine = 0

	var errs []string
	if r, _, _ := procFwpmTransactionBegin0.Call(uintptr(engine), 0); r == 0 {
		if err := deleteWFPObjects(engine); err != nil {
			errs = append(errs, err.Error())
		}
		if r, _, _ := procFwpmTransactionCommit0.Call(uintptr(engine)); r != 0 {
			procFwpmTransactionAbort0.Call(uintptr(engine))
			errs = append(errs, fwpCallErr("FwpmTransactionCommit0(cleanup)", r).Error())
		}
	} else {
		if err := deleteWFPObjects(engine); err != nil {
			errs = append(errs, err.Error())
		}
	}

	if r, _, _ := procFwpmEngineClose0.Call(uintptr(engine)); r != 0 {
		errs = append(errs, fwpCallErr("FwpmEngineClose0", r).Error())
	}
	if len(errs) > 0 {
		return fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	return nil
}

func deleteWFPObjects(engine windows.Handle) error {
	var errs []string
	filterKeys := []*windows.GUID{
		&filterV4AllowLoopbackKey,
		&filterV4BlockAllKey,
		&filterV6AllowLoopbackKey,
		&filterV6BlockAllKey,
	}
	for _, k := range filterKeys {
		if r, _, _ := procFwpmFilterDeleteKey0.Call(uintptr(engine), uintptr(unsafe.Pointer(k))); r != 0 && uint32(r) != fwpEFailFilterNotFound {
			errs = append(errs, fwpCallErr("FwpmFilterDeleteByKey0", r).Error())
		}
	}
	if r, _, _ := procFwpmSubLayerDeleteKey0.Call(uintptr(engine), uintptr(unsafe.Pointer(&trellisSubLayerKey))); r != 0 && uint32(r) != fwpESubLayerNotFound {
		errs = append(errs, fwpCallErr("FwpmSubLayerDeleteByKey0", r).Error())
	}
	if r, _, _ := procFwpmProviderDeleteKey0.Call(uintptr(engine), uintptr(unsafe.Pointer(&trellisProviderKey))); r != 0 && uint32(r) != fwpEProviderNotFound {
		errs = append(errs, fwpCallErr("FwpmProviderDeleteByKey0", r).Error())
	}
	if len(errs) > 0 {
		return fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	return nil
}
