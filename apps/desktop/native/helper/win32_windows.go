// The Windows functions the helper calls, and the shapes they take.

package main

import (
	"syscall"
	"unsafe"
)

// Libraries are named by their full path in the system folder. A bare name would be looked for beside
// the program first, where anyone who can write there could plant one.
var systemFolder = func() string {
	k := syscall.NewLazyDLL("kernel32.dll").NewProc("GetSystemDirectoryW")
	var b [300]uint16
	n, _, _ := k.Call(uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)))
	if n == 0 || int(n) >= len(b) {
		return `C:\Windows\System32`
	}
	return syscall.UTF16ToString(b[:n])
}()

func library(name string) *syscall.LazyDLL { return syscall.NewLazyDLL(systemFolder + `\` + name) }

var (
	user32   = library("user32.dll")
	kernel32 = library("kernel32.dll")
	gdi32    = library("gdi32.dll")
	dwmapi   = library("dwmapi.dll")
	shcore   = library("shcore.dll")
	advapi32 = library("advapi32.dll")
	version  = library("version.dll")
	ole32    = library("ole32.dll")
	oleaut32 = library("oleaut32.dll")
	shell32  = library("shell32.dll")
	ntdll    = library("ntdll.dll")

	pEnumWindows          = user32.NewProc("EnumWindows")
	pGetWindowText        = user32.NewProc("GetWindowTextW")
	pGetClassName         = user32.NewProc("GetClassNameW")
	pGetWindowRect        = user32.NewProc("GetWindowRect")
	pIsWindow             = user32.NewProc("IsWindow")
	pIsWindowVisible      = user32.NewProc("IsWindowVisible")
	pIsIconic             = user32.NewProc("IsIconic")
	pIsZoomed             = user32.NewProc("IsZoomed")
	pIsWindowEnabled      = user32.NewProc("IsWindowEnabled")
	pIsHungAppWindow      = user32.NewProc("IsHungAppWindow")
	pGetWindow            = user32.NewProc("GetWindow")
	pGetWindowLong        = user32.NewProc("GetWindowLongPtrW")
	pGetWindowThread      = user32.NewProc("GetWindowThreadProcessId")
	pGetForegroundWindow  = user32.NewProc("GetForegroundWindow")
	pSetForegroundWindow  = user32.NewProc("SetForegroundWindow")
	pGetLastActivePopup   = user32.NewProc("GetLastActivePopup")
	pGetAncestor          = user32.NewProc("GetAncestor")
	pWindowFromPoint      = user32.NewProc("WindowFromPoint")
	pFindWindowEx         = user32.NewProc("FindWindowExW")
	pGetWindowPlacement   = user32.NewProc("GetWindowPlacement")
	pShowWindowAsync      = user32.NewProc("ShowWindowAsync")
	pSetWindowPos         = user32.NewProc("SetWindowPos")
	pPostMessage          = user32.NewProc("PostMessageW")
	pSendMessageTimeout   = user32.NewProc("SendMessageTimeoutW")
	pGetCursorPos         = user32.NewProc("GetCursorPos")
	pSendInput            = user32.NewProc("SendInput")
	pMapVirtualKey        = user32.NewProc("MapVirtualKeyW")
	pGetSystemMetrics     = user32.NewProc("GetSystemMetrics")
	pEnumDisplayMonitors  = user32.NewProc("EnumDisplayMonitors")
	pGetMonitorInfo       = user32.NewProc("GetMonitorInfoW")
	pMonitorFromWindow    = user32.NewProc("MonitorFromWindow")
	pSetDpiAwareness      = user32.NewProc("SetProcessDpiAwarenessContext")
	pOpenInputDesktop     = user32.NewProc("OpenInputDesktop")
	pCloseDesktop         = user32.NewProc("CloseDesktop")
	pGetUserObject        = user32.NewProc("GetUserObjectInformationW")
	pSetWindowsHook       = user32.NewProc("SetWindowsHookExW")
	pCallNextHook         = user32.NewProc("CallNextHookEx")
	pUnhookWindowsHook    = user32.NewProc("UnhookWindowsHookEx")
	pSetWinEventHook      = user32.NewProc("SetWinEventHook")
	pUnhookWinEvent       = user32.NewProc("UnhookWinEvent")
	pGetMessage           = user32.NewProc("GetMessageW")
	pPeekMessage          = user32.NewProc("PeekMessageW")
	pDispatchMessage      = user32.NewProc("DispatchMessageW")
	pPostThreadMessage    = user32.NewProc("PostThreadMessageW")
	pCreateWindow         = user32.NewProc("CreateWindowExW")
	pOpenClipboard        = user32.NewProc("OpenClipboard")
	pCloseClipboard       = user32.NewProc("CloseClipboard")
	pEmptyClipboard       = user32.NewProc("EmptyClipboard")
	pGetClipboardData     = user32.NewProc("GetClipboardData")
	pSetClipboardData     = user32.NewProc("SetClipboardData")
	pEnumClipboardFormats = user32.NewProc("EnumClipboardFormats")
	pGetClipboardName     = user32.NewProc("GetClipboardFormatNameW")
	pGetClipboardSequence = user32.NewProc("GetClipboardSequenceNumber")
	pPrintWindow          = user32.NewProc("PrintWindow")
	pGetDC                = user32.NewProc("GetDC")
	pGetWindowDC          = user32.NewProc("GetWindowDC")
	pGetDpiForWindow      = user32.NewProc("GetDpiForWindow")
	pGetClipboardOwner    = user32.NewProc("GetClipboardOwner")
	pTranslateMessage     = user32.NewProc("TranslateMessage")
	pGetAsyncKeyState     = user32.NewProc("GetAsyncKeyState")
	pGetLastInputInfo     = user32.NewProc("GetLastInputInfo")
	pReleaseDC            = user32.NewProc("ReleaseDC")

	pCreateCompatibleDC = gdi32.NewProc("CreateCompatibleDC")
	pCreateDIBSection   = gdi32.NewProc("CreateDIBSection")
	pSelectObject       = gdi32.NewProc("SelectObject")
	pGetCurrentObject   = gdi32.NewProc("GetCurrentObject")
	pGetObject          = gdi32.NewProc("GetObjectW")
	pDeleteObject       = gdi32.NewProc("DeleteObject")
	pDeleteDC           = gdi32.NewProc("DeleteDC")
	pGdiFlush           = gdi32.NewProc("GdiFlush")

	pDwmGetWindowAttribute = dwmapi.NewProc("DwmGetWindowAttribute")
	pGetDpiForMonitor      = shcore.NewProc("GetDpiForMonitor")

	pOpenProcess        = kernel32.NewProc("OpenProcess")
	pQueryImageName     = kernel32.NewProc("QueryFullProcessImageNameW")
	pGlobalAlloc        = kernel32.NewProc("GlobalAlloc")
	pGlobalFree         = kernel32.NewProc("GlobalFree")
	pGlobalLock         = kernel32.NewProc("GlobalLock")
	pGlobalUnlock       = kernel32.NewProc("GlobalUnlock")
	pGlobalSize         = kernel32.NewProc("GlobalSize")
	pGetCurrentThreadID = kernel32.NewProc("GetCurrentThreadId")
	pGetModuleHandle    = kernel32.NewProc("GetModuleHandleW")
	pGetDriveType       = kernel32.NewProc("GetDriveTypeW")
	pGetTickCount       = kernel32.NewProc("GetTickCount")

	pOpenProcessToken    = advapi32.NewProc("OpenProcessToken")
	pGetTokenInformation = advapi32.NewProc("GetTokenInformation")

	pFileVersionSize = version.NewProc("GetFileVersionInfoSizeW")
	pFileVersionInfo = version.NewProc("GetFileVersionInfoW")
	pVerQueryValue   = version.NewProc("VerQueryValueW")

	pCoInitialize     = ole32.NewProc("CoInitializeEx")
	pCoCreateInstance = ole32.NewProc("CoCreateInstance")
	pCoTaskMemFree    = ole32.NewProc("CoTaskMemFree")
	pSysAllocString   = oleaut32.NewProc("SysAllocStringLen")
	pSysFreeString    = oleaut32.NewProc("SysFreeString")
	pSysStringLen     = oleaut32.NewProc("SysStringLen")
	pVariantClear     = oleaut32.NewProc("VariantClear")

	pShellExecute    = shell32.NewProc("ShellExecuteExW")
	pItemFromParsing = shell32.NewProc("SHCreateItemFromParsingName")
	pRtlGetVersion   = ntdll.NewProc("RtlGetVersion")
	pAllowFront      = user32.NewProc("AllowSetForegroundWindow")
)

type wPoint struct{ X, Y int32 }

// packed is a point as an argument: both halves in one register.
func (p wPoint) packed() uintptr { return uintptr(uint32(p.X)) | uintptr(uint32(p.Y))<<32 }

type wRect struct{ Left, Top, Right, Bottom int32 }

func (r wRect) rect() Rect {
	return Rect{float64(r.Left), float64(r.Top), float64(r.Right - r.Left), float64(r.Bottom - r.Top)}
}

type wMsg struct {
	Window  uintptr
	Message uint32
	W, L    uintptr
	Time    uint32
	At      wPoint
	_       uint32
}

// One INPUT is 40 bytes on a 64-bit system, with a key or a pointer event in it.
type keyInput struct {
	kind  uint32
	_     uint32
	vk    uint16
	scan  uint16
	flags uint32
	time  uint32
	_     uint32
	extra uintptr
	_     [8]byte
}

type mouseInput struct {
	kind   uint32
	_      uint32
	dx, dy int32
	data   int32
	flags  uint32
	time   uint32
	_      uint32
	extra  uintptr
}

const inputSize = 40

// The build fails here if either is not the size Windows expects.
var (
	_ = [1]struct{}{}[unsafe.Sizeof(keyInput{})-inputSize]
	_ = [1]struct{}{}[unsafe.Sizeof(mouseInput{})-inputSize]
	_ = [1]struct{}{}[unsafe.Offsetof(keyInput{}.extra)-24]
	_ = [1]struct{}{}[unsafe.Offsetof(mouseInput{}.extra)-32]
	_ = [1]struct{}{}[unsafe.Sizeof(variant{})-24]
	_ = [1]struct{}{}[unsafe.Sizeof(shellExecute{})-112]
	_ = [1]struct{}{}[unsafe.Sizeof(wMsg{})-48]
	_ = [1]struct{}{}[unsafe.Sizeof(monitorInfo{})-104]
	_ = [1]struct{}{}[unsafe.Sizeof(bitmapInfo{})-44]
	_ = [1]struct{}{}[unsafe.Sizeof(placement{})-44]
	_ = [1]struct{}{}[unsafe.Sizeof(bitmap{})-32]
)

type keyHook struct {
	vk, scan, flags, time uint32
	extra                 uintptr
}

type mouseHook struct {
	at                wPoint
	data, flags, time uint32
	extra             uintptr
}

type monitorInfo struct {
	size          uint32
	monitor, work wRect
	flags         uint32
	device        [32]uint16
}

type bitmapInfo struct {
	size           uint32
	width, height  int32
	planes, bits   uint16
	compression    uint32
	image          uint32
	xPerM, yPerM   int32
	used, required uint32
	_              uint32
}

type shellExecute struct {
	size      uint32
	mask      uint32
	window    uintptr
	verb      *uint16
	file      *uint16
	params    *uint16
	directory *uint16
	show      int32
	_         uint32
	instance  uintptr
	list      uintptr
	class     *uint16
	key       uintptr
	hot       uint32
	_         uint32
	icon      uintptr
	process   uintptr
}

// at turns an address Windows handed over into a pointer. The memory is Windows' own, never Go's.
func at[T any](addr uintptr) *T { return *(**T)(unsafe.Pointer(&addr)) }

func wide(s string) *uint16 {
	p, err := syscall.UTF16PtrFromString(s)
	if err != nil {
		p, _ = syscall.UTF16PtrFromString("")
	}
	return p
}

func yes(r uintptr, _ uintptr, _ error) bool { return r&0xffffffff != 0 }

func className(h uintptr) string {
	var b [256]uint16
	n, _, _ := pGetClassName.Call(h, uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)))
	return syscall.UTF16ToString(b[:n])
}

func windowText(h uintptr) string {
	var b [512]uint16
	n, _, _ := pGetWindowText.Call(h, uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)))
	return syscall.UTF16ToString(b[:n])
}

const (
	gwlStyle   = ^uintptr(15) // -16
	gwlExStyle = ^uintptr(19) // -20
)

func style(h, which uintptr) uint32 {
	v, _, _ := pGetWindowLong.Call(h, which)
	return uint32(v)
}

func processOf(h uintptr) int {
	var pid uint32
	pGetWindowThread.Call(h, uintptr(unsafe.Pointer(&pid)))
	return int(pid)
}
