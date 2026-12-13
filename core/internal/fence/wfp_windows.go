//go:build windows

// Windows Filtering Platform (fwpuclnt.dll) engine calls for package fence,
// derived from spike W1 (docs/spikes/W1-windows-fence.md, core/spikes/w1-winfence/wfp_windows.go).
package fence

import (
	"fmt"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
)

var (
	modFwpuclnt = windows.NewLazySystemDLL("fwpuclnt.dll")

	procFwpmEngineOpen0              = modFwpuclnt.NewProc("FwpmEngineOpen0")
	procFwpmEngineClose0             = modFwpuclnt.NewProc("FwpmEngineClose0")
	procFwpmTransactionBegin0        = modFwpuclnt.NewProc("FwpmTransactionBegin0")
	procFwpmTransactionCommit0       = modFwpuclnt.NewProc("FwpmTransactionCommit0")
	procFwpmTransactionAbort0        = modFwpuclnt.NewProc("FwpmTransactionAbort0")
	procFwpmProviderAdd0             = modFwpuclnt.NewProc("FwpmProviderAdd0")
	procFwpmProviderGetByKey0        = modFwpuclnt.NewProc("FwpmProviderGetByKey0")
	procFwpmProviderDeleteByKey0     = modFwpuclnt.NewProc("FwpmProviderDeleteByKey0")
	procFwpmSubLayerAdd0             = modFwpuclnt.NewProc("FwpmSubLayerAdd0")
	procFwpmSubLayerGetByKey0        = modFwpuclnt.NewProc("FwpmSubLayerGetByKey0")
	procFwpmSubLayerDeleteByKey0     = modFwpuclnt.NewProc("FwpmSubLayerDeleteByKey0")
	procFwpmFilterAdd0               = modFwpuclnt.NewProc("FwpmFilterAdd0")
	procFwpmFilterDeleteByKey0       = modFwpuclnt.NewProc("FwpmFilterDeleteByKey0")
	procFwpmFilterDeleteById0        = modFwpuclnt.NewProc("FwpmFilterDeleteById0")
	procFwpmFilterCreateEnumHandle0  = modFwpuclnt.NewProc("FwpmFilterCreateEnumHandle0")
	procFwpmFilterEnum0              = modFwpuclnt.NewProc("FwpmFilterEnum0")
	procFwpmFilterDestroyEnumHandle0 = modFwpuclnt.NewProc("FwpmFilterDestroyEnumHandle0")
	procFwpmFreeMemory0              = modFwpuclnt.NewProc("FwpmFreeMemory0")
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

	fwpmProviderFlagPersistent = 0x00000001
	fwpmSubLayerFlagPersistent = 0x00000001
	fwpmFilterFlagPersistent   = 0x00000001

	fwpFilterEnumFullyContained = 0
	fwpFilterEnumOverlapping    = 1

	fwpEFailFilterNotFound = 0x80320003
	fwpEProviderNotFound   = 0x80320005
	fwpESubLayerNotFound   = 0x80320007
	fwpEAlreadyExists      = 0x80320009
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

type fwpValue0 struct {
	Type  uint32
	Value uint64
}

// fwpPtrValue0 mirrors fwpValue0 for reading C-allocated pointer union arms without uintptr->unsafe.Pointer casts.
type fwpPtrValue0 struct {
	Type uint32
	Ptr  unsafe.Pointer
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
	RawContextOrProviderContextKey [2]uint64
	Reserved                       *windows.GUID
	FilterId                       uint64
	EffectiveWeight                fwpValue0
}

type fwpmFilterEnumTemplate0 struct {
	ProviderKey             *windows.GUID
	LayerKey                windows.GUID
	EnumType                uint32
	Flags                   uint32
	ProviderContextTemplate unsafe.Pointer
	NumFilterConditions     uint32
	FilterCondition         *fwpmFilterCondition0
	ActionMask              uint32
	CalloutKey              *windows.GUID
}

func toWindowsGUID(g GUID) windows.GUID {
	return windows.GUID{
		Data1: g.Data1,
		Data2: g.Data2,
		Data3: g.Data3,
		Data4: g.Data4,
	}
}

func fromWindowsGUID(g windows.GUID) GUID {
	return GUID{
		Data1: g.Data1,
		Data2: g.Data2,
		Data3: g.Data3,
		Data4: g.Data4,
	}
}

func ipv4HostOrder(a, b, c, d byte) uint32 {
	return uint32(a)<<24 | uint32(b)<<16 | uint32(c)<<8 | uint32(d)
}

func fwpCallErr(op string, code uintptr) error {
	return fmt.Errorf("fence: %s: fwp/win32 error 0x%08x (%w)", op, uint32(code), windows.Errno(code))
}

func openWFPEngine() (windows.Handle, error) {
	sessName, err := windows.UTF16PtrFromString("Trellis Fence Session")
	if err != nil {
		return 0, err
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
		return 0, fwpCallErr("FwpmEngineOpen0", r)
	}
	return engine, nil
}

func closeWFPEngine(engine windows.Handle) error {
	if engine == 0 {
		return nil
	}
	if r, _, _ := procFwpmEngineClose0.Call(uintptr(engine)); r != 0 {
		return fwpCallErr("FwpmEngineClose0", r)
	}
	return nil
}

type preparedFilter struct {
	wanted   WantedFilter
	nameU16  *uint16
	sd       *windows.SECURITY_DESCRIPTOR
	sdBlob   fwpByteBlob
	v4Mask   fwpV4AddrAndMask
	v6Mask   fwpV6AddrAndMask
	ports    fwpRange0
	conds    []fwpmFilterCondition0
	layerKey windows.GUID
	action   uint32
}

func prepareFilters(wanted []WantedFilter) ([]preparedFilter, error) {
	out := make([]preparedFilter, len(wanted))
	sdCache := make(map[string]*windows.SECURITY_DESCRIPTOR)
	for i, w := range wanted {
		if _, err := windows.StringToSid(w.SID); err != nil {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: invalid Windows SID %q: %v", w.SID, err))
		}
		sd, ok := sdCache[w.SID]
		if !ok {
			var err error
			sd, err = windows.SecurityDescriptorFromString(w.SDDL)
			if err != nil {
				return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: build SD for SID %q: %v", w.SID, err))
			}
			sdCache[w.SID] = sd
		}
		nameU16, err := windows.UTF16PtrFromString(w.Name)
		if err != nil {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fence: filter name %q: %v", w.Name, err))
		}

		pf := &out[i]
		pf.wanted = w
		pf.nameU16 = nameU16
		pf.sd = sd
		pf.sdBlob = fwpByteBlob{
			Size: sd.Length(),
			Data: (*byte)(unsafe.Pointer(sd)),
		}
		pf.v4Mask = fwpV4AddrAndMask{
			Addr: ipv4HostOrder(127, 0, 0, 1),
			Mask: 0xFFFFFFFF,
		}
		pf.v6Mask = fwpV6AddrAndMask{
			Addr:         [16]byte{0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1},
			PrefixLength: 128,
		}
		pf.ports = fwpRange0{
			ValueLow:  fwpValue0{Type: fwpUint16, Value: uint64(w.PortStart)},
			ValueHigh: fwpValue0{Type: fwpUint16, Value: uint64(w.PortEnd)},
		}

		userCond := fwpmFilterCondition0{
			FieldKey:  fwpmConditionAleUserID,
			MatchType: fwpMatchEqual,
			ConditionValue: fwpValue0{
				Type:  fwpSecurityDescriptorType,
				Value: uint64(uintptr(unsafe.Pointer(&pf.sdBlob))),
			},
		}

		if w.Layer == WFPLayerV4 {
			pf.layerKey = fwpmLayerAleAuthConnectV4
		} else {
			pf.layerKey = fwpmLayerAleAuthConnectV6
		}
		if w.Action == WFPActionPermit {
			pf.action = fwpActionPermit
			var addrCond fwpmFilterCondition0
			if w.Layer == WFPLayerV4 {
				addrCond = fwpmFilterCondition0{
					FieldKey:  fwpmConditionIPRemoteAddress,
					MatchType: fwpMatchEqual,
					ConditionValue: fwpValue0{
						Type:  fwpV4AddrMask,
						Value: uint64(uintptr(unsafe.Pointer(&pf.v4Mask))),
					},
				}
			} else {
				addrCond = fwpmFilterCondition0{
					FieldKey:  fwpmConditionIPRemoteAddress,
					MatchType: fwpMatchEqual,
					ConditionValue: fwpValue0{
						Type:  fwpV6AddrMask,
						Value: uint64(uintptr(unsafe.Pointer(&pf.v6Mask))),
					},
				}
			}
			portCond := fwpmFilterCondition0{
				FieldKey:  fwpmConditionIPRemotePort,
				MatchType: fwpMatchRange,
				ConditionValue: fwpValue0{
					Type:  fwpRangeType,
					Value: uint64(uintptr(unsafe.Pointer(&pf.ports))),
				},
			}
			pf.conds = []fwpmFilterCondition0{userCond, addrCond, portCond}
		} else {
			pf.action = fwpActionBlock
			pf.conds = []fwpmFilterCondition0{userCond}
		}
	}
	return out, nil
}

func applyWFP(wanted []WantedFilter) error {
	prepared, err := prepareFilters(wanted)
	if err != nil {
		return err
	}
	provName, err := windows.UTF16PtrFromString(TrellisProviderName)
	if err != nil {
		return err
	}
	subName, err := windows.UTF16PtrFromString(TrellisSubLayerName)
	if err != nil {
		return err
	}

	engine, err := openWFPEngine()
	if err != nil {
		return err
	}
	defer func() { _ = closeWFPEngine(engine) }()

	if r, _, _ := procFwpmTransactionBegin0.Call(uintptr(engine), 0); r != 0 {
		return fwpCallErr("FwpmTransactionBegin0", r)
	}
	committed := false
	defer func() {
		if !committed {
			procFwpmTransactionAbort0.Call(uintptr(engine))
		}
	}()

	provKey := toWindowsGUID(TrellisProviderGUID)
	subKey := toWindowsGUID(TrellisSubLayerGUID)

	if err := deleteAllSubLayerFilters(engine, subKey); err != nil {
		return err
	}
	if err := ensurePersistentProviderAndSubLayer(engine, provKey, subKey, provName, subName); err != nil {
		return err
	}

	for i := range prepared {
		pf := &prepared[i]
		flt := fwpmFilter0{
			FilterKey:           toWindowsGUID(pf.wanted.Key),
			DisplayData:         fwpmDisplayData0{Name: pf.nameU16},
			Flags:               fwpmFilterFlagPersistent,
			ProviderKey:         &provKey,
			LayerKey:            pf.layerKey,
			SubLayerKey:         subKey,
			Weight:              fwpValue0{Type: fwpUint8, Value: uint64(pf.wanted.Weight)},
			NumFilterConditions: uint32(len(pf.conds)),
			FilterCondition:     &pf.conds[0],
			Action:              fwpmAction0{Type: pf.action},
		}
		var id uint64
		r, _, _ := procFwpmFilterAdd0.Call(
			uintptr(engine),
			uintptr(unsafe.Pointer(&flt)),
			0,
			uintptr(unsafe.Pointer(&id)),
		)
		runtime.KeepAlive(&flt)
		if r != 0 {
			return fwpCallErr("FwpmFilterAdd0("+pf.wanted.Name+")", r)
		}
	}

	if r, _, _ := procFwpmTransactionCommit0.Call(uintptr(engine)); r != 0 {
		return fwpCallErr("FwpmTransactionCommit0", r)
	}
	runtime.KeepAlive(prepared)
	runtime.KeepAlive(provName)
	runtime.KeepAlive(subName)
	runtime.KeepAlive(&provKey)
	runtime.KeepAlive(&subKey)
	committed = true
	return nil
}

func ensurePersistentProviderAndSubLayer(engine windows.Handle, provKey, subKey windows.GUID, provName, subName *uint16) error {
	var provPtr *fwpmProvider0
	provExists := false
	provPersistent := false
	r, _, _ := procFwpmProviderGetByKey0.Call(
		uintptr(engine),
		uintptr(unsafe.Pointer(&provKey)),
		uintptr(unsafe.Pointer(&provPtr)),
	)
	if r == 0 {
		provExists = true
		if provPtr != nil {
			provPersistent = (provPtr.Flags & fwpmProviderFlagPersistent) != 0
			procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&provPtr)))
		}
	} else if uint32(r) != fwpEProviderNotFound {
		return fwpCallErr("FwpmProviderGetByKey0", r)
	}

	var subPtr *fwpmSubLayer0
	subExists := false
	subValid := false
	r, _, _ = procFwpmSubLayerGetByKey0.Call(
		uintptr(engine),
		uintptr(unsafe.Pointer(&subKey)),
		uintptr(unsafe.Pointer(&subPtr)),
	)
	if r == 0 {
		subExists = true
		if subPtr != nil {
			subValid = (subPtr.Flags&fwpmSubLayerFlagPersistent) != 0 &&
				subPtr.ProviderKey != nil &&
				*subPtr.ProviderKey == provKey
			procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&subPtr)))
		}
	} else if uint32(r) != fwpESubLayerNotFound {
		return fwpCallErr("FwpmSubLayerGetByKey0", r)
	}

	if provExists && !provPersistent {
		if subExists {
			if r, _, _ := procFwpmSubLayerDeleteByKey0.Call(uintptr(engine), uintptr(unsafe.Pointer(&subKey))); r != 0 && uint32(r) != fwpESubLayerNotFound {
				return fwpCallErr("FwpmSubLayerDeleteByKey0", r)
			}
			subExists = false
		}
		if r, _, _ := procFwpmProviderDeleteByKey0.Call(uintptr(engine), uintptr(unsafe.Pointer(&provKey))); r != 0 && uint32(r) != fwpEProviderNotFound {
			return fwpCallErr("FwpmProviderDeleteByKey0", r)
		}
		provExists = false
	}

	if !provExists {
		prov := fwpmProvider0{
			ProviderKey: provKey,
			DisplayData: fwpmDisplayData0{Name: provName},
			Flags:       fwpmProviderFlagPersistent,
		}
		r, _, _ := procFwpmProviderAdd0.Call(uintptr(engine), uintptr(unsafe.Pointer(&prov)), 0)
		runtime.KeepAlive(&prov)
		if r != 0 {
			return fwpCallErr("FwpmProviderAdd0", r)
		}
	}

	if subExists && !subValid {
		if r, _, _ := procFwpmSubLayerDeleteByKey0.Call(uintptr(engine), uintptr(unsafe.Pointer(&subKey))); r != 0 && uint32(r) != fwpESubLayerNotFound {
			return fwpCallErr("FwpmSubLayerDeleteByKey0", r)
		}
		subExists = false
	}

	if !subExists {
		sub := fwpmSubLayer0{
			SubLayerKey: subKey,
			DisplayData: fwpmDisplayData0{Name: subName},
			Flags:       fwpmSubLayerFlagPersistent,
			ProviderKey: &provKey,
			Weight:      TrellisSubLayerWeight,
		}
		r, _, _ := procFwpmSubLayerAdd0.Call(uintptr(engine), uintptr(unsafe.Pointer(&sub)), 0)
		runtime.KeepAlive(&sub)
		if r != 0 {
			return fwpCallErr("FwpmSubLayerAdd0", r)
		}
	}
	return nil
}

