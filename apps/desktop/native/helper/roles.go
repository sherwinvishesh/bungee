// What a Windows control is, in the engine's words.

package main

import (
	"slices"
	"strings"
	"unicode"
)

// webFrameworks draw web pages. A document in one of them is a page, not a text to edit.
var webFrameworks = []string{"chrome", "gecko", "internetexplorer", "webkit"}

func isPage(i Info) bool {
	return i.Type == ctDocument && slices.Contains(webFrameworks, strings.ToLower(i.Framework))
}

var ariaRoles = map[string]string{
	"button": "button", "link": "link", "checkbox": "checkbox", "switch": "switch", "radio": "radio", "tab": "tab", "tablist": "tablist",
	"textbox": "textfield", "searchbox": "searchfield", "combobox": "combobox", "listbox": "list", "option": "listitem", "list": "list", "listitem": "listitem",
	"menu": "menu", "menubar": "menubar", "menuitem": "menuitem", "menuitemcheckbox": "menuitem", "menuitemradio": "menuitem",
	"slider": "slider", "spinbutton": "stepper", "img": "image", "heading": "heading", "form": "form", "dialog": "dialog", "alertdialog": "dialog",
	"toolbar": "toolbar", "table": "table", "grid": "table", "treegrid": "table", "tree": "list", "treeitem": "listitem", "row": "row",
	"terminal": "terminal", "cell": "cell", "gridcell": "cell", "columnheader": "cell", "rowheader": "cell",
}

func roleOf(i Info) string {
	// Before anything else, whatever the control calls itself.
	if i.Password {
		return "securefield"
	}
	aria := strings.ToLower(strings.TrimSpace(i.Aria))
	if f := strings.Fields(aria); len(f) > 0 {
		aria = f[0]
	}
	switch i.Type {
	case ctButton:
		switch {
		case i.Can.Has(CanToggle):
			return "switch"
		case i.Can.Has(CanExpand) && i.Expand != NothingToOpen && !i.Can.Has(CanInvoke):
			return "popup"
		}
		return "button"
	case ctSplitButton:
		return "button"
	case ctHyperlink:
		return "link"
	case ctEdit:
		if aria == "searchbox" {
			return "searchfield"
		}
		return "textfield"
	case ctDocument:
		if isPage(i) {
			return "webarea"
		}
		if i.Can.Has(CanValue) || i.Can.Has(CanText) {
			return "textarea"
		}
		return "group"
	case ctCheckBox:
		if aria == "switch" {
			return "switch"
		}
		return "checkbox"
	case ctRadioButton:
		return "radio"
	case ctComboBox:
		if i.Can.Has(CanValue) && !i.ReadOnly {
			return "combobox"
		}
		return "popup"
	case ctTabItem:
		return "tab"
	case ctTab:
		return "tablist"
	case ctMenu:
		return "menu"
	case ctMenuBar:
		return "menubar"
	case ctMenuItem:
		return "menuitem"
	case ctList, ctTree:
		return "list"
	case ctListItem, ctTreeItem:
		return "listitem"
	case ctDataGrid, ctTable:
		return "table"
	case ctDataItem, ctHeader:
		return "row"
	case ctHeaderItem:
		if i.Can.Has(CanInvoke) {
			return "button"
		}
		return "cell"
	case ctSlider:
		return "slider"
	case ctSpinner:
		return "stepper"
	case ctImage:
		return "image"
	case ctText:
		if aria == "heading" {
			return "heading"
		}
		return "text"
	case ctToolTip:
		return "text"
	case ctToolBar, ctAppBar:
		return "toolbar"
	case ctWindow:
		if i.Dialog {
			return "dialog"
		}
		return "window"
	case ctGroup, ctPane, ctCustom:
		if r, ok := ariaRoles[aria]; ok {
			return r
		}
		if i.Dialog {
			return "dialog"
		}
		if i.Type != ctCustom && i.Can.Has(CanScroll) {
			return "scrollarea"
		}
		if i.Type == ctCustom {
			return "other"
		}
		return "group"
	case ctCalendar, ctStatusBar, ctSemanticZoom, ctTitleBar:
		return "group"
	}
	return "other"
}

