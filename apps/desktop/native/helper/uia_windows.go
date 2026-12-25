// Reading and using controls through Windows UI Automation.

package main

import (
	"errors"
	"math"
	"runtime"
	"strings"
	"unsafe"
)

const (
	scopeElement  = 1
	scopeChildren = 2
	modeFull      = 1

	stateDefault   = 0x100
	stateProtected = 0x20000000
)

// cached is what is asked of every control, all in one go. The value is not among it: for a password
// field that would be asking for the password.
var cached = []uintptr{
	propProcessId, propControlType, propName, propHasKeyboardFocus, propIsEnabled, propAutomationId, propClassName, propHelpText, propIsPassword,
	propNativeWindowHandle, propIsOffscreen, propFrameworkId, propBoundingRectangle, propAriaRole, propIsDialog,
	propIsInvokePatternAvailable, propIsTogglePatternAvailable, propIsValuePatternAvailable, propIsRangeValuePatternAvailable, propIsExpandCollapsePatternAvailable,
	propIsSelectionItemPatternAvailable, propIsScrollPatternAvailable, propIsTextPatternAvailable,
	propValueIsReadOnly, propToggleToggleState, propExpandCollapseExpandCollapseState, propSelectionItemIsSelected, propScrollHorizontallyScrollable, propScrollVerticallyScrollable,
	propLegacyIAccessibleState,
}

type automation struct {
	o       object
	request object
	filter  object
	walker  object
}

func newAutomation() (*automation, error) {
	a := &automation{}
	hr, _, _ := pCoCreateInstance.Call(uintptr(unsafe.Pointer(&clsidAutomation8)), 0, 1, uintptr(unsafe.Pointer(&iidAutomation)), uintptr(unsafe.Pointer(&a.o)))
	if failed(uint32(hr)) || a.o == nil {
		return nil, errors.New("Windows UI Automation did not start")
	}
	two := query(a.o, &iidAutomation2)
	if two == nil {
		return nil, errors.New("this version of Windows is too old")
	}
	// Left on, every press would first give the control the focus, and with it bring its app to the front.
	call(two, vtAutomation2_SetAutoSetFocus, 0)
	// One hung app cannot stall a look at the screen for longer than this.
	call(two, vtAutomation2_SetConnectionTimeout, 2000)
	call(two, vtAutomation2_SetTransactionTimeout, 2000)
	release(two)
	call(a.o, vtAutomation_ControlViewCondition, uintptr(unsafe.Pointer(&a.filter)))
	call(a.o, vtAutomation_ControlViewWalker, uintptr(unsafe.Pointer(&a.walker)))
	call(a.o, vtAutomation_CreateCacheRequest, uintptr(unsafe.Pointer(&a.request)))
	if a.filter == nil || a.walker == nil || a.request == nil {
		return nil, errors.New("Windows UI Automation did not start")
	}
	for _, p := range cached {
		call(a.request, vtCacheRequest_AddProperty, p)
	}
	call(a.request, vtCacheRequest_SetTreeScope, scopeElement)
	call(a.request, vtCacheRequest_SetTreeFilter, uintptr(a.filter))
	call(a.request, vtCacheRequest_SetAutomationElementMode, modeFull)
	return a, nil
}

type element struct {
	a    *automation
	o    object
	info Info
}

// fetch asks for one control and reads it. Nil when there is none.
func (a *automation) fetch(ask func(out *object) uint32) Node {
	var o object
	if failed(ask(&o)) || o == nil {
		return nil
	}
	return &element{a, o, read(o)}
}

func (a *automation) root(h Handle) Node {
	return a.fetch(func(out *object) uint32 {
		return call(a.o, vtAutomation_ElementFromHandleBuildCache, uintptr(h), uintptr(a.request), uintptr(unsafe.Pointer(out)))
	})
}

func (a *automation) focused() Node {
	return a.fetch(func(out *object) uint32 {
		return call(a.o, vtAutomation_GetFocusedElementBuildCache, uintptr(a.request), uintptr(unsafe.Pointer(out)))
	})
}

func (a *automation) nodeAt(p Pt) Node {
	return a.fetch(func(out *object) uint32 {
		return call(a.o, vtAutomation_ElementFromPointBuildCache, wPoint{int32(p.X), int32(p.Y)}.packed(), uintptr(a.request), uintptr(unsafe.Pointer(out)))
	})
}

func cachedText(o object, method int) string {
	var b uintptr
	if failed(call(o, method, uintptr(unsafe.Pointer(&b)))) {
		return ""
	}
	return taken(b)
}