func deleteAllSubLayerFilters(engine windows.Handle, subKey windows.GUID) error {
	ids, err := enumerateSubLayerFilterIDs(engine, subKey)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if r, _, _ := procFwpmFilterDeleteById0.Call(uintptr(engine), uintptr(id)); r != 0 && uint32(r) != fwpEFailFilterNotFound {
			return fwpCallErr("FwpmFilterDeleteById0", r)
		}
	}
	return nil
}

func enumerateSubLayerFilterIDs(engine windows.Handle, subKey windows.GUID) ([]uint64, error) {
	var enumHandle windows.Handle
	r, _, _ := procFwpmFilterCreateEnumHandle0.Call(uintptr(engine), 0, uintptr(unsafe.Pointer(&enumHandle)))
	if r != 0 {
		return nil, fwpCallErr("FwpmFilterCreateEnumHandle0", r)
	}
	defer func() {
		procFwpmFilterDestroyEnumHandle0.Call(uintptr(engine), uintptr(enumHandle))
	}()

	const batchSize = 128
	var ids []uint64
	for {
		var entries **fwpmFilter0
		var numReturned uint32
		r, _, _ := procFwpmFilterEnum0.Call(
			uintptr(engine),
			uintptr(enumHandle),
			batchSize,
			uintptr(unsafe.Pointer(&entries)),
			uintptr(unsafe.Pointer(&numReturned)),
		)
		if r != 0 {
			if entries != nil {
				procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&entries)))
			}
			return nil, fwpCallErr("FwpmFilterEnum0", r)
		}
		if numReturned > 0 && entries != nil {
			slice := unsafe.Slice(entries, numReturned)
			for _, flt := range slice {
				if flt != nil && flt.SubLayerKey == subKey {
					ids = append(ids, flt.FilterId)
				}
			}
		}
		if entries != nil {
			procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&entries)))
		}
		if numReturned < batchSize {
			break
		}
	}
	return ids, nil
}

