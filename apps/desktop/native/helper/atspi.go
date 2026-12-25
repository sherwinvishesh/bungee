// The accessibility bus, as far as it needs no Linux: what its roles and states mean in the words the rest
// of the helper uses.

package main

import "strings"

// states is what GetState answers: 64 yes-or-no's in two numbers.
type states []uint32

func (s states) has(n int) bool { return n/32 < len(s) && s[n/32]&(1<<(n%32)) != 0 }

// seenOnBus is everything one control said about itself. Its text is not among it: for a password field that
// would be asking for the password.
type seenOnBus struct {
	Role       uint32
	States     states
	Name, Help string
	ID         string
	Attributes map[string]string
	Interfaces []string
	Actions    []string
	Toolkit    string
	Rect       Rect
	Window     Handle
	PID        int
	// Chooses: its parent can select it.
	Chooses bool
	// Hides: what it shows is not what it holds. Empty: it holds nothing yet, so that can't be told.
	Hides, Empty bool
}

// GTK 4 has a field that hides its text and yet calls itself an ordinary one, gives out what is typed in it,
// and always says that it is in the corner of the screen. GTK 3 calls itself "gtk" and has none of this.
const gtk4 = "GTK"

// notSaid is the toolkit of an app that has not answered yet. It is treated as the one that says the least.
const notSaid = "?"

// oneLine is a field of a single line that can be written in.
func (b seenOnBus) oneLine() bool {
	// A row of a GTK 4 form gives out the text of the field in it and does not say that it can be changed.
	editable := b.States.has(stEditable) && !b.States.has(stReadOnly) || b.saysLittle() && b.can("EditableText")
	return b.can("Text") && editable && !b.States.has(stMultiLine)
}

func (b seenOnBus) saysLittle() bool { return b.Toolkit == gtk4 || b.Toolkit == notSaid }

// needsName is a control that a person knows by the label beside it.
func (b seenOnBus) needsName() bool {
	switch busRoles[b.Role].kind {
	case ctEdit, ctComboBox, ctSlider, ctSpinner, ctCheckBox, ctRadioButton, ctList, ctTree, ctTable:
		return true
	}
	return false
}

// hides is whether a field of one line shows something else than it holds: its first character as it is
// drawn, and as it is. Some apps give out the sign that stands for a hidden character for both.
func hides(shown, first string) bool {
	return shown != "" && first != "" && !strings.HasPrefix(first, shown) && !strings.HasPrefix(shown, first) || first != "" && strings.Contains("●•∙⚫", first)
}

type meaning struct {
	kind int
	aria string
}

var busRoles = map[uint32]meaning{
	roleAlert: {ctGroup, "alertdialog"}, roleDialog: {ctGroup, "dialog"}, roleFileChooser: {ctGroup, "dialog"}, roleColorChooser: {ctGroup, "dialog"}, roleFontChooser: {ctGroup, "dialog"},
	roleCalendar: {ctCalendar, ""}, roleCheckBox: {ctCheckBox, ""}, roleSwitch: {ctCheckBox, "switch"}, roleToggleButton: {ctButton, ""}, roleButton: {ctButton, ""}, rolePushButtonMenu: {ctButton, ""},
	roleRadioButton: {ctRadioButton, ""}, roleComboBox: {ctComboBox, ""}, roleEntry: {ctEdit, ""}, rolePasswordText: {ctEdit, ""}, roleAutocomplete: {ctEdit, ""}, roleEditbar: {ctEdit, ""}, roleDateEditor: {ctEdit, ""},
	roleText: {ctEdit, ""}, roleSpinButton: {ctSpinner, ""}, roleSlider: {ctSlider, ""}, roleDial: {ctSlider, ""}, roleScrollBar: {ctScrollBar, ""}, roleScrollPane: {ctPane, ""}, roleViewport: {ctPane, ""},
	roleLink: {ctHyperlink, ""}, roleLabel: {ctText, ""}, roleStatic: {ctText, ""}, roleParagraph: {ctText, ""}, roleCaption: {ctText, ""}, roleHeading: {ctText, "heading"}, roleToolTip: {ctToolTip, ""},
	roleImage: {ctImage, ""}, roleIcon: {ctListItem, ""}, roleDesktopIcon: {ctListItem, ""}, roleCanvas: {ctGroup, ""}, roleDrawingArea: {ctGroup, ""},
	roleList: {ctList, ""}, roleListBox: {ctList, ""}, roleListItem: {ctListItem, ""}, roleTree: {ctTree, ""}, roleTreeTable: {ctTree, ""}, roleTreeItem: {ctTreeItem, ""},
	roleTable: {ctTable, ""}, roleTableRow: {ctDataItem, ""}, roleTableCell: {ctCustom, "cell"}, roleTableColumnHeader: {ctHeaderItem, ""}, roleColumnHeader: {ctHeaderItem, ""}, roleTableRowHeader: {ctCustom, "cell"}, roleRowHeader: {ctCustom, "cell"},
	roleMenu: {ctMenuItem, ""}, roleMenuBar: {ctMenuBar, ""}, roleMenuItem: {ctMenuItem, ""}, roleCheckMenuItem: {ctMenuItem, ""}, roleRadioMenuItem: {ctMenuItem, ""}, roleTearoffMenuItem: {ctSeparator, ""}, rolePopupMenu: {ctMenu, ""},
	rolePageTab: {ctTabItem, ""}, rolePageTabList: {ctTab, ""}, roleToolBar: {ctToolBar, ""}, roleStatusBar: {ctStatusBar, ""}, roleProgressBar: {ctProgressBar, ""}, roleLevelBar: {ctProgressBar, ""}, roleSeparator: {ctSeparator, ""},
	roleForm: {ctGroup, "form"}, roleTerminal: {ctCustom, "terminal"}, roleDocumentWeb: {ctDocument, ""}, roleDocumentFrame: {ctDocument, ""}, roleDocumentText: {ctDocument, ""}, roleDocumentSpreadsheet: {ctDocument, ""},
	roleDocumentPresentation: {ctDocument, ""}, roleDocumentEmail: {ctDocument, ""}, roleTitleBar: {ctTitleBar, ""}, roleFrame: {ctWindow, ""}, roleWindow: {ctWindow, ""}, roleNotification: {ctGroup, ""}, roleInfoBar: {ctGroup, ""},
}