func cachedInt(o object, method int) int {
	var n int32
	if failed(call(o, method, uintptr(unsafe.Pointer(&n)))) {
		return 0
	}
	return int(n)
}

// property is a number or a yes or no that has no method of its own. ok is false when the control does not say.
func property(o object, id uintptr) (n int, ok bool) {
	var v variant
	if failed(call(o, vtElement_GetCachedPropertyValue, id, uintptr(unsafe.Pointer(&v)))) {
		return 0, false
	}
	defer v.clear()
	switch v.kind {
	case vtI4:
		return int(int32(v.val)), true
	case vtBool:
		if uint16(v.val) != 0 {
			return 1, true
		}
		return 0, true
	}
	return 0, false
}

// read takes apart what was cached. It asks the app nothing more.
func read(o object) Info {
	yes := func(id uintptr) bool { n, ok := property(o, id); return ok && n != 0 }
	i := Info{
		Type: cachedInt(o, vtElement_CachedControlType), Name: cachedText(o, vtElement_CachedName), Help: cachedText(o, vtElement_CachedHelpText),
		Class: cachedText(o, vtElement_CachedClassName), Framework: cachedText(o, vtElement_CachedFrameworkId), ID: cachedText(o, vtElement_CachedAutomationId),
		Aria: cachedText(o, vtElement_CachedAriaRole), Enabled: cachedInt(o, vtElement_CachedIsEnabled) != 0, Focused: cachedInt(o, vtElement_CachedHasKeyboardFocus) != 0,
		Offscreen: cachedInt(o, vtElement_CachedIsOffscreen) != 0, PID: cachedInt(o, vtElement_CachedProcessId), Toggle: Unknown, Expand: Unknown, Selected: Unknown,
	}
	var h uintptr
	if !failed(call(o, vtElement_CachedNativeWindowHandle, uintptr(unsafe.Pointer(&h)))) {
		i.Window = Handle(h)
	}
	var r wRect
	if !failed(call(o, vtElement_CachedBoundingRectangle, uintptr(unsafe.Pointer(&r)))) {
		i.Rect = r.rect()
	}
	state, _ := property(o, propLegacyIAccessibleState)
	i.Return = state&stateDefault != 0
	// Three ways to say it. Any one of them is enough, and a control that can't be asked counts as one.
	var secret int32
	i.Password = failed(call(o, vtElement_CachedIsPassword, uintptr(unsafe.Pointer(&secret)))) || secret != 0 || state&stateProtected != 0 || hidesText(h)
	i.Dialog = yes(propIsDialog) || i.Class == "#32770"
	for p, c := range map[uintptr]Can{
		propIsInvokePatternAvailable: CanInvoke, propIsTogglePatternAvailable: CanToggle, propIsValuePatternAvailable: CanValue, propIsRangeValuePatternAvailable: CanRange,
		propIsExpandCollapsePatternAvailable: CanExpand, propIsSelectionItemPatternAvailable: CanSelect, propIsScrollPatternAvailable: CanScroll,
		propIsTextPatternAvailable: CanText,
	} {
		if yes(p) {
			i.Can |= c
		}
	}
	state3 := func(c Can, id uintptr) int {
		if n, ok := property(o, id); ok && i.Can.Has(c) {
			return n
		}
		return Unknown
	}
	i.Toggle = state3(CanToggle, propToggleToggleState)
	i.Expand = state3(CanExpand, propExpandCollapseExpandCollapseState)
	i.Selected = state3(CanSelect, propSelectionItemIsSelected)
	i.ReadOnly = i.Can.Has(CanValue) && yes(propValueIsReadOnly)
	i.ScrollsV = i.Can.Has(CanScroll) && yes(propScrollVerticallyScrollable)
	i.ScrollsH = i.Can.Has(CanScroll) && yes(propScrollHorizontallyScrollable)
	return i
}

const (
	esMultiline = 0x4
	esPassword  = 0x20
	esReadOnly  = 0x800
)

func isEditBox(h uintptr) bool {
	c := strings.ToLower(className(h))
	return c == "edit" || strings.HasPrefix(c, "richedit")
}

// hidesText is whether a native edit box shows dots for what is typed.
func hidesText(h uintptr) bool { return h != 0 && isEditBox(h) && style(h, gwlStyle)&esPassword != 0 }

func (e *element) Info() Info { return e.info }

func (e *element) Fresh() (Info, bool) {
	var o object
	if failed(call(e.o, vtElement_BuildUpdatedCache, uintptr(e.a.request), uintptr(unsafe.Pointer(&o)))) || o == nil {
		return e.info, false
	}
	defer release(o)
	e.info = read(o)
	return e.info, true
}