func removeWFP() error {
	engine, err := openWFPEngine()
	if err != nil {
		return err
	}
	defer func() { _ = closeWFPEngine(engine) }()

	if r, _, _ := procFwpmTransactionBegin0.Call(uintptr(engine), 0); r != 0 {
		return fwpCallErr("FwpmTransactionBegin0", r)
	}
	committed := false
	defer func() {
		if !committed {
			procFwpmTransactionAbort0.Call(uintptr(engine))
		}
	}()

	provKey := toWindowsGUID(TrellisProviderGUID)
	subKey := toWindowsGUID(TrellisSubLayerGUID)

	if err := deleteAllSubLayerFilters(engine, subKey); err != nil {
		return err
	}
	if r, _, _ := procFwpmSubLayerDeleteByKey0.Call(uintptr(engine), uintptr(unsafe.Pointer(&subKey))); r != 0 && uint32(r) != fwpESubLayerNotFound {
		return fwpCallErr("FwpmSubLayerDeleteByKey0", r)
	}
	if r, _, _ := procFwpmProviderDeleteByKey0.Call(uintptr(engine), uintptr(unsafe.Pointer(&provKey))); r != 0 && uint32(r) != fwpEProviderNotFound {
		return fwpCallErr("FwpmProviderDeleteByKey0", r)
	}

	if r, _, _ := procFwpmTransactionCommit0.Call(uintptr(engine)); r != 0 {
		return fwpCallErr("FwpmTransactionCommit0", r)
	}
	committed = true
	return nil
}

