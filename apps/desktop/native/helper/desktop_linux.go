// Windows, apps and the session on Linux.

package main

import (
	"context"
	"errors"
	"image"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/godbus/dbus/v5"
	"github.com/jezek/xgb/xproto"
)

type desktop struct {
	a11y            *accessibility
	session, system *dbus.Conn
	// x is nil on Wayland.
	x      *xserver
	raw    *rawListener
	events Events
	// turnedOn: the accessibility switch was off before Bungee.
	turnedOn bool

	mu     sync.Mutex
	apps   []desktopFile
	readAt time.Time
}

func (d *desktop) Kind() string { return "linux" }
func (d *desktop) Enter()       {}

func (d *desktop) Limits() Limits {
	if d.x != nil {
		return Limits{}
	}
	return Limits{NoKeys: true, NoPointer: true, NoPictures: true, NoMoving: true, NoListening: true,
		Why: "This is a Wayland session, which does not let Bungee use the keyboard or the pointer, take pictures or hear Esc. It works only with what an app offers by itself. Signing in to an X11 (Xorg) session gives it the rest."}
}

func (d *desktop) Start(events Events) error {
	d.events = events
	session, err := dbus.ConnectSessionBus()
	if err != nil {
		return errors.New("there is no session bus")
	}
	d.session = session
	d.system, _ = dbus.ConnectSystemBus()
	status := session.Object("org.a11y.Bus", "/org/a11y/bus")
	if v, err := status.GetProperty("org.a11y.Status.IsEnabled"); err == nil {
		on, _ := v.Value().(bool)
		d.turnedOn = !on
	}
	if d.a11y, err = openAccessibility(session); err != nil {
		return err
	}
	if onX() {
		if d.x, err = openX(events); err != nil {
			return err
		}
		d.raw = &rawListener{x: d.x}
	}
	return nil
}

// Stop puts the accessibility switch back, unless a screen reader needs it now.
func (d *desktop) Stop() {
	if d.raw != nil {
		d.raw.off()
	}
	if !d.turnedOn || d.session == nil {
		return
	}
	status := d.session.Object("org.a11y.Bus", "/org/a11y/bus")
	if v, err := status.GetProperty("org.a11y.Status.ScreenReaderEnabled"); err == nil && v.Value() == true {
		return
	}
	_ = status.SetProperty("org.a11y.Status.IsEnabled", dbus.MakeVariant(false))
}

func (d *desktop) System() string {
	b, _ := os.ReadFile("/etc/os-release")
	name := "Linux"
	for _, l := range strings.Split(string(b), "\n") {
		if v, ok := strings.CutPrefix(l, "PRETTY_NAME="); ok {
			name = strings.Trim(v, `"`)
		}
	}
	if d.x == nil {
		return name + ", Wayland"
	}
	return name + ", X11"
}

func (d *desktop) Displays() []Display {
	if d.x != nil {
		return d.x.displays()
	}
	// Places on Wayland are told from a window's own corner, so one plane holds them all.
	return []Display{{ID: "wayland", Pixels: Rect{W: 1 << 14, H: 1 << 14}, Scale: 1, Primary: true}}
}

func askBus(c *dbus.Conn, to, path, method string, args ...any) *dbus.Call {
	if c == nil {
		return &dbus.Call{Err: errNo}
	}
	ctx, done := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer done()
	return c.Object(to, dbus.ObjectPath(path)).CallWithContext(ctx, method, dbus.FlagNoAutoStart, args...)
}