func (b seenOnBus) can(name string) bool {
	for _, i := range b.Interfaces {
		if strings.HasSuffix(i, "."+name) {
			return true
		}
	}
	return false
}

// pressAction is the place of the action that a click stands for, or -1. Apps name it in many ways, and some
// have others beside it that must not be taken for it.
func (b seenOnBus) pressAction() int {
	for _, want := range []string{"click", "press", "activate", "jump", "toggle", "select", "check", "uncheck", "open", "dodefault", "dodefaultaction", "push", "menu"} {
		for i, a := range b.Actions {
			if strings.EqualFold(strings.ReplaceAll(a, " ", ""), want) {
				return i
			}
		}
	}
	return -1
}

func (b seenOnBus) expandAction(open bool) int {
	want := []string{"collapse", "expandorcontract", "expandorcollapse", "showmenu", "press", "click", "activate"}
	if open {
		want[0] = "expand"
	}
	for _, w := range want {
		for i, a := range b.Actions {
			if strings.EqualFold(strings.ReplaceAll(a, " ", ""), w) {
				return i
			}
		}
	}
	return -1
}

func (b seenOnBus) info() Info {
	m, ok := busRoles[b.Role]
	if !ok {
		m = meaning{ctGroup, ""}
	}
	has := b.States.has
	i := Info{
		Type: m.kind, Aria: m.aria, Name: b.Name, Help: b.Help, ID: b.ID, Class: b.Attributes["class"], Rect: b.Rect, Window: b.Window, PID: b.PID,
		Enabled: has(stEnabled) || has(stSensitive), Focused: has(stFocused), Offscreen: !has(stShowing), Return: has(stIsDefault),
		Toggle: Unknown, Expand: Unknown, Selected: Unknown,
	}
	// The ways to say it, or to show it. Any one of them is enough.
	i.Password = b.Role == rolePasswordText || strings.EqualFold(b.Attributes["text-input-type"], "password") || b.Hides
	if b.saysLittle() && b.oneLine() && !i.Password {
		i.Password = soundsSecret(b.Name, b.Help, b.Attributes["placeholder-text"])
		i.MayHide = b.Empty && !i.Password
	}
	web := b.Role == roleDocumentWeb
	if web || b.Role == roleDocumentFrame {
		// Pages are told by the role, whichever browser draws them.
		i.Framework = "webkit"
	}
	if a := b.Attributes["xml-roles"]; a != "" && m.aria == "" {
		i.Aria = a
	}
	editable := has(stEditable) && !has(stReadOnly)
	if b.can("Text") {
		i.Can |= CanText
	}
	if b.can("EditableText") && editable {
		i.Can |= CanValue
	}
	// A terminal takes keys and never says that it can be written in.
	i.ReadOnly = b.can("Text") && !editable && b.Role != roleTerminal
	// A text of many lines that can be written in.
	if m.kind == ctEdit && has(stMultiLine) && editable {
		i.Type = ctDocument
	}
	// A label that only looks like a field: a text nobody can write in.
	if b.Role == roleText && !editable && !i.Password {
		i.Type = ctText
	}
	if b.pressAction() >= 0 {
		i.Can |= CanInvoke
	}
	if has(stCheckable) || has(stChecked) || b.Role == roleCheckBox || b.Role == roleSwitch || b.Role == roleToggleButton || b.Role == roleCheckMenuItem || b.Role == roleRadioMenuItem {
		on := has(stChecked) || (b.Role == roleToggleButton && has(stPressed))
		i.Toggle = map[bool]int{false: 0, true: 1}[on]
		if has(stIndeterminate) {
			i.Toggle = 2
		}
		if b.Role == roleRadioButton {
			i.Selected, i.Toggle = i.Toggle, Unknown
		} else if i.Can.Has(CanInvoke) {
			i.Can |= CanToggle
		}
	}
	if has(stSelectable) {
		i.Selected = map[bool]int{false: 0, true: 1}[has(stSelected)]
		if b.Chooses {
			i.Can |= CanSelect
		}
	}
	if has(stExpandable) || (b.Role == roleComboBox && b.expandAction(true) >= 0) || b.Role == roleMenu {
		i.Expand = map[bool]int{false: Collapsed, true: Expanded}[has(stExpanded)]
		if b.expandAction(!has(stExpanded)) >= 0 {
			i.Can |= CanExpand
		}
	}
	if b.can("Value") && m.kind != ctScrollBar && m.kind != ctProgressBar {
		i.Can |= CanRange
	}
	if b.Role == roleScrollPane {
		i.Can |= CanScroll
		i.ScrollsV, i.ScrollsH = true, true
	}
	i.Dialog = has(stModal) && m.kind == ctWindow
	i.Bare = b.Role == roleStatic
	return i
}

// runes and units: the bus counts characters, the engine counts UTF-16 units.
func unitsBefore(s string, chars int) int {
	n := 0
	for _, r := range s {
		if chars <= 0 {
			break
		}
		chars--
		n += unitLen(string(r))
	}
	return n
}