func deleteWFPFilterByKey(key GUID) error {
	engine, err := openWFPEngine()
	if err != nil {
		return err
	}
	defer func() { _ = closeWFPEngine(engine) }()

	k := toWindowsGUID(key)
	if r, _, _ := procFwpmFilterDeleteByKey0.Call(uintptr(engine), uintptr(unsafe.Pointer(&k))); r != 0 {
		return fwpCallErr("FwpmFilterDeleteByKey0", r)
	}
	runtime.KeepAlive(&k)
	return nil
}

func readObservedWFPState() (ObservedWFPState, error) {
	engine, err := openWFPEngine()
	if err != nil {
		return ObservedWFPState{}, err
	}
	defer func() { _ = closeWFPEngine(engine) }()

	provKey := toWindowsGUID(TrellisProviderGUID)
	subKey := toWindowsGUID(TrellisSubLayerGUID)
	var obs ObservedWFPState

	var provPtr *fwpmProvider0
	r, _, _ := procFwpmProviderGetByKey0.Call(
		uintptr(engine),
		uintptr(unsafe.Pointer(&provKey)),
		uintptr(unsafe.Pointer(&provPtr)),
	)
	if r == 0 {
		obs.ProviderPresent = true
		if provPtr != nil {
			obs.ProviderPersistent = (provPtr.Flags & fwpmProviderFlagPersistent) != 0
			procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&provPtr)))
		}
	} else if uint32(r) != fwpEProviderNotFound {
		return ObservedWFPState{}, fwpCallErr("FwpmProviderGetByKey0", r)
	}

	var subPtr *fwpmSubLayer0
	r, _, _ = procFwpmSubLayerGetByKey0.Call(
		uintptr(engine),
		uintptr(unsafe.Pointer(&subKey)),
		uintptr(unsafe.Pointer(&subPtr)),
	)
	if r == 0 {
		obs.SubLayerPresent = true
		if subPtr != nil {
			obs.SubLayerPersistent = (subPtr.Flags & fwpmSubLayerFlagPersistent) != 0
			obs.SubLayerWeight = subPtr.Weight
			obs.SubLayerProviderOK = subPtr.ProviderKey != nil && *subPtr.ProviderKey == provKey
			procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&subPtr)))
		}
	} else if uint32(r) != fwpESubLayerNotFound {
		return ObservedWFPState{}, fwpCallErr("FwpmSubLayerGetByKey0", r)
	}

	var enumHandle windows.Handle
	r, _, _ = procFwpmFilterCreateEnumHandle0.Call(uintptr(engine), 0, uintptr(unsafe.Pointer(&enumHandle)))
	if r != 0 {
		return ObservedWFPState{}, fwpCallErr("FwpmFilterCreateEnumHandle0", r)
	}
	defer func() {
		procFwpmFilterDestroyEnumHandle0.Call(uintptr(engine), uintptr(enumHandle))
	}()

	const batchSize = 128
	for {
		var entries **fwpmFilter0
		var numReturned uint32
		r, _, _ := procFwpmFilterEnum0.Call(
			uintptr(engine),
			uintptr(enumHandle),
			batchSize,
			uintptr(unsafe.Pointer(&entries)),
			uintptr(unsafe.Pointer(&numReturned)),
		)
		if r != 0 {
			if entries != nil {
				procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&entries)))
			}
			return ObservedWFPState{}, fwpCallErr("FwpmFilterEnum0", r)
		}
		if numReturned > 0 && entries != nil {
			slice := unsafe.Slice(entries, numReturned)
			for _, flt := range slice {
				if flt != nil && flt.SubLayerKey == subKey {
					obs.Filters = append(obs.Filters, parseObservedFilter(flt))
				}
			}
		}
		if entries != nil {
			procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&entries)))
		}
		if numReturned < batchSize {
			break
		}
	}

	runtime.KeepAlive(&provKey)
	runtime.KeepAlive(&subKey)
	return obs, nil
}