// A command line in a window of its own. The window belongs to whatever program runs in it, so its name says
// nothing, and its text is an ordinary text to Windows. What is typed there is carried out, which the engine
// has to know before it types.
var terminalWindows = []string{"ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "mintty", "PuTTY", "KiTTY", "VirtualConsoleClass",
	"XTerm", "UXTerm", "URxvt", "Alacritty", "kitty", "org.wezfurlong.wezterm", "com.mitchellh.ghostty", "foot", "st-256color", "Tilix", "Xfce4-terminal", "konsole", "Gnome-terminal"}

func roleIn(i Info, windowClass string) string {
	r := roleOf(i)
	if strings.Contains(i.Class, "TermControl") {
		return "terminal"
	}
	if slices.Contains(terminalWindows, windowClass) && (i.Can.Has(CanText) || r == "textarea" || r == "textfield") && r != "securefield" {
		return "terminal"
	}
	return r
}

// Things whose inside is never listed.
var skipped = []int{ctScrollBar, ctThumb, ctSeparator}

// Controls whose children are only their label.
var leafRoles = []string{"button", "link", "checkbox", "switch", "radio", "tab", "menuitem", "textfield", "securefield", "searchfield", "textarea", "slider", "stepper", "popup", "image", "text", "heading", "terminal"}

// Shown even without a name, because the model can act on them.
var actionable = []string{"button", "link", "textfield", "textarea", "securefield", "searchfield", "checkbox", "switch", "radio", "combobox", "popup", "menuitem", "tab", "slider", "stepper", "listitem", "terminal"}

var fields = []string{"textfield", "textarea", "searchfield", "securefield", "terminal"}

func isField(role string) bool { return slices.Contains(fields, role) }

// The buttons in a window's own corner. Bare words such as "Close" could be anything's.
var frameButtons = map[string]string{"Close": "Close window", "Minimize": "Minimise window", "Maximize": "Maximise window", "Restore": "Restore window"}

func inFrame(i Info, parent *Info) bool {
	return i.Type == ctButton && parent != nil && parent.Type == ctTitleBar && frameButtons[i.ID] != ""
}

// closesWindow is whether a button is the one that closes its window. An app that draws its own frame
// does not say so, and then the place tells: the button that fills the window's top corner. Taking
// another button for it costs a question; missing it could cost the person's work.
func closesWindow(i Info, parent *Info, win Rect, scale float64) bool {
	if i.Type != ctButton {
		return false
	}
	if inFrame(i, parent) {
		return i.ID == "Close"
	}
	if win.Empty() || i.Rect.Empty() {
		return false
	}
	near := 10 * scale
	return i.Rect.Y-win.Y < near && win.Right()-i.Rect.Right() < near && i.Rect.W <= 70*scale && i.Rect.H <= 60*scale
}

// nativeRole is for the engine's own rules and for the write-up of a bad run. "AXCloseButton" is the
// word the gate knows a window's close button by, from the Mac helper.
func nativeRole(i Info, closes bool) string {
	n := typeNames[i.Type]
	if n == "" {
		n = "type " + itoa(i.Type)
	}
	if a := strings.TrimSpace(i.Aria); a != "" {
		n += "/" + clip(a, 40)
	}
	if closes {
		n += "/AXCloseButton"
	}
	return n
}

var typeNames = map[int]string{
	ctButton: "Button", ctCalendar: "Calendar", ctCheckBox: "CheckBox", ctComboBox: "ComboBox", ctEdit: "Edit", ctHyperlink: "Hyperlink", ctImage: "Image",
	ctListItem: "ListItem", ctList: "List", ctMenu: "Menu", ctMenuBar: "MenuBar", ctMenuItem: "MenuItem", ctProgressBar: "ProgressBar", ctRadioButton: "RadioButton",
	ctScrollBar: "ScrollBar", ctSlider: "Slider", ctSpinner: "Spinner", ctStatusBar: "StatusBar", ctTab: "Tab", ctTabItem: "TabItem", ctText: "Text", ctToolBar: "ToolBar",
	ctToolTip: "ToolTip", ctTree: "Tree", ctTreeItem: "TreeItem", ctCustom: "Custom", ctGroup: "Group", ctThumb: "Thumb", ctDataGrid: "DataGrid", ctDataItem: "DataItem",
	ctDocument: "Document", ctSplitButton: "SplitButton", ctWindow: "Window", ctPane: "Pane", ctHeader: "Header", ctHeaderItem: "HeaderItem", ctTable: "Table",
	ctTitleBar: "TitleBar", ctSeparator: "Separator", ctSemanticZoom: "SemanticZoom", ctAppBar: "AppBar",
}

