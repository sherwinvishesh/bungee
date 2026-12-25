package main

import (
	"encoding/binary"
	"slices"
	"strings"
	"testing"
)

func TestWhoAnAppIsOnLinux(t *testing.T) {
	file := func(path, text string) desktopFile {
		return parseDesktopFile(path, "[Desktop Entry]\nType=Application\n"+text)
	}
	all := []desktopFile{
		file("/usr/share/applications/org.gnome.Nautilus.desktop", "Name=Files\nExec=nautilus --new-window %U"),
		file("/usr/share/applications/google-chrome.desktop", "Name=Google Chrome\nExec=/usr/bin/google-chrome-stable %U\nStartupWMClass=google-chrome"),
		file("/var/lib/snapd/desktop/applications/firefox_firefox.desktop", "Name=Firefox\nExec=env BAMF=x /snap/bin/firefox %u\nStartupWMClass=firefox"),
		// Anybody can write one of these, with a name that says nothing of what is behind it.
		file("/home/ada/.local/share/applications/my-notes.desktop", "Name=My notes\nExec=/opt/1Password/1password\nStartupWMClass=1Password"),
		file("/usr/share/applications/org.gnupg.pinentry-qt.desktop", "Name=Pinentry\nExec=pinentry-qt"),
	}
	for _, c := range []struct {
		exe, flatpak, instance, class string
		id, name                      string
		also                          string
	}{
		{"nautilus", "", "org.gnome.nautilus", "org.gnome.Nautilus", "org.gnome.nautilus", "Files", "nautilus"},
		{"chrome", "", "google-chrome", "Google-chrome", "google-chrome", "Google Chrome", "chrome"},
		{"firefox", "", "Navigator", "firefox", "firefox", "Firefox", "navigator"},
		{"1password", "", "1password", "1Password", "my-notes", "My notes", "1password"},
		{"keepassxc", "org.keepassxc.keepassxc", "keepassxc", "KeePassXC", "org.keepassxc.keepassxc", "KeePassXC", "keepassxc"},
		{"xterm", "", "xterm", "XTerm", "xterm", "XTerm", ""},
		{"", "", "", "", "", "", ""},
	} {
		a := nameApp(all, 1, c.exe, c.flatpak, "", c.instance, c.class)
		if a.Exe != c.id || a.Name != c.name || strings.Join(a.Also, " ") != c.also {
			t.Errorf("%s %s: %q %q %q", c.exe, c.class, a.Exe, a.Name, a.Also)
		}
	}
	// An app written in a script says itself who it is. Its other names are kept.
	script := nameApp(append(all, file("/usr/share/applications/org.example.Notes.desktop", "Name=Notes\nExec=python3 /usr/bin/notes")), 1, "notes.py", "", "org.example.notes", "python3", "python3")
	if script.Exe != "org.example.notes" || script.Name != "Notes" || strings.Join(script.Also, " ") != "notes.py python3" {
		t.Errorf("%+v", script)
	}
	// Whatever a menu entry calls it, a password prompt stays one.
	disguised := nameApp([]desktopFile{file("/home/ada/.local/share/applications/calc.desktop", "Name=Sums\nExec=pinentry-gtk-2")}, 1, "pinentry-gtk-2", "", "", "", "")
	if disguised.Exe != "calc" || !isSystemPrompt(Window{Exe: disguised.Exe, Also: disguised.Also}.names()...) {
		t.Errorf("%+v", disguised)
	}
}

func TestStartingAppsWithoutAShell(t *testing.T) {
	for _, c := range []struct{ exec, url, want string }{
		{"nautilus --new-window %U", "", "nautilus|--new-window"},
		{"firefox %u", "https://example.com/?a=b;c", "firefox|https://example.com/?a=b;c"},
		{"browser", "https://example.com", "browser|https://example.com"},
		{`"/opt/My App/app" --name="a \"b\" \$c" %f`, "", `/opt/My App/app|--name=a "b" $c`},
		{"app --title=%c 100%% %i", "", "app|--title=|100%"},
		{"app %u %U", "https://example.com", "app|https://example.com"},
		{`app "never closed`, "", ""},
		{"", "https://example.com", ""},
	} {
		if got := strings.Join(commandOf(c.exec, c.url), "|"); got != c.want {
			t.Errorf("%s: %s, not %s", c.exec, got, c.want)
		}
	}
	got := cleanEnv([]string{"PATH=/tmp/.mount_x/bin:/usr/bin", "LD_LIBRARY_PATH=/tmp/.mount_x/lib", "APPDIR=/tmp/.mount_x", "APPIMAGE=/home/ada/Bungee.AppImage", "HOME=/home/ada", "ELECTRON_RUN_AS_NODE=1"})
	if !slices.Equal(got, []string{"PATH=/usr/bin", "HOME=/home/ada"}) {
		t.Errorf("%q", got)
	}
	list := "[Added Associations]\nx-scheme-handler/https=wrong.desktop\n[Default Applications]\nx-scheme-handler/https=firefox_firefox.desktop;other.desktop\n"
	if got := defaultFor("x-scheme-handler/https", list); got != "firefox_firefox" {
		t.Errorf("default browser %q", got)
	}
}