func parseObservedFilter(flt *fwpmFilter0) ObservedFilter {
	obs := ObservedFilter{
		Key:        fromWindowsGUID(flt.FilterKey),
		Persistent: (flt.Flags & fwpmFilterFlagPersistent) != 0,
	}
	if flt.DisplayData.Name != nil {
		obs.Name = windows.UTF16PtrToString(flt.DisplayData.Name)
	}
	if flt.ProviderKey != nil {
		obs.HasProviderKey = true
		obs.ProviderKey = fromWindowsGUID(*flt.ProviderKey)
	}
	switch flt.LayerKey {
	case fwpmLayerAleAuthConnectV4:
		obs.Layer = WFPLayerV4
	case fwpmLayerAleAuthConnectV6:
		obs.Layer = WFPLayerV6
	default:
		obs.Layer = WFPLayerOther
	}
	switch flt.Action.Type {
	case fwpActionPermit:
		obs.Action = WFPActionPermit
	case fwpActionBlock:
		obs.Action = WFPActionBlock
	default:
		obs.Action = WFPActionOther
	}
	if flt.Weight.Type == fwpUint8 {
		obs.HasUint8Weight = true
		obs.Weight = uint8(flt.Weight.Value)
	}

	if flt.NumFilterConditions == 0 || flt.FilterCondition == nil {
		return obs
	}
	conds := unsafe.Slice(flt.FilterCondition, flt.NumFilterConditions)
	for i := range conds {
		c := &conds[i]
		ptrVal := (*fwpPtrValue0)(unsafe.Pointer(&c.ConditionValue))
		switch c.FieldKey {
		case fwpmConditionAleUserID:
			if obs.HasUserCond || c.MatchType != fwpMatchEqual || c.ConditionValue.Type != fwpSecurityDescriptorType || ptrVal.Ptr == nil {
				obs.ExtraConditions++
				continue
			}
			blob := (*fwpByteBlob)(ptrVal.Ptr)
			if blob.Size < 20 || blob.Data == nil {
				obs.ExtraConditions++
				continue
			}
			sd := (*windows.SECURITY_DESCRIPTOR)(unsafe.Pointer(blob.Data))
			if !sd.IsValid() {
				obs.ExtraConditions++
				continue
			}
			obs.HasUserCond = true
			obs.SID, obs.SDDL = parseUserMatchSD(sd)

		case fwpmConditionIPRemoteAddress:
			if obs.HasAddrCond || c.MatchType != fwpMatchEqual || ptrVal.Ptr == nil {
				obs.ExtraConditions++
				continue
			}
			switch c.ConditionValue.Type {
			case fwpV4AddrMask:
				m := (*fwpV4AddrAndMask)(ptrVal.Ptr)
				obs.HasAddrCond = true
				obs.RemoteLoopback = m.Addr == ipv4HostOrder(127, 0, 0, 1) && m.Mask == 0xFFFFFFFF
			case fwpV6AddrMask:
				m := (*fwpV6AddrAndMask)(ptrVal.Ptr)
				obs.HasAddrCond = true
				obs.RemoteLoopback = m.Addr == [16]byte{0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1} && m.PrefixLength == 128
			default:
				obs.ExtraConditions++
			}

		case fwpmConditionIPRemotePort:
			if obs.HasPortCond || c.MatchType != fwpMatchRange || c.ConditionValue.Type != fwpRangeType || ptrVal.Ptr == nil {
				obs.ExtraConditions++
				continue
			}
			rng := (*fwpRange0)(ptrVal.Ptr)
			if rng.ValueLow.Type != fwpUint16 || rng.ValueHigh.Type != fwpUint16 {
				obs.ExtraConditions++
				continue
			}
			obs.HasPortCond = true
			obs.PortStart = uint16(rng.ValueLow.Value)
			obs.PortEnd = uint16(rng.ValueHigh.Value)

		default:
			obs.ExtraConditions++
		}
	}
	return obs
}