// nameOf is what a control is called, the way a person would say it.
func nameOf(i Info, parent *Info) string {
	if inFrame(i, parent) {
		return frameButtons[i.ID]
	}
	return firstOf(breaks(i.Name), i.Help)
}

// Programs that ask for a password, a permission or a sign-in. Bungee reports their windows as such
// and does nothing in them; the engine's gate refuses them as well.
var systemPrompts = []string{
	"consent.exe", "credentialuibroker.exe", "logonui.exe", "lockapp.exe", "lsass.exe", "securityhealthhost.exe", "securityhealthui.exe", "sechealthui.exe",
	"smartscreen.exe", "winlogon.exe", "userinit.exe", "useraccountcontrolsettings.exe",
	"polkit-gnome-authentication-agent-1", "polkit-kde-authentication-agent-1", "org.kde.polkit-kde-authentication-agent-1", "lxpolkit", "mate-polkit",
	"polkit-mate-authentication-agent-1", "lxqt-policykit-agent", "gcr-prompter", "ssh-askpass", "ksshaskpass", "kwalletd5", "kwalletd6", "kdesu", "gksu",
	"pinentry", "pinentry-gtk-2", "pinentry-gnome3", "pinentry-qt", "pinentry-qt5", "pinentry-qt6", "pinentry-x11", "pinentry-fltk", "org.gnupg.pinentry-qt", "org.gnupg.pinentry-qt5", "gnome-keyring-ask", "xfce-polkit", "ksecretd",
	// The desktop itself and the go-between for apps in a box. They ask whether an app may see the screen.
	"gnome-shell", "cinnamon", "kscreenlocker_greet", "hyprland-share-picker",
	"xdg-desktop-portal", "xdg-desktop-portal-gnome", "xdg-desktop-portal-gtk", "xdg-desktop-portal-kde", "xdg-desktop-portal-lxqt", "xdg-desktop-portal-xapp", "xdg-desktop-portal-cosmic", "xdg-desktop-portal-hyprland", "xdg-desktop-portal-wlr",
}

func isSystemPrompt(names ...string) bool {
	return slices.ContainsFunc(names, func(n string) bool {
		n = strings.ToLower(n)
		// Linux cuts the name of a process to 15 characters, and some of these can only be told by that.
		return slices.ContainsFunc(systemPrompts, func(p string) bool { return n == p || (len(n) == 15 && strings.HasPrefix(p, n)) })
	})
}

func (w Window) names() []string { return append([]string{w.Exe}, w.Also...) }

// privateTitle finds the mark some browsers put inside a private window's title, before their own name.
// The marks at the end of a title are looked for by the engine's side, for every system.
func privateTitle(t string) bool {
	t = strings.ToLower(t)
	for _, m := range []string{"inprivate", "incognito", "private browsing"} {
		if strings.Contains(t, "["+m+"]") || strings.Contains(t, "("+m+")") {
			return true
		}
	}
	return false
}

// secretWords are what a field for a password is labelled with. Used only where the app itself can't say it.
var secretWords = []string{
	"password", "passwd", "passphrase", "passcode", "pass phrase", "passwort", "kennwort", "kenncode", "mot de passe", "phrase secr", "contraseña", "contrasena", "contrasenya", "senha", "palavra-passe", "parola",
	"wachtwoord", "lösenord", "adgangskode", "kodeord", "passord", "salasana", "aðgangsorð", "parool", "parole", "slaptažodis", "hasło", "heslo", "jelszó", "geslo", "lozinka", "şifre", "sifre", "fjalëkalim", "mật khẩu", "kata sandi", "kata laluan",
	"пароль", "парола", "лозинка", "κωδικός πρόσβασης", "συνθηματικό", "סיסמ", "كلمة المرور", "كلمة السر", "رمز عبور", "گذرواژه", "पासवर्ड", "পাসওয়ার্ড", "รหัสผ่าน", "密码", "密碼", "口令", "パスワード", "暗証番号", "비밀번호", "암호",
}

// soundsSecret is whether any of a field's labels calls it a password, a passphrase or a PIN.
func soundsSecret(labels ...string) bool {
	for _, l := range labels {
		l = strings.ToLower(l)
		if slices.ContainsFunc(secretWords, func(w string) bool { return strings.Contains(l, w) }) {
			return true
		}
		if slices.Contains(strings.FieldsFunc(l, func(r rune) bool { return !unicode.IsLetter(r) }), "pin") {
			return true
		}
	}
	return false
}
