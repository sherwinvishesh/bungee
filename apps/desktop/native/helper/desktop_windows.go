// Windows, apps, screens, pictures and the clipboard.

package main

import (
	"errors"
	"image"
	"image/draw"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

type desktop struct {
	uia *automation
	// pump is for what other apps do and for the clipboard, shell for opening things.
	pump, shell pump

	names struct {
		sync.Mutex
		of map[string]string
	}
	started struct {
		sync.Mutex
		at   time.Time
		apps []App
	}
	admin bool
}

func (d *desktop) Start(events Events) error {
	// Every place and size in real pixels, on each screen by its own scale.
	const perMonitorV2 = ^uintptr(3) // -4
	pSetDpiAwareness.Call(perMonitorV2)
	d.names.of = map[string]string{}
	d.admin = elevated(os.Getpid())

	hearing.heard = make(chan func(Events), 2048)
	go func() {
		for f := range hearing.heard {
			f(events)
		}
	}()

	// This thread stays for good: it keeps the kind of COM the others share alive.
	ready := make(chan error)
	go func() {
		runtime.LockOSThread()
		enterCOM(apartmentMany)
		var err error
		d.uia, err = newAutomation()
		ready <- err
		select {}
	}()
	if err := <-ready; err != nil {
		return err
	}

	// The shell wants a thread with a kind of its own, and one that answers messages: other programs wait
	// for any window on such a thread.
	d.shell.start(apartmentOne)
	d.pump.start(apartmentMany)
	d.pump.do(func() { watchFront(events) })
	go d.watchHooks()
	return nil
}

func (d *desktop) Stop()  {}
func (d *desktop) Enter() { enterCOM(apartmentMany) }

type osVersion struct {
	size, major, minor, build, platform uint32
	pack                                [128]uint16
}

func (d *desktop) Kind() string                    { return "windows" }
func (d *desktop) Limits() Limits                  { return Limits{} }
func (d *desktop) SetFullScreen(Handle, bool) bool { return false }

func (d *desktop) System() string {
	v := osVersion{size: uint32(unsafe.Sizeof(osVersion{}))}
	pRtlGetVersion.Call(uintptr(unsafe.Pointer(&v)))
	return "Windows " + itoa(int(v.major)) + "." + itoa(int(v.minor)) + "." + itoa(int(v.build))
}

// Lists are gathered by one callback each, made once: Go never gives one back.
var (
	gather struct {
		sync.Mutex
		list []uintptr
	}
	addToList = syscall.NewCallback(func(h, _ uintptr) uintptr {
		gather.list = append(gather.list, h)
		return 1
	})
	addScreen = syscall.NewCallback(func(m, _, _, _ uintptr) uintptr {
		gather.list = append(gather.list, m)
		return 1
	})
)

func gathered(run func()) []uintptr {
	gather.Lock()
	defer gather.Unlock()
	gather.list = nil
	run()
	return slices.Clone(gather.list)
}

func (d *desktop) Displays() []Display {
	var out []Display
	for _, m := range gathered(func() { pEnumDisplayMonitors.Call(0, 0, addScreen, 0) }) {
		i := monitorInfo{size: uint32(unsafe.Sizeof(monitorInfo{}))}
		if !yes(pGetMonitorInfo.Call(m, uintptr(unsafe.Pointer(&i)))) {
			continue
		}
		x, y := uint32(96), uint32(96)
		pGetDpiForMonitor.Call(m, 0, uintptr(unsafe.Pointer(&x)), uintptr(unsafe.Pointer(&y)))
		out = append(out, Display{ID: syscall.UTF16ToString(i.device[:]), Pixels: i.monitor.rect(), Scale: float64(x) / 96, Primary: i.flags&1 != 0})
	}
	return out
}

// Locked: whatever takes the keyboard away from the person's own desktop (the lock screen, a request for
// administrator rights, Ctrl+Alt+Delete) runs on a desktop this process cannot open.
func (d *desktop) Locked() bool {
	const readObjects, objectName = 0x0001, 2
	h, _, _ := pOpenInputDesktop.Call(0, 0, readObjects)
	if h == 0 {
		return true
	}
	defer pCloseDesktop.Call(h)
	var name [64]uint16
	var need uint32
	if !yes(pGetUserObject.Call(h, objectName, uintptr(unsafe.Pointer(&name[0])), unsafe.Sizeof(name), uintptr(unsafe.Pointer(&need)))) {
		return true
	}
	if !strings.EqualFold(syscall.UTF16ToString(name[:]), "Default") {
		return true
	}
	a, _ := d.AppOf(d.ProcessOf(d.Foreground()))
	return a.Exe == "lockapp.exe" || a.Exe == "logonui.exe"
}

// Parts of the desktop itself. They are always there, and none is a window a person works in.
var furniture = []string{"Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "NotifyIconOverflowWindow", "TopLevelWindowForOverflowXamlIsland", "tooltips_class32", "SysShadow", "IME", "MSCTFIME UI", "ForegroundStaging"}

const (
	frameClass = "ApplicationFrameWindow"
	coreClass  = "Windows.UI.Core.CoreWindow"

	wsPopup, wsCaption, wsThick           = 0x80000000, 0x00C00000, 0x00040000
	exTopmost, exThrough, exTool, exNoAct = 0x8, 0x20, 0x80, 0x08000000
	ownerOf                               = 4
	attrFrame, attrCloaked                = 9, 14
)

// appIn is the process of the app in a window. A Store app's window belongs to a frame process, with the
// app's own window inside.
func appIn(h uintptr) int {
	if className(h) == frameClass {
		if in, _, _ := pFindWindowEx.Call(h, 0, uintptr(unsafe.Pointer(wide(coreClass))), 0); in != 0 {
			return processOf(in)
		}
	}
	return processOf(h)
}

func frameOf(h uintptr) (Rect, bool) {
	var r wRect
	if hr, _, _ := pDwmGetWindowAttribute.Call(h, attrFrame, uintptr(unsafe.Pointer(&r)), unsafe.Sizeof(r)); !failed(uint32(hr)) {
		return r.rect(), true
	}
	return outerOf(h)
}

func outerOf(h uintptr) (Rect, bool) {
	var r wRect
	ok := yes(pGetWindowRect.Call(h, uintptr(unsafe.Pointer(&r))))
	return r.rect(), ok
}

type placement struct {
	size, flags, show uint32
	least, most       wPoint
	normal            wRect
}

func (d *desktop) Windows() []Window {
	var out []Window
	for _, h := range gathered(func() { pEnumWindows.Call(addToList, 0) }) {
		if w, ok := d.describe(h); ok {
			out = append(out, w)
		}
	}
	return out
}

func (d *desktop) describe(h uintptr) (Window, bool) {
	if !yes(pIsWindowVisible.Call(h)) {
		return Window{}, false
	}
	// Cloaked: there, but not shown. A sleeping Store app, or a window on another desktop.
	var cloaked uint32
	pDwmGetWindowAttribute.Call(h, attrCloaked, uintptr(unsafe.Pointer(&cloaked)), unsafe.Sizeof(cloaked))
	class := className(h)
	s, ex := style(h, gwlStyle), style(h, gwlExStyle)
	// A window that clicks fall through is a picture over the screen, not something to use.
	if cloaked != 0 || slices.Contains(furniture, class) || ex&exThrough != 0 {
		return Window{}, false
	}
	w := Window{ID: Handle(h), Class: class, Title: windowText(h), Minimized: yes(pIsIconic.Call(h)), Enabled: yes(pIsWindowEnabled.Call(h))}
	owner, _, _ := pGetWindow.Call(h, ownerOf)
	w.Owner = Handle(owner)
	if w.Minimized {
		p := placement{size: uint32(unsafe.Sizeof(placement{}))}
		pGetWindowPlacement.Call(h, uintptr(unsafe.Pointer(&p)))
		w.Rect = p.normal.rect()
		// Windows counts this one from the corner of the screen that the taskbar leaves free.
		if i, ok := screenOf(h); ok {
			w.Rect.X += float64(i.work.Left - i.monitor.Left)
			w.Rect.Y += float64(i.work.Top - i.monitor.Top)
		}
	} else {
		w.Rect, _ = frameOf(h)
	}
	if w.Rect.W <= 1 || w.Rect.H <= 1 {
		return Window{}, false
	}
	framed := s&wsCaption == wsCaption || s&wsThick != 0
	w.Popup = class == menuClass || (!framed && (owner != 0 || ex&(exTool|exNoAct|exTopmost) != 0) && (s&wsPopup != 0 || ex&exTool != 0))
	w.Dialog = class == "#32770" || (owner != 0 && !w.Popup && !yes(pIsWindowEnabled.Call(owner)))
	if s&wsCaption != wsCaption && !w.Popup && !w.Minimized {
		i, ok := screenOf(h)
		w.FullScreen = ok && w.Rect.Covers(i.monitor.rect())
	}
	w.PID = appIn(h)
	a, _ := d.AppOf(w.PID)
	w.Exe, w.App = a.Exe, a.Name
	// A sleeping or plain Store app says nothing of itself but its window's title.
	if a.Exe == frameHost {
		w.App = w.Title
	}
	return w, true
}

func screenOf(h uintptr) (monitorInfo, bool) {
	const nearest = 2
	m, _, _ := pMonitorFromWindow.Call(h, nearest)
	i := monitorInfo{size: uint32(unsafe.Sizeof(monitorInfo{}))}
	ok := yes(pGetMonitorInfo.Call(m, uintptr(unsafe.Pointer(&i))))
	return i, ok
}

func (d *desktop) Foreground() Handle {
	h, _, _ := pGetForegroundWindow.Call()
	return Handle(h)
}

func (d *desktop) ProcessOf(h Handle) int {
	if h == 0 {
		return 0
	}
	return appIn(uintptr(h))
}

func openProcess(pid int) (h uintptr, err error) {
	const limited = 0x1000
	h, _, err = pOpenProcess.Call(limited, 0, uintptr(uint32(pid)))
	return h, err
}

func pathOf(pid int) string {
	h, _ := openProcess(pid)
	if h == 0 {
		return ""
	}
	defer syscall.CloseHandle(syscall.Handle(h))
	var b [1024]uint16
	n := uint32(len(b))
	if !yes(pQueryImageName.Call(h, 0, uintptr(unsafe.Pointer(&b[0])), uintptr(unsafe.Pointer(&n)))) {
		return ""
	}
	return syscall.UTF16ToString(b[:n])
}

func (d *desktop) AppOf(pid int) (App, bool) {
	if pid == 0 {
		return App{}, false
	}
	path := pathOf(pid)
	if path == "" {
		return App{PID: pid}, false
	}
	return App{PID: pid, Exe: exeName(path), Name: d.nameFor(path)}, true
}

// nameFor is what a program calls itself, kept once it is known.
func (d *desktop) nameFor(path string) string {
	d.names.Lock()
	defer d.names.Unlock()
	if n, ok := d.names.of[path]; ok {
		return n
	}
	n := firstOf(described(path), strings.TrimSuffix(filepath.Base(path), filepath.Ext(path)))
	d.names.of[path] = n
	return n
}

func described(path string) string {
	size, _, _ := pFileVersionSize.Call(uintptr(unsafe.Pointer(wide(path))), 0)
	if size == 0 || size > 1<<20 {
		return ""
	}
	b := make([]byte, size)
	if !yes(pFileVersionInfo.Call(uintptr(unsafe.Pointer(wide(path))), 0, size, uintptr(unsafe.Pointer(&b[0])))) {
		return ""
	}
	ask := func(what string) (uintptr, uint32) {
		var p uintptr
		var n uint32
		pVerQueryValue.Call(uintptr(unsafe.Pointer(&b[0])), uintptr(unsafe.Pointer(wide(what))), uintptr(unsafe.Pointer(&p)), uintptr(unsafe.Pointer(&n)))
		return p, n
	}
	languages := []string{"040904b0", "040904e4", "000004b0"}
	if p, n := ask(`\VarFileInfo\Translation`); p != 0 && n >= 4 {
		t := at[[2]uint16](p)
		languages = append([]string{hex4(t[0]) + hex4(t[1])}, languages...)
	}
	for _, l := range languages {
		if p, n := ask(`\StringFileInfo\` + l + `\FileDescription`); p != 0 && n > 1 {
			if s := strings.TrimSpace(syscall.UTF16ToString(unsafe.Slice(at[uint16](p), n))); s != "" {
				return s
			}
		}
	}
	runtime.KeepAlive(b)
	return ""
}

func hex4(n uint16) string {
	const digits = "0123456789abcdef"
	return string([]byte{digits[n>>12&15], digits[n>>8&15], digits[n>>4&15], digits[n&15]})
}

func (d *desktop) OwnerAt(p Pt) (int, bool) {
	h, _, _ := pWindowFromPoint.Call(wPoint{int32(p.X), int32(p.Y)}.packed())
	if h == 0 {
		return 0, false
	}
	const root = 2
	if top, _, _ := pGetAncestor.Call(h, root); top != 0 {
		h = top
	}
	pid := appIn(h)
	return pid, pid != 0
}

func (d *desktop) Elevated(pid int) bool { return !d.admin && elevated(pid) }

// elevated is also true when Windows does not let Bungee ask: that is the answer for a program that
// stands above it.
func elevated(pid int) bool {
	const denied = syscall.Errno(5)
	h, err := openProcess(pid)
	if h == 0 {
		return err == denied
	}
	defer syscall.CloseHandle(syscall.Handle(h))
	const query, elevation = 0x0008, 20
	var token syscall.Handle
	r, _, err := pOpenProcessToken.Call(h, query, uintptr(unsafe.Pointer(&token)))
	if r == 0 {
		return err == denied
	}
	defer syscall.CloseHandle(token)
	var on, n uint32
	return yes(pGetTokenInformation.Call(uintptr(token), elevation, uintptr(unsafe.Pointer(&on)), 4, uintptr(unsafe.Pointer(&n)))) && on != 0
}

func (d *desktop) Root(h Handle) Node {
	// A hung app would only make Bungee wait as well.
	if yes(pIsHungAppWindow.Call(uintptr(h))) {
		return nil
	}
	return d.uia.root(h)
}
func (d *desktop) Focused() Node    { return d.uia.focused() }
func (d *desktop) NodeAt(p Pt) Node { return d.uia.nodeAt(p) }

// Activate asks for a window to come to the front. Windows allows it only to a program that has had
// input lately, and an empty pointer move counts as that.
func (d *desktop) Activate(h Handle) bool {
	w := uintptr(h)
	if yes(pIsIconic.Call(w)) {
		const restore = 9
		pShowWindowAsync.Call(w, restore)
	}
	if p, _, _ := pGetLastActivePopup.Call(w); p != 0 && yes(pIsWindowVisible.Call(p)) {
		w = p
	}
	for range 3 {
		none := mouseInput{kind: kindMouse, extra: bungeeTag}
		pSendInput.Call(1, uintptr(unsafe.Pointer(&none)), inputSize)
		pSetForegroundWindow.Call(w)
		sleepMs(20)
		if f, _, _ := pGetForegroundWindow.Call(); f == w {
			return true
		}
	}
	// The app may still be on its way. Whoever asked looks for itself.
	return yes(pIsWindow.Call(w))
}

func (d *desktop) Close(h Handle) bool {
	const pleaseClose = 0x0010
	return yes(pPostMessage.Call(uintptr(h), pleaseClose, 0, 0))
}

func (d *desktop) Move(h Handle, to Rect) bool {
	w := uintptr(h)
	if yes(pIsHungAppWindow.Call(w)) {
		return false
	}
	// A window in the taskbar or over the whole screen has no place of its own to change.
	if yes(pIsZoomed.Call(w)) || yes(pIsIconic.Call(w)) {
		const showNormal = 4
		pShowWindowAsync.Call(w, showNormal)
		sleepMs(250)
	}
	if !place(w, to) {
		return false
	}
	// An app that comes to a screen with another scale may change its own size on the way. Once more, then.
	sleepMs(120)
	if now, ok := frameOf(w); ok && (math.Abs(now.X-to.X) > 2 || math.Abs(now.Y-to.Y) > 2 || math.Abs(now.W-to.W) > 2 || math.Abs(now.H-to.H) > 2) {
		place(w, to)
	}
	return true
}

func place(w uintptr, to Rect) bool {
	seen, ok := frameOf(w)
	outer, ok2 := outerOf(w)
	if !ok || !ok2 {
		return false
	}
	// Windows counts an invisible border as part of the window.
	x, y := to.X-(seen.X-outer.X), to.Y-(seen.Y-outer.Y)
	wide, high := to.W+(outer.W-seen.W), to.H+(outer.H-seen.H)
	// Keep its place in the pile, do not bring it to the front, and do not wait for the app: one that hangs
	// would hold up everything else.
	const quietly = 0x4 | 0x10 | 0x4000
	i := func(v float64) uintptr { return uintptr(uint32(int32(v))) }
	return yes(pSetWindowPos.Call(w, 0, i(x), i(y), i(wide), i(high), quietly))
}

func (d *desktop) Minimize(h Handle, on bool) bool {
	how := uintptr(4)
	if on {
		how = 7
	}
	pShowWindowAsync.Call(uintptr(h), how)
	return yes(pIsWindow.Call(uintptr(h)))
}

var errNoPicture = errors.New("no picture")

// Picture has the window draw itself into memory. Nothing that lies over it can come along.
func (d *desktop) Picture(h Handle) (*image.RGBA, Rect, error) {
	w := uintptr(h)
	if yes(pIsHungAppWindow.Call(w)) || yes(pIsIconic.Call(w)) {
		return nil, Rect{}, errNoPicture
	}
	outer, ok := outerOf(w)
	seen, ok2 := frameOf(w)
	width, height := int(outer.W), int(outer.H)
	if !ok || !ok2 || width <= 0 || height <= 0 || width*height > 100_000_000 {
		return nil, Rect{}, errNoPicture
	}
	cw, ch := canvasOf(w)
	dw, dh, ok := drawnSize(width, height, cw, ch, sameScale(w))
	if !ok || dw*dh > 100_000_000 {
		return nil, Rect{}, errNoPicture
	}
	screen, _, _ := pGetDC.Call(0)
	defer pReleaseDC.Call(0, screen)
	dc, _, _ := pCreateCompatibleDC.Call(screen)
	if dc == 0 {
		return nil, Rect{}, errNoPicture
	}
	defer pDeleteDC.Call(dc)
	info := bitmapInfo{size: 40, width: int32(dw), height: -int32(dh), planes: 1, bits: 32}
	var bits uintptr
	bmp, _, _ := pCreateDIBSection.Call(dc, uintptr(unsafe.Pointer(&info)), 0, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if bmp == 0 || bits == 0 {
		return nil, Rect{}, errNoPicture
	}
	defer pDeleteObject.Call(bmp)
	old, _, _ := pSelectObject.Call(dc, bmp)
	defer pSelectObject.Call(dc, old)
	const wholeContent = 2
	if !yes(pPrintWindow.Call(w, dc, wholeContent)) {
		return nil, Rect{}, errNoPicture
	}
	pGdiFlush.Call()
	drawn := image.NewRGBA(image.Rect(0, 0, dw, dh))
	any := false
	for i, px := 0, unsafe.Slice(at[byte](bits), dw*dh*4); i < len(px); i += 4 {
		b, g, r := px[i], px[i+1], px[i+2]
		any = any || b|g|r != 0
		drawn.Pix[i], drawn.Pix[i+1], drawn.Pix[i+2], drawn.Pix[i+3] = r, g, b, 255
	}
	// All black is what a window gives that does not let itself be pictured.
	if !any {
		return nil, Rect{}, errNoPicture
	}
	whole := stretch(drawn, width, height)
	in := seen.Cut(outer)
	out := image.NewRGBA(image.Rect(0, 0, int(in.W), int(in.H)))
	draw.Draw(out, out.Rect, whole, image.Pt(int(in.X-outer.X), int(in.Y-outer.Y)), draw.Src)
	return out, in, nil
}

type bitmap struct {
	kind, width, height, stride int32
	planes, bits                uint16
	data                        uintptr
}

// canvasOf is the size of what a window's app draws on. For an app that Windows scales it is not the size
// of the window. WebRTC finds it out in the same way (window_capturer_win_gdi.cc).
func canvasOf(h uintptr) (w, height int) {
	const ofBitmap = 7
	dc, _, _ := pGetWindowDC.Call(h)
	if dc == 0 {
		return 0, 0
	}
	defer pReleaseDC.Call(h, dc)
	o, _, _ := pGetCurrentObject.Call(dc, ofBitmap)
	if o == 0 {
		return 0, 0
	}
	var b bitmap
	if n, _, _ := pGetObject.Call(o, unsafe.Sizeof(b), uintptr(unsafe.Pointer(&b))); n == 0 {
		return 0, 0
	}
	return int(b.width), int(b.height)
}

// sameScale is whether an app draws for the scale of the screen it is on.
func sameScale(h uintptr) bool {
	mine, _, _ := pGetDpiForWindow.Call(h)
	const nearest = 2
	m, _, _ := pMonitorFromWindow.Call(h, nearest)
	x, y := uint32(0), uint32(0)
	pGetDpiForMonitor.Call(m, 0, uintptr(unsafe.Pointer(&x)), uintptr(unsafe.Pointer(&y)))
	return mine != 0 && uint32(mine) == x
}

// ---------------------------------------------------------------------------
// The clipboard

const (
	formatText    = 13
	concealedName = "ExcludeClipboardContentFromMonitorProcessing"
)

func (d *desktop) withClipboard(do func() error) error {
	err := errors.New("busy")
	d.pump.do(func() {
		// The app that copied may hand its text over only now. One that hangs never would.
		if o, _, _ := pGetClipboardOwner.Call(); o != 0 && yes(pIsHungAppWindow.Call(o)) {
			return
		}
		for range 20 {
			if yes(pOpenClipboard.Call(d.pump.window)) {
				defer pCloseClipboard.Call()
				err = do()
				return
			}
			sleepMs(10)
		}
	})
	return err
}

func (d *desktop) Clipboard() (Clipboard, error) {
	c := Clipboard{Other: []string{}}
	err := d.withClipboard(func() error {
		concealed := false
		// Forms of the same text that Windows makes by itself.
		texts := []uintptr{1, 7, formatText, 16}
		known := map[uintptr]string{2: "bitmap", 3: "picture", 8: "bitmap", 14: "picture", 15: "files", 17: "bitmap"}
		for f, _, _ := pEnumClipboardFormats.Call(0); f != 0; f, _, _ = pEnumClipboardFormats.Call(f) {
			if slices.Contains(texts, f) {
				continue
			}
			name := known[f]
			if name == "" {
				var b [128]uint16
				n, _, _ := pGetClipboardName.Call(f, uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)))
				name = firstOf(syscall.UTF16ToString(b[:n]), "format "+itoa(int(f)))
			}
			concealed = concealed || strings.EqualFold(name, concealedName)
			if !slices.Contains(c.Other, name) {
				c.Other = append(c.Other, name)
			}
		}
		// A password manager marks what it copies. That is left unread.
		if h, _, _ := pGetClipboardData.Call(formatText); h != 0 && !concealed {
			size, _, _ := pGlobalSize.Call(h)
			if p, _, _ := pGlobalLock.Call(h); p != 0 {
				s := syscall.UTF16ToString(unsafe.Slice(at[uint16](p), int(size/2)))
				pGlobalUnlock.Call(h)
				c.Text = &s
			}
		}
		return nil
	})
	n, _, _ := pGetClipboardSequence.Call()
	c.Stamp = itoa(int(uint32(n)))
	return c, err
}

func (d *desktop) SetClipboard(s string) error {
	return d.withClipboard(func() error {
		u := append(units(strings.ReplaceAll(breaks(s), "\n", "\r\n")), 0)
		const moveable = 0x0002
		h, _, _ := pGlobalAlloc.Call(moveable, uintptr(len(u)*2))
		if h == 0 {
			return errNo
		}
		p, _, _ := pGlobalLock.Call(h)
		if p == 0 {
			pGlobalFree.Call(h)
			return errNo
		}
		copy(unsafe.Slice(at[uint16](p), len(u)), u)
		pGlobalUnlock.Call(h)
		pEmptyClipboard.Call()
		if r, _, _ := pSetClipboardData.Call(formatText, h); r == 0 {
			pGlobalFree.Call(h)
			return errNo
		}
		return nil
	})
}

// ---------------------------------------------------------------------------
// Apps, folders and addresses

// Installed is the system's own list: what the Start menu shows, desktop and Store apps alike.
func (d *desktop) Installed() []App {
	d.started.Lock()
	defer d.started.Unlock()
	if time.Since(d.started.at) < time.Minute {
		return d.started.apps
	}
	var out []App
	d.shell.do(func() { out = appsFolder() })
	d.started.at, d.started.apps = time.Now(), out
	return out
}

type propertyKey struct {
	set guid
	id  uint32
}

// targetPath is where the shortcut of a desktop app leads.
var targetPath = propertyKey{guid{0xb9b4b3fc, 0x2b51, 0x4a42, [8]byte{0xb5, 0xd8, 0x32, 0x41, 0x46, 0xaf, 0xcf, 0x25}}, 2}

const (
	nameToShow  = 0
	nameToParse = 0x80018001
)

func appsFolder() []App {
	var folder, list object
	pItemFromParsing.Call(uintptr(unsafe.Pointer(wide("shell:AppsFolder"))), 0, uintptr(unsafe.Pointer(&iidShellItem)), uintptr(unsafe.Pointer(&folder)))
	if folder == nil {
		return nil
	}
	defer release(folder)
	if failed(call(folder, vtShellItem_BindToHandler, 0, uintptr(unsafe.Pointer(&bhidEnumItems)), uintptr(unsafe.Pointer(&iidEnumItems)), uintptr(unsafe.Pointer(&list)))) || list == nil {
		return nil
	}
	defer release(list)
	text := func(o object, method int, arg uintptr) string {
		var p uintptr
		if failed(call(o, method, arg, uintptr(unsafe.Pointer(&p)))) || p == 0 {
			return ""
		}
		defer pCoTaskMemFree.Call(p)
		return zeroEnded(p)
	}
	var out []App
	for range 5000 {
		var item object
		var n uint32
		if hr := call(list, vtEnumShellItems_Next, 1, uintptr(unsafe.Pointer(&item)), uintptr(unsafe.Pointer(&n))); hr != 0 || item == nil {
			break
		}
		a := App{Name: strings.TrimSpace(text(item, vtShellItem_GetDisplayName, nameToShow)), Launch: text(item, vtShellItem_GetDisplayName, nameToParse)}
		if two := query(item, &iidShellItem2); two != nil {
			if p := text(two, vtShellItem2_GetString, uintptr(unsafe.Pointer(&targetPath))); strings.EqualFold(filepath.Ext(p), ".exe") {
				a.Exe = exeName(p)
			}
			release(two)
		}
		release(item)
		if a.Name != "" && a.Launch != "" {
			out = append(out, a)
		}
	}
	return out
}

func zeroEnded(p uintptr) string {
	n := 0
	for ; n < 32768; n++ {
		if *at[uint16](p + uintptr(n*2)) == 0 {
			break
		}
	}
	return syscall.UTF16ToString(unsafe.Slice(at[uint16](p), n))
}

// start opens something the way the Start menu or a folder window would, with no message of its own when it can't.
func (d *desktop) start(verb, file string) error {
	const noUI, waitForIt, showNormal = 0x400, 0x100, 1
	x := shellExecute{size: uint32(unsafe.Sizeof(shellExecute{})), mask: noUI | waitForIt, file: wide(file), show: showNormal}
	if verb != "" {
		x.verb = wide(verb)
	}
	ok := false
	// What is started may come to the front, although Bungee itself is not there.
	const anyone = ^uintptr(0)
	d.shell.do(func() {
		pAllowFront.Call(anyone)
		ok = yes(pShellExecute.Call(uintptr(unsafe.Pointer(&x))))
	})
	if !ok {
		return errSlow
	}
	return nil
}

func (d *desktop) Open(a App) error { return d.start("", `shell:AppsFolder\`+a.Launch) }

func (d *desktop) OpenSettings(pane string) bool {
	return pane == "microphone" && d.start("", "ms-settings:privacy-microphone") == nil
}

// OpenFolder judges a link by where it leads, and opens that place, so it can't be swapped in between.
func (d *desktop) OpenFolder(path string) error {
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return errGone
	}
	const network = 4
	if kind, _, _ := pGetDriveType.Call(uintptr(unsafe.Pointer(wide(filepath.VolumeName(real) + `\`)))); !windowsFolder(real) || kind == network {
		return errNo
	}
	i, err := os.Stat(real)
	if err != nil {
		return errGone
	}
	if !i.IsDir() {
		return errNo
	}
	return d.start("explore", real)
}

func registryText(root syscall.Handle, path, name string) string {
	var k syscall.Handle
	if syscall.RegOpenKeyEx(root, wide(path), 0, syscall.KEY_READ, &k) != nil {
		return ""
	}
	defer syscall.RegCloseKey(k)
	var kind uint32
	var b [2048]uint16
	n := uint32(len(b)*2 - 2)
	if syscall.RegQueryValueEx(k, wide(name), nil, &kind, (*byte)(unsafe.Pointer(&b[0])), &n) != nil || (kind != syscall.REG_SZ && kind != syscall.REG_EXPAND_SZ) {
		return ""
	}
	s := syscall.UTF16ToString(b[:])
	if kind == syscall.REG_EXPAND_SZ {
		for _, v := range []string{"ProgramFiles", "ProgramFiles(x86)", "LocalAppData", "SystemRoot"} {
			s = strings.ReplaceAll(s, "%"+v+"%", os.Getenv(v))
		}
	}
	return s
}

func registryKeys(root syscall.Handle, path string) []string {
	var k syscall.Handle
	if syscall.RegOpenKeyEx(root, wide(path), 0, syscall.KEY_READ, &k) != nil {
		return nil
	}
	defer syscall.RegCloseKey(k)
	var out []string
	for i := range uint32(200) {
		var b [256]uint16
		n := uint32(len(b))
		if syscall.RegEnumKeyEx(k, i, &b[0], &n, nil, nil, nil, nil) != nil {
			break
		}
		out = append(out, syscall.UTF16ToString(b[:n]))
	}
	return out
}

const browserList = `SOFTWARE\Clients\StartMenuInternet`

// browserPaths are the programs registered as browsers, by file name.
func browserPaths() (paths map[string]string, order []string) {
	paths = map[string]string{}
	for _, root := range []syscall.Handle{syscall.HKEY_CURRENT_USER, syscall.HKEY_LOCAL_MACHINE} {
		for _, k := range registryKeys(root, browserList) {
			path := commandPath(registryText(root, browserList+`\`+k+`\shell\open\command`, ""))
			exe := exeName(path)
			if paths[exe] != "" || !filepath.IsAbs(path) || !strings.HasSuffix(exe, ".exe") {
				continue
			}
			if i, err := os.Stat(path); err != nil || i.IsDir() {
				continue
			}
			paths[exe] = path
			order = append(order, exe)
		}
	}
	return paths, order
}

func (d *desktop) Browsers() []Browser {
	paths, order := browserPaths()
	id := registryText(syscall.HKEY_CURRENT_USER, `Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice`, "ProgId")
	first := ""
	if id != "" && !strings.ContainsAny(id, `\/`) {
		first = exeName(commandPath(registryText(syscall.HKEY_CLASSES_ROOT, id+`\shell\open\command`, "")))
	}
	var out []Browser
	for _, exe := range order {
		out = append(out, Browser{Exe: exe, Name: d.nameFor(paths[exe]), Default: exe == first})
	}
	return out
}

// OpenURL starts the browser with the address as its one argument, as a link in another app does. No
// shell reads it, and webAddress has made sure that it is an address and nothing else.
func (d *desktop) OpenURL(exe, url string) error {
	paths, _ := browserPaths()
	path := paths[exe]
	if path == "" {
		return errGone
	}
	const detached, ownGroup = 0x8, 0x200
	pAllowFront.Call(^uintptr(0))
	c := exec.Command(path, url)
	c.SysProcAttr = &syscall.SysProcAttr{CreationFlags: detached | ownGroup}
	if err := c.Start(); err != nil {
		return err
	}
	return c.Process.Release()
}