func (e *element) Children() []Node {
	var list object
	if failed(call(e.o, vtElement_FindAllBuildCache, scopeChildren, uintptr(e.a.filter), uintptr(e.a.request), uintptr(unsafe.Pointer(&list)))) || list == nil {
		return nil
	}
	defer release(list)
	n := cachedInt(list, vtElementArray_Length)
	var out []Node
	for i := range min(n, maxVisits) {
		var o object
		if !failed(call(list, vtElementArray_GetElement, uintptr(i), uintptr(unsafe.Pointer(&o)))) && o != nil {
			out = append(out, &element{e.a, o, read(o)})
		}
	}
	return out
}

func (e *element) Parent() Node {
	return e.a.fetch(func(out *object) uint32 {
		return call(e.a.walker, vtTreeWalker_GetParentElementBuildCache, uintptr(e.o), uintptr(e.a.request), uintptr(unsafe.Pointer(out)))
	})
}

func (e *element) Release() {
	release(e.o)
	e.o = nil
}

// pattern hands one way of using the control to do, and gives it back.
func (e *element) pattern(id uintptr, do func(object) uint32) error {
	var p object
	kind := patternIDs[id]
	if hr := call(e.o, vtElement_GetCurrentPatternAs, id, uintptr(unsafe.Pointer(&kind)), uintptr(unsafe.Pointer(&p))); failed(hr) {
		return answer(hr)
	}
	if p == nil {
		return errNo
	}
	defer release(p)
	return answer(do(p))
}

func (e *element) plain(id uintptr, method int) error {
	return e.pattern(id, func(p object) uint32 { return call(p, method) })
}

func (e *element) Invoke() error { return e.plain(patInvoke, vtInvokePattern_Invoke) }
func (e *element) Toggle() error { return e.plain(patToggle, vtTogglePattern_Toggle) }
func (e *element) Select() error { return e.plain(patSelectionItem, vtSelectionItemPattern_Select) }
func (e *element) Expand() error { return e.plain(patExpandCollapse, vtExpandCollapsePattern_Expand) }
func (e *element) Collapse() error {
	return e.plain(patExpandCollapse, vtExpandCollapsePattern_Collapse)
}
func (e *element) Focus() error { return answer(call(e.o, vtElement_SetFocus)) }

// secretNow asks once more, straight before a value is read or set.
func (e *element) secretNow() bool {
	var n int32
	return e.info.Password || failed(call(e.o, vtElement_CurrentIsPassword, uintptr(unsafe.Pointer(&n)))) || n != 0
}

const textMax = 200_000

func (e *element) Value() (string, bool) {
	if e.secretNow() {
		return "", false
	}
	if e.info.Can.Has(CanValue) {
		var b uintptr
		if e.pattern(patValue, func(p object) uint32 { return call(p, vtValuePattern_CurrentValue, uintptr(unsafe.Pointer(&b))) }) == nil {
			return taken(b), true
		}
	}
	if !e.info.Can.Has(CanText) {
		return "", false
	}
	s, ok := "", false
	_ = e.pattern(patText, func(p object) uint32 {
		var r object
		hr := call(p, vtTextPattern_DocumentRange, uintptr(unsafe.Pointer(&r)))
		if !failed(hr) && r != nil {
			s, ok = rangeText(r, textMax)
			release(r)
		}
		return hr
	})
	return s, ok
}

func rangeText(r object, most int32) (string, bool) {
	var b uintptr
	if failed(call(r, vtTextRange_GetText, uintptr(uint32(most)), uintptr(unsafe.Pointer(&b)))) {
		return "", false
	}
	return taken(b), true
}

// Caret counts what lies before the selection by asking for it as text, which works in any app that
// has a selection to tell.
func (e *element) Caret() (start, end int, ok bool) {
	if !e.info.Can.Has(CanText) || e.secretNow() {
		return 0, 0, false
	}
	_ = e.pattern(patText, func(p object) uint32 {
		var all, one, doc, before object
		hr := call(p, vtTextPattern_GetSelection, uintptr(unsafe.Pointer(&all)))
		if failed(hr) || all == nil {
			return hr
		}
		defer release(all)
		if cachedInt(all, vtTextRangeArray_Length) != 1 || failed(call(all, vtTextRangeArray_GetElement, 0, uintptr(unsafe.Pointer(&one)))) || one == nil {
			return hr
		}
		defer release(one)
		if failed(call(p, vtTextPattern_DocumentRange, uintptr(unsafe.Pointer(&doc)))) || doc == nil {
			return hr
		}
		defer release(doc)
		if failed(call(doc, vtTextRange_Clone, uintptr(unsafe.Pointer(&before)))) || before == nil {
			return hr
		}
		defer release(before)
		const from, to = 0, 1
		if failed(call(before, vtTextRange_MoveEndpointByRange, to, uintptr(one), from)) {
			return hr
		}
		a, okA := rangeText(before, textMax)
		b, okB := rangeText(one, textMax)
		if okA && okB {
			start, ok = unitLen(breaks(a)), true
			end = start + unitLen(breaks(b))
		}
		return hr
	})
	return start, end, ok
}