// Locked asks the session manager and the desktops' own lock screens. Any one that says yes is enough.
func (d *desktop) Locked() bool {
	const login, session = "org.freedesktop.login1", "org.freedesktop.login1.Session"
	for name, bad := range map[string]bool{"LockedHint": true, "Active": false} {
		var v dbus.Variant
		if askBus(d.system, login, "/org/freedesktop/login1/session/auto", "org.freedesktop.DBus.Properties.Get", session, name).Store(&v) == nil && v.Value() == bad {
			return true
		}
	}
	for _, s := range [][3]string{
		{"org.gnome.ScreenSaver", "/org/gnome/ScreenSaver", "org.gnome.ScreenSaver.GetActive"},
		{"org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver", "org.freedesktop.ScreenSaver.GetActive"},
		{"org.cinnamon.ScreenSaver", "/org/cinnamon/ScreenSaver", "org.cinnamon.ScreenSaver.GetActive"},
		{"org.mate.ScreenSaver", "/org/mate/ScreenSaver", "org.mate.ScreenSaver.GetActive"},
		{"org.xfce.ScreenSaver", "/org/xfce/ScreenSaver", "org.xfce.ScreenSaver.GetActive"},
	} {
		on := false
		if askBus(d.session, s[0], s[1], s[2]).Store(&on) == nil && on {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------------------
// Windows

// pathOf is the program of a process. For a script it is the script, not the language it is written in.
func pathOf(pid int) string {
	p, err := os.Readlink("/proc/" + itoa(pid) + "/exe")
	if err != nil {
		b, _ := os.ReadFile("/proc/" + itoa(pid) + "/comm")
		return strings.TrimSpace(string(b))
	}
	p = strings.TrimSuffix(p, " (deleted)")
	base := filepath.Base(p)
	if strings.HasPrefix(base, "python") || strings.HasPrefix(base, "perl") || base == "bash" || base == "sh" || base == "dash" || strings.HasPrefix(base, "gjs") || strings.HasPrefix(base, "node") {
		b, _ := os.ReadFile("/proc/" + itoa(pid) + "/cmdline")
		for _, a := range strings.Split(string(b), "\x00")[1:] {
			if strings.HasPrefix(a, "/") {
				return a
			}
		}
	}
	return p
}

// identify is what the engine knows an app by: its .desktop name when one fits, or else its program's.
func (d *desktop) identify(pid int, instance, class string) App {
	path := pathOf(pid)
	exe := strings.ToLower(filepath.Base(path))
	env, _ := os.ReadFile("/proc/" + itoa(pid) + "/environ")
	for _, e := range strings.Split(string(env), "\x00") {
		// A flatpak app says who it is, and its program's name inside says little.
		if id, ok := strings.CutPrefix(e, "FLATPAK_ID="); ok && id != "" {
			exe = strings.ToLower(id)
		}
	}
	all := d.files()
	match := func(test func(desktopFile) bool) (App, bool) {
		if i := slices.IndexFunc(all, test); i >= 0 {
			return App{PID: pid, Exe: all[i].ID, Name: all[i].Name}, true
		}
		return App{}, false
	}
	for _, test := range []func(desktopFile) bool{
		func(f desktopFile) bool { return class != "" && strings.EqualFold(f.Class, class) },
		func(f desktopFile) bool { return class != "" && strings.EqualFold(f.ID, class) },
		func(f desktopFile) bool { return instance != "" && strings.EqualFold(f.ID, instance) },
		func(f desktopFile) bool { return f.ID == exe },
		func(f desktopFile) bool {
			c := commandOf(f.Exec, "")
			return len(c) > 0 && exe != "" && strings.EqualFold(filepath.Base(c[0]), exe)
		},
	} {
		if a, ok := match(test); ok {
			return a
		}
	}
	return App{PID: pid, Exe: exe, Name: firstOf(class, exe)}
}

func (d *desktop) Windows() []Window {
	if d.x == nil {
		return d.framesAsWindows()
	}
	windows, popups := d.x.listed()
	var out []Window
	for i, w := range append(popups, windows...) {
		r, ok := d.x.place(w)
		if !ok || r.W <= 1 || r.H <= 1 {
			continue
		}
		pid := 0
		if n := d.x.numbers(w, "_NET_WM_PID"); len(n) > 0 {
			pid = int(n[0])
		}
		instance, class := d.x.class(w)
		o := Window{ID: Handle(w), PID: pid, Title: d.x.title(w), Class: class, Rect: r, Enabled: true, Popup: i < len(popups)}
		if o.Popup && pid == 0 {
			continue
		}
		var kinds []string
		for _, a := range d.x.numbers(w, "_NET_WM_WINDOW_TYPE") {
			kinds = append(kinds, strings.TrimPrefix(d.x.nameOf(xproto.Atom(a)), "_NET_WM_WINDOW_TYPE_"))
		}
		if slices.Contains(kinds, "DESKTOP") || slices.Contains(kinds, "DOCK") || slices.Contains(kinds, "TOOLTIP") || slices.Contains(kinds, "NOTIFICATION") || slices.Contains(kinds, "DND") {
			continue
		}
		state := d.x.states(w)
		o.Minimized = slices.Contains(state, "_NET_WM_STATE_HIDDEN")
		o.FullScreen = slices.Contains(state, "_NET_WM_STATE_FULLSCREEN")
		if n := d.x.numbers(w, "WM_TRANSIENT_FOR"); len(n) > 0 {
			o.Owner = Handle(n[0])
		}
		o.Dialog = slices.Contains(kinds, "DIALOG") || slices.Contains(state, "_NET_WM_STATE_MODAL")
		a := d.identify(pid, instance, class)
		o.Exe, o.App = a.Exe, a.Name
		out = append(out, o)
	}
	// A window waits while a modal dialog of its own is open.
	for i := range out {
		for _, o := range out {
			if o.Dialog && o.Owner == out[i].ID && o.PID == out[i].PID && !o.Minimized {
				out[i].Enabled = false
			}
		}
	}
	return out
}

// framesAsWindows is all there is to know of windows on Wayland: what the apps say of their own.
func (d *desktop) framesAsWindows() []Window {
	var out []Window
	for _, f := range d.a11y.frames() {
		r := f.info.Rect
		w := Window{ID: d.a11y.handleOf(f.ref), PID: f.bus.PID, Title: f.info.Name, Rect: Rect{W: r.W, H: r.H}, Minimized: f.bus.States.has(stIconified), Enabled: true, Dialog: f.info.Dialog || f.bus.Role == roleDialog || f.bus.Role == roleAlert}
		a := d.identify(w.PID, "", "")
		w.Exe, w.App = a.Exe, a.Name
		if f.bus.States.has(stActive) {
			out = append([]Window{w}, out...)
		} else {
			out = append(out, w)
		}
	}
	return out
}

func (d *desktop) Foreground() Handle {
	if d.x != nil {
		return d.x.front()
	}
	for _, f := range d.a11y.frames() {
		if f.bus.States.has(stActive) {
			return d.a11y.handleOf(f.ref)
		}
	}
	return 0
}

func (d *desktop) ProcessOf(h Handle) int {
	if h == 0 {
		return 0
	}
	if d.x == nil {
		d.a11y.mu.Lock()
		r := d.a11y.refs[h]
		d.a11y.mu.Unlock()
		return d.a11y.app(r.Name).pid
	}
	if n := d.x.numbers(xproto.Window(h), "_NET_WM_PID"); len(n) > 0 {
		return int(n[0])
	}
	return 0
}

func (d *desktop) AppOf(pid int) (App, bool) {
	if pid == 0 {
		return App{}, false
	}
	a := d.identify(pid, "", "")
	return a, a.Exe != ""
}

func (d *desktop) OwnerAt(p Pt) (int, bool) {
	if d.x == nil {
		return 0, false
	}
	w, ok := d.x.at(p)
	if !ok {
		return 0, false
	}
	pid := d.ProcessOf(Handle(w))
	return pid, pid != 0
}

// Elevated is an app that runs as somebody else, which on a desktop means as the administrator.
func (d *desktop) Elevated(pid int) bool {
	i, err := os.Stat("/proc/" + itoa(pid))
	if err != nil {
		return false
	}
	s, ok := i.Sys().(*syscall.Stat_t)
	return ok && int(s.Uid) != os.Getuid()
}

// Root finds the window of the accessibility bus that is this one on the screen: of the same process, or
// else of the same title, and then the one that fits best.
func (d *desktop) Root(h Handle) Node {
	if d.x == nil {
		d.a11y.mu.Lock()
		r, ok := d.a11y.refs[h]
		d.a11y.mu.Unlock()
		if e := d.a11y.one(&element{a: d.a11y, ref: r, window: h}); ok && e != nil {
			// Places are told from the window's own corner here.
			return d.shifted(e, Pt{-e.info.Rect.X, -e.info.Rect.Y})
		}
		return nil
	}
	w := xproto.Window(h)
	place, ok := d.x.place(w)
	if !ok {
		return nil
	}
	pid, title := d.ProcessOf(h), d.x.title(w)
	var best *element
	score := 0.0
	for _, f := range d.a11y.frames() {
		s := 0.0
		if f.bus.PID == pid {
			s += 100
		}
		if title != "" && f.info.Name == title {
			s += 60
		}
		s -= min(50, (math.Abs(f.info.Rect.W-place.W)+math.Abs(f.info.Rect.H-place.H))/20)
		if s > max(score, 30) {
			best, score = f, s
		}
	}
	if best == nil {
		return nil
	}
	best.window = h
	// Some apps give places from the corner of their window, whatever they are asked for. Then the window's
	// own place is what is missing. A few pixels are only its frame.
	r := best.info.Rect
	if dx, dy := place.X-r.X, place.Y-r.Y; !r.Empty() && (math.Abs(dx) > 80 || math.Abs(dy) > 80) {
		return d.shifted(best, Pt{dx, dy})
	}
	return d.shifted(best, Pt{})
}

func (d *desktop) shifted(e *element, by Pt) Node {
	e.shift = by
	e.info.Rect.X += by.X
	e.info.Rect.Y += by.Y
	e.bus.Rect = e.info.Rect
	return e
}

func (d *desktop) Focused() Node {
	return d.a11y.focused(func() *element {
		if e, ok := d.Root(d.Foreground()).(*element); ok {
			return e
		}
		return nil
	})
}

func (d *desktop) NodeAt(p Pt) Node {
	if d.x == nil {
		return nil
	}
	w, ok := d.x.at(p)
	if !ok {
		return nil
	}
	e, ok := d.Root(Handle(w)).(*element)
	if !ok {
		return nil
	}
	var at Node = e
	for range maxDepth {
		found := false
		for _, k := range at.Children() {
			if i := k.Info(); !i.Offscreen && i.Rect.Has(p) {
				at, found = k, true
				break
			}
		}
		if !found {
			break
		}
	}
	return at
}

func (d *desktop) Activate(h Handle) bool {
	if d.x == nil {
		return false
	}
	// Two says that a program does this for a person, as a task bar does.
	return d.x.tell(xproto.Window(h), "_NET_ACTIVE_WINDOW", 2, 0, 0)
}

func (d *desktop) Close(h Handle) bool {
	if d.x != nil {
		return d.x.tell(xproto.Window(h), "_NET_CLOSE_WINDOW", 0, 2)
	}
	// On Wayland a window can only be asked through a button of its own.
	return false
}

func (d *desktop) Move(h Handle, to Rect) bool {
	if d.x == nil {
		return false
	}
	w := xproto.Window(h)
	seen, ok := d.x.place(w)
	g, err := xproto.GetGeometry(d.x.c, xproto.Drawable(w)).Reply()
	at, err2 := xproto.TranslateCoordinates(d.x.c, w, d.x.root, 0, 0).Reply()
	if !ok || err != nil || err2 != nil {
		return false
	}
	const remove = 0
	d.x.tell(w, "_NET_WM_STATE", remove, uint32(d.x.atom("_NET_WM_STATE_MAXIMIZED_VERT")), uint32(d.x.atom("_NET_WM_STATE_MAXIMIZED_HORZ")), 2)
	// A shadow that the app draws is a part of the window for the system.
	x, y := to.X-(seen.X-float64(at.DstX)), to.Y-(seen.Y-float64(at.DstY))
	wide, high := to.W+(float64(g.Width)-seen.W), to.H+(float64(g.Height)-seen.H)
	const static, all, program = 10, 0xf << 8, 2 << 12
	return d.x.tell(w, "_NET_MOVERESIZE_WINDOW", static|all|program, uint32(int32(x)), uint32(int32(y)), uint32(int32(wide)), uint32(int32(high)))
}

func (d *desktop) Minimize(h Handle, on bool) bool {
	if d.x == nil {
		return false
	}
	if !on {
		return d.Activate(h)
	}
	const iconic = 3
	return d.x.tell(xproto.Window(h), "WM_CHANGE_STATE", iconic)
}

func (d *desktop) SetFullScreen(h Handle, on bool) bool {
	if d.x == nil {
		return false
	}
	do := uint32(0)
	if on {
		do = 1
	}
	if !d.x.tell(xproto.Window(h), "_NET_WM_STATE", do, uint32(d.x.atom("_NET_WM_STATE_FULLSCREEN")), 0, 2) {
		return false
	}
	for range 40 {
		if slices.Contains(d.x.states(xproto.Window(h)), "_NET_WM_STATE_FULLSCREEN") == on {
			return true
		}
		sleepMs(50)
	}
	return false
}

func (d *desktop) Keys(k []Key) bool    { return d.x != nil && d.x.keys(k) }
func (d *desktop) Point(m []Mouse) bool { return d.x != nil && d.x.point(m) }
func (d *desktop) Held(vk uint16) bool  { return d.x != nil && d.x.held(vk) }
func (d *desktop) LetGo()               {}
func (d *desktop) Pointer() Pt {
	if d.x == nil {
		return Pt{}
	}
	return d.x.pointer()
}

func (d *desktop) Picture(h Handle) (*image.RGBA, Rect, error) {
	if d.x == nil {
		return nil, Rect{}, errNo
	}
	covered := false
	var mine Rect
	all := d.Windows()
	i := slices.IndexFunc(all, func(w Window) bool { return w.ID == h })
	if i < 0 || all[i].Minimized {
		return nil, Rect{}, errNo
	}
	mine = all[i].Rect
	for _, w := range all[:i] {
		covered = covered || (!w.Minimized && w.Rect.Meets(mine))
	}
	return d.x.picture(xproto.Window(h), covered)
}

func (d *desktop) Clipboard() (Clipboard, error) {
	if d.x == nil {
		return Clipboard{}, errNo
	}
	return d.x.clipboard()
}
func (d *desktop) SetClipboard(s string) error {
	if d.x == nil {
		return errNo
	}
	return d.x.setClipboard(s)
}

func (d *desktop) Watch(pid int) Watch { return d.a11y.Watch(pid) }

func (d *desktop) Listen(on bool) bool {
	if d.raw == nil {
		return !on
	}
	if !on {
		d.raw.off()
		return true
	}
	return d.raw.on(d.events)
}

// ---------------------------------------------------------------------------
// Apps, folders and addresses

func dataFolders() []string {
	home := os.Getenv("XDG_DATA_HOME")
	if home == "" {
		home = os.Getenv("HOME") + "/.local/share"
	}
	dirs := os.Getenv("XDG_DATA_DIRS")
	if dirs == "" {
		dirs = "/usr/local/share:/usr/share"
	}
	out := []string{home}
	for _, p := range append(strings.Split(dirs, ":"), "/var/lib/flatpak/exports/share", home+"/flatpak/exports/share", "/var/lib/snapd/desktop") {
		if strings.HasPrefix(p, "/") && !slices.Contains(out, strings.TrimSuffix(p, "/")) {
			out = append(out, strings.TrimSuffix(p, "/"))
		}
	}
	return out
}

// files are the installed apps. A file in an earlier folder stands in front of one of the same name in a later.
func (d *desktop) files() []desktopFile {
	d.mu.Lock()
	defer d.mu.Unlock()
	if time.Since(d.readAt) < time.Minute {
		return d.apps
	}
	seen := map[string]bool{}
	d.apps, d.readAt = nil, time.Now()
	for _, folder := range dataFolders() {
		all, _ := filepath.Glob(folder + "/applications/*.desktop")
		for _, path := range all {
			b, err := os.ReadFile(path)
			if name := filepath.Base(path); err != nil || len(b) > 1<<20 || seen[name] {
				continue
			} else {
				seen[name] = true
			}
			if f := parseDesktopFile(path, string(b)); f.IsApp && f.Name != "" && f.Exec != "" {
				d.apps = append(d.apps, f)
			}
		}
	}
	return d.apps
}

func (d *desktop) Installed() []App {
	var out []App
	for _, f := range d.files() {
		// What runs in a command line has no window of its own.
		if !f.Hidden && !f.Terminal && installed(f) {
			out = append(out, App{Name: f.Name, Exe: f.ID, Launch: f.Exec})
		}
	}
	return out
}

func installed(f desktopFile) bool {
	if f.Try == "" {
		return true
	}
	_, err := exec.LookPath(f.Try)
	return err == nil
}

func start(command []string) error {
	if len(command) == 0 {
		return errNo
	}
	c := exec.Command(command[0], command[1:]...)
	c.Env = cleanEnv(os.Environ())
	c.Dir = os.Getenv("HOME")
	// Its own session: it goes on when Bungee ends, and a signal to Bungee is not one to it.
	c.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := c.Start(); err != nil {
		return err
	}
	go func() { _ = c.Wait() }()
	return nil
}

func (d *desktop) Open(a App) error { return start(commandOf(a.Launch, "")) }

func (d *desktop) Browsers() []Browser {
	first := ""
	home := os.Getenv("XDG_CONFIG_HOME")
	if home == "" {
		home = os.Getenv("HOME") + "/.config"
	}
	lists := []string{home + "/mimeapps.list", "/etc/xdg/mimeapps.list"}
	for _, f := range dataFolders() {
		lists = append(lists, f+"/applications/mimeapps.list")
	}
	for _, p := range lists {
		if b, err := os.ReadFile(p); err == nil && first == "" {
			first = defaultFor("x-scheme-handler/https", string(b))
		}
	}
	var out []Browser
	for _, f := range d.files() {
		if f.Web && !f.Hidden && installed(f) {
			out = append(out, Browser{Exe: f.ID, Name: f.Name, Default: f.ID == first})
		}
	}
	return out
}

func (d *desktop) OpenURL(exe, url string) error {
	for _, f := range d.files() {
		if f.Web && f.ID == exe {
			return start(commandOf(f.Exec, url))
		}
	}
	return errGone
}

// OpenFolder judges a link by where it leads, and opens that place, with the app the person uses for folders.
func (d *desktop) OpenFolder(path string) error {
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return errGone
	}
	i, err := os.Stat(real)
	if err != nil {
		return errGone
	}
	if !i.IsDir() || !linuxFolder(real) {
		return errNo
	}
	// The desktop's own way first; the program for any desktop where there is none.
	uri := "file://" + escapePath(real)
	if askBus(d.session, "org.freedesktop.FileManager1", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowFolders", []string{uri}, "").Err == nil {
		return nil
	}
	return start([]string{"xdg-open", uri})
}

func (d *desktop) OpenSettings(string) bool { return false }

func escapePath(p string) string {
	var b strings.Builder
	for _, c := range []byte(p) {
		if c == '/' || c == '-' || c == '_' || c == '.' || c == '~' || (c >= '0' && c <= '9') || (c|0x20 >= 'a' && c|0x20 <= 'z') {
			b.WriteByte(c)
		} else {
			b.WriteString("%" + strings.ToUpper(strconv.FormatInt(int64(c)+256, 16)[1:]))
		}
	}
	return b.String()
}
