// Calling COM objects by hand: a method is a place in a table (uia_ids.go).

package main

import (
	"syscall"
	"unsafe"
)

var (
	clsidAutomation8 = guid{0xe22ad333, 0xb25f, 0x460c, [8]byte{0x83, 0xd0, 0x05, 0x81, 0x10, 0x73, 0x95, 0xc9}}
	iidAutomation    = guid{0x30cbe57d, 0xd9d0, 0x452a, [8]byte{0xab, 0x13, 0x7a, 0xc5, 0xac, 0x48, 0x25, 0xee}}
	iidAutomation2   = guid{0x34723aff, 0x0c9d, 0x49d0, [8]byte{0x98, 0x96, 0x7a, 0xb5, 0x2d, 0xf8, 0xcd, 0x8a}}
	iidShellItem     = guid{0x43826d1e, 0xe718, 0x42ee, [8]byte{0xbc, 0x55, 0xa1, 0xe2, 0x61, 0xc3, 0x7b, 0xfe}}
	iidShellItem2    = guid{0x7e9fb0d3, 0x919f, 0x4307, [8]byte{0xab, 0x2e, 0x9b, 0x18, 0x60, 0x31, 0x0c, 0x93}}
	iidEnumItems     = guid{0x70629033, 0xe363, 0x4a28, [8]byte{0xa5, 0x67, 0x0d, 0xb7, 0x80, 0x06, 0xe6, 0xd7}}
	bhidEnumItems    = guid{0x94f60519, 0x2850, 0x4924, [8]byte{0xaa, 0x5a, 0xd1, 0x5e, 0x84, 0x86, 0x80, 0x39}}
)

const (
	vtQuery   = 0
	vtRelease = 2

	vtShellItem_BindToHandler  = 3
	vtShellItem_GetDisplayName = 5
	vtShellItem2_GetString     = 17
	vtEnumShellItems_Next      = 3
)

// object is a COM object. Its memory belongs to COM, never to Go.
type object = unsafe.Pointer

// call runs one method. Everything handed to it stays where it is until it returns.
//
//go:uintptrescapes
func call(o object, method int, args ...uintptr) uint32 {
	table := *(*unsafe.Pointer)(o)
	fn := *(*uintptr)(unsafe.Add(table, method*8))
	all := make([]uintptr, 0, 8)
	all = append(all, uintptr(o))
	r, _, _ := syscall.SyscallN(fn, append(all, args...)...)
	return uint32(r)
}

func failed(hr uint32) bool { return hr&0x80000000 != 0 }

// told turns an answer into the reasons the deciding half knows.
func answer(hr uint32) error {
	if !failed(hr) {
		return nil
	}
	switch hr {
	case 0x80131505, // UIA_E_TIMEOUT
		0x8001011F: // RPC_E_TIMEOUT
		return errSlow
	case 0x80040201, // UIA_E_ELEMENTNOTAVAILABLE
		0x80010108, // RPC_E_DISCONNECTED
		0x800706BA, // the app has gone
		0x800706BE, // it went during the call
		0x800706BF: // or just before it
		return errGone
	case 0x80040200: // UIA_E_ELEMENTNOTENABLED
		return errGreyed
	case 0x80040204, // UIA_E_NOTSUPPORTED
		0x80131509, // UIA_E_INVALIDOPERATION
		0x80004001, // E_NOTIMPL
		0x80004002, // E_NOINTERFACE
		0x80070005, // E_ACCESSDENIED
		0x80070057: // E_INVALIDARG
		return errNo
	}
	// Any other error may have come after the app did it.
	return errUnsure
}

func release(o object) {
	if o != nil {
		call(o, vtRelease)
	}
}

func query(o object, id *guid) object {
	var out object
	if failed(call(o, vtQuery, uintptr(unsafe.Pointer(id)), uintptr(unsafe.Pointer(&out)))) {
		return nil
	}
	return out
}

type variant struct {
	kind uint16
	_    [3]uint16
	val  uint64
	_    uint64
}

func (v *variant) clear() { pVariantClear.Call(uintptr(unsafe.Pointer(v))) }

const (
	vtI4   = 3
	vtBool = 11
)

// taken is the text of a string COM handed over, which is then given back.
func taken(b uintptr) string {
	if b == 0 {
		return ""
	}
	n, _, _ := pSysStringLen.Call(b)
	s := ""
	if n > 0 {
		s = string(utf16Decode(unsafe.Slice(at[uint16](b), int(uint32(n)))))
	}
	pSysFreeString.Call(b)
	return s
}

// lent is a string for a COM method to read. free gives it back.
func lent(s string) (b uintptr, free func()) {
	u := units(s)
	if len(u) == 0 {
		u = []uint16{0}
		b, _, _ = pSysAllocString.Call(uintptr(unsafe.Pointer(&u[0])), 0)
	} else {
		b, _, _ = pSysAllocString.Call(uintptr(unsafe.Pointer(&u[0])), uintptr(len(u)))
	}
	return b, func() { pSysFreeString.Call(b) }
}

const (
	apartmentMany = 0
	apartmentOne  = 2
)

func enterCOM(kind uintptr) { pCoInitialize.Call(0, kind) }