func (e *element) SetValue(s string) error {
	if e.secretNow() {
		return errNo
	}
	// The older kinds of edit box show a line break only when it is written their way.
	if f := strings.ToLower(e.info.Framework); f == "win32" || f == "winform" {
		s = strings.ReplaceAll(s, "\n", "\r\n")
	}
	b, free := lent(s)
	defer free()
	return e.pattern(patValue, func(p object) uint32 { return call(p, vtValuePattern_SetValue, b) })
}

func (e *element) ReplaceSelection(s string) error {
	h := uintptr(e.info.Window)
	if h == 0 || !isEditBox(h) || e.secretNow() || hidesText(h) {
		return errNo
	}
	kind := style(h, gwlStyle)
	if kind&esReadOnly != 0 || (kind&esMultiline == 0 && strings.ContainsAny(s, "\n\t")) {
		return errNo
	}
	const replaceSelection, abortIfHung = 0x00C2, 0x0002
	var done uintptr
	text := wide(strings.ReplaceAll(s, "\n", "\r\n"))
	if !yes(pSendMessageTimeout.Call(h, replaceSelection, 1, uintptr(unsafe.Pointer(text)), abortIfHung, 1500, uintptr(unsafe.Pointer(&done)))) {
		// It may still take the text once it wakes up. Typing it as well would put it there twice.
		return errSlow
	}
	return nil
}

func number64(o object, method int) (float64, bool) {
	var v float64
	ok := !failed(call(o, method, uintptr(unsafe.Pointer(&v))))
	return v, ok && !math.IsNaN(v)
}

// double hands a number with a fraction to a method. Go puts it where a 64-bit Intel system looks for
// it, and nowhere useful on ARM, so there it is not done at all.
const doubles = runtime.GOARCH == "amd64"

func (e *element) Range() (now, lo, hi float64, ok bool) {
	if !e.info.Can.Has(CanRange) {
		return 0, 0, 0, false
	}
	_ = e.pattern(patRangeValue, func(p object) uint32 {
		var a, b, c bool
		now, a = number64(p, vtRangeValuePattern_CurrentValue)
		lo, b = number64(p, vtRangeValuePattern_CurrentMinimum)
		hi, c = number64(p, vtRangeValuePattern_CurrentMaximum)
		ok = a && b && c
		return 0
	})
	return now, lo, hi, ok
}

func (e *element) SetRange(v float64) error {
	if !doubles {
		return errNo
	}
	return e.pattern(patRangeValue, func(p object) uint32 {
		return call(p, vtRangeValuePattern_SetValue, uintptr(math.Float64bits(v)))
	})
}

func (e *element) Scroll() (s Scroll, ok bool) {
	if !e.info.Can.Has(CanScroll) {
		return s, false
	}
	err := e.pattern(patScroll, func(p object) uint32 {
		s.V, _ = number64(p, vtScrollPattern_CurrentVerticalScrollPercent)
		s.H, _ = number64(p, vtScrollPattern_CurrentHorizontalScrollPercent)
		s.ViewV, _ = number64(p, vtScrollPattern_CurrentVerticalViewSize)
		s.ViewH, _ = number64(p, vtScrollPattern_CurrentHorizontalViewSize)
		s.CanV = cachedInt(p, vtScrollPattern_CurrentVerticallyScrollable) != 0
		s.CanH = cachedInt(p, vtScrollPattern_CurrentHorizontallyScrollable) != 0
		return 0
	})
	return s, err == nil
}

func (e *element) ScrollTo(h, v float64) error {
	if !doubles {
		return errNo
	}
	return e.pattern(patScroll, func(p object) uint32 {
		return call(p, vtScrollPattern_SetScrollPercent, uintptr(math.Float64bits(h)), uintptr(math.Float64bits(v)))
	})
}