func parseUserMatchSD(sd *windows.SECURITY_DESCRIPTOR) (sidStr, sddlStr string) {
	sddlStr = strings.TrimSpace(sd.String())
	owner, _, ownerErr := sd.Owner()
	group, _, groupErr := sd.Group()
	dacl, _, daclErr := sd.DACL()
	if daclErr != nil || dacl == nil || dacl.AceCount != 1 {
		return "", sddlStr
	}

	// ACCESS_ALLOWED_ACE immediately follows the 8-byte ACL header.
	acePtr := unsafe.Add(unsafe.Pointer(dacl), unsafe.Sizeof(*dacl))
	aceType := *(*uint8)(acePtr)
	aceFlags := *(*uint8)(unsafe.Add(acePtr, 1))
	aceSize := *(*uint16)(unsafe.Add(acePtr, 2))
	mask := *(*uint32)(unsafe.Add(acePtr, 4))
	if aceType != 0 || aceSize < 16 {
		return "", sddlStr
	}
	sidPtr := (*windows.SID)(unsafe.Add(acePtr, 8))
	if !sidPtr.IsValid() {
		return "", sddlStr
	}
	sidStr = sidPtr.String()
	if ownerErr == nil && owner != nil && owner.IsWellKnown(windows.WinLocalSystemSid) &&
		groupErr == nil && group != nil && group.IsWellKnown(windows.WinLocalSystemSid) &&
		aceFlags == 0 && mask == 0x1 {
		sddlStr = WFPUserMatchSDDL(sidStr)
	}
	return sidStr, sddlStr
}