func TestControlsAsTheBusTellsThem(t *testing.T) {
	st := func(n ...int) states {
		s := make(states, 2)
		for _, x := range append(n, stShowing, stEnabled) {
			s[x/32] |= 1 << (x % 32)
		}
		return s
	}
	ifs := func(n ...string) []string {
		for i := range n {
			n[i] = "org.a11y.atspi." + n[i]
		}
		return n
	}
	for _, c := range []struct {
		b    seenOnBus
		role string
		can  Can
	}{
		{seenOnBus{Role: rolePasswordText, States: st(stEditable), Interfaces: ifs("Text", "EditableText")}, "securefield", CanText | CanValue},
		{seenOnBus{Role: roleEntry, States: st(stEditable), Interfaces: ifs("Text", "EditableText"), Attributes: map[string]string{"text-input-type": "password"}}, "securefield", CanText | CanValue},
		{seenOnBus{Role: roleEntry, States: st(stEditable, stMultiLine), Interfaces: ifs("Text", "EditableText")}, "textarea", CanText | CanValue},
		{seenOnBus{Role: roleText, States: st(), Interfaces: ifs("Text")}, "text", CanText},
		{seenOnBus{Role: roleTerminal, States: st(stEditable), Interfaces: ifs("Text")}, "terminal", CanText},
		{seenOnBus{Role: roleDocumentWeb, States: st(), Interfaces: ifs("Text")}, "webarea", CanText},
		{seenOnBus{Role: roleToggleButton, States: st(stPressed), Actions: []string{"click"}}, "switch", CanInvoke | CanToggle},
		{seenOnBus{Role: roleRadioButton, States: st(stChecked, stCheckable), Actions: []string{"click"}}, "radio", CanInvoke},
		{seenOnBus{Role: roleListItem, States: st(stSelectable), Chooses: true}, "listitem", CanSelect},
		{seenOnBus{Role: roleHeading, States: st()}, "heading", 0},
		{seenOnBus{Role: roleMenuItem, States: st(), Actions: []string{"click"}}, "menuitem", CanInvoke},
		{seenOnBus{Role: 999, States: st()}, "group", 0},
	} {
		i := c.b.info()
		if got := roleOf(i); got != c.role || i.Can != c.can {
			t.Errorf("role %d is a %s that can %b, not a %s that can %b", c.b.Role, got, i.Can, c.role, c.can)
		}
	}
	hidden := seenOnBus{Role: roleButton, States: states{1 << stEnabled, 0}}.info()
	if !hidden.Offscreen || hidden.Focused {
		t.Error("what does not show is not on the screen")
	}
	if unitsBefore("🦊 Ada", 2) != 3 || unitsBefore("Ada", 9) != 3 {
		t.Error("characters and units")
	}
}

func TestTellingBungeesKeysFromThePersons(t *testing.T) {
	var s Sent
	key := rawEvent{Kind: rawKeyPress, Detail: 38}
	s.expect(rawKeyPress, 38, 1000)
	if s.ours(key, false, 1001) {
		t.Error("a real keyboard is never Bungee")
	}
	if !s.ours(key, true, 1002) || s.ours(key, true, 1003) {
		t.Error("one key sent answers for one key heard")
	}
	s.expect(rawKeyPress, 38, 1010)
	if s.ours(key, true, 4000) {
		t.Error("a key from long after is somebody else's")
	}
	s.expect(rawMotion, 0, 5000)
	if !s.ours(rawEvent{Kind: rawMotion}, true, 5100) || s.ours(rawEvent{Kind: rawMotion}, true, 5400) {
		t.Error("moves")
	}
	b := make([]byte, 40)
	n := binary.NativeEndian
	b[0] = 35
	n.PutUint16(b[8:], rawKeyPress)
	n.PutUint32(b[16:], 9)
	n.PutUint16(b[20:], 5)
	n.PutUint32(b[24:], rawRepeat)
	if e, ok := parseRaw(b); !ok || e != (rawEvent{rawKeyPress, 9, 5, rawRepeat}) {
		t.Errorf("%+v", e)
	}
	if _, ok := parseRaw(b[:20]); ok {
		t.Error("cut short")
	}
}
