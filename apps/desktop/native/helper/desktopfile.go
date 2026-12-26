// Installed apps on Linux, from their .desktop files (freedesktop.org Desktop Entry specification).

package main

import (
	"path/filepath"
	"slices"
	"strings"
)

type desktopFile struct {
	// ID is what the engine's safety lists know the app by: the file's name without its ending, in lower case.
	ID       string
	Name     string
	Exec     string
	Try      string
	Class    string
	Hidden   bool
	Terminal bool
	IsApp    bool
	// Web: it opens web addresses and calls itself a browser.
	Web bool
}

func parseDesktopFile(path, text string) desktopFile {
	d := desktopFile{ID: desktopID(path)}
	in := false
	web, category := false, false
	for _, line := range strings.Split(breaks(text), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			in = line == "[Desktop Entry]"
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !in || !ok || strings.HasPrefix(line, "#") {
			continue
		}
		v = strings.TrimSpace(v)
		switch strings.TrimSpace(k) {
		case "Name":
			d.Name = unescape(v)
		case "Exec":
			d.Exec = unescape(v)
		case "TryExec":
			d.Try = v
		case "StartupWMClass":
			d.Class = v
		case "NoDisplay", "Hidden":
			d.Hidden = d.Hidden || v == "true"
		case "Terminal":
			d.Terminal = v == "true"
		case "Type":
			d.IsApp = v == "Application"
		case "MimeType":
			web = strings.Contains(";"+v+";", ";x-scheme-handler/https;")
		case "Categories":
			category = strings.Contains(";"+v+";", ";WebBrowser;")
		}
	}
	d.Web = web && category
	return d
}

// nameApp finds the .desktop file of a running app and gathers every name it goes by.
func nameApp(all []desktopFile, pid int, exe, flatpak, said, instance, class string) App {
	out := App{PID: pid, Exe: firstOf(flatpak, exe, strings.ToLower(class)), Name: firstOf(class, flatpak, exe)}
	for _, test := range []func(desktopFile) bool{
		func(f desktopFile) bool { return said != "" && strings.EqualFold(f.ID, said) },
		func(f desktopFile) bool { return class != "" && strings.EqualFold(f.Class, class) },
		func(f desktopFile) bool { return flatpak != "" && f.ID == flatpak },
		func(f desktopFile) bool { return class != "" && strings.EqualFold(f.ID, class) },
		func(f desktopFile) bool { return instance != "" && strings.EqualFold(f.ID, instance) },
		func(f desktopFile) bool { return exe != "" && f.ID == exe },
		func(f desktopFile) bool {
			c := commandOf(f.Exec, "")
			return len(c) > 0 && exe != "" && strings.EqualFold(filepath.Base(c[0]), exe)
		},
	} {
		if i := slices.IndexFunc(all, test); i >= 0 {
			out.Exe, out.Name = all[i].ID, all[i].Name
			break
		}
	}
	for _, n := range []string{exe, flatpak, said, strings.ToLower(instance), strings.ToLower(class)} {
		if n != "" && n != out.Exe && !slices.Contains(out.Also, n) {
			out.Also = append(out.Also, n)
		}
	}
	return out
}

func unescape(s string) string {
	return strings.NewReplacer(`\\`, `\`, `\s`, " ", `\n`, "\n", `\t`, "\t", `\r`, "\r").Replace(s)
}

// desktopID leaves out what a package system adds: a snap's file is called "firefox_firefox.desktop", and
// the safety lists know the app as "firefox".
func desktopID(path string) string {
	id := strings.ToLower(strings.TrimSuffix(filepath.Base(path), ".desktop"))
	if strings.Contains(path, "/snapd/") {
		if _, app, ok := strings.Cut(id, "_"); ok {
			id = app
		}
	}
	return id
}

// commandOf takes the Exec line apart into a program and its arguments, by the specification's own rules for
// quoting. No shell ever reads it. The place for a web address or a file is filled with url, or left out.
func commandOf(exec, url string) []string {
	var out []string
	var cur strings.Builder
	quoted, any := false, false
	put := func() {
		if any {
			out = append(out, cur.String())
		}
		cur.Reset()
		any = false
	}
	r := []rune(exec)
	filled := false
	for i := 0; i < len(r); i++ {
		c := r[i]
		switch {
		case c == '"':
			quoted, any = !quoted, true
		case c == '\\' && quoted && i+1 < len(r):
			i++
			cur.WriteRune(r[i])
		case !quoted && (c == ' ' || c == '\t'):
			put()
		case c == '%' && i+1 < len(r):
			i++
			switch r[i] {
			case '%':
				cur.WriteRune('%')
				any = true
			case 'u', 'U', 'f', 'F':
				if url != "" && !filled {
					cur.WriteString(url)
					any, filled = true, true
				}
			}
		default:
			cur.WriteRune(c)
			any = true
		}
	}
	put()
	if quoted || len(out) == 0 {
		return nil
	}
	if url != "" && !filled {
		out = append(out, url)
	}
	return out
}

// defaultFor finds the app for a kind of thing in a mimeapps.list.
func defaultFor(kind, list string) string {
	in := false
	for _, line := range strings.Split(breaks(list), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			in = line == "[Default Applications]"
			continue
		}
		if k, v, ok := strings.Cut(line, "="); in && ok && strings.TrimSpace(k) == kind {
			first, _, _ := strings.Cut(strings.TrimSpace(v), ";")
			return desktopID(first)
		}
	}
	return ""
}

// cleanEnv is the environment for an app that Bungee starts. Bungee itself may run from an AppImage, which
// points the loader at libraries of its own; another app started with those can fail in odd ways.
func cleanEnv(env []string) []string {
	dir := ""
	for _, e := range env {
		if v, ok := strings.CutPrefix(e, "APPDIR="); ok {
			dir = v
		}
	}
	var out []string
	for _, e := range env {
		k, v, _ := strings.Cut(e, "=")
		if k == "APPDIR" || k == "APPIMAGE" || k == "ARGV0" || k == "OWD" || strings.HasPrefix(k, "ELECTRON_") || strings.HasPrefix(k, "CHROME_") {
			continue
		}
		if dir != "" && strings.Contains(v, dir) {
			var keep []string
			for _, p := range strings.Split(v, ":") {
				if p != "" && !strings.HasPrefix(p, dir) {
					keep = append(keep, p)
				}
			}
			if len(keep) == 0 {
				continue
			}
			e = k + "=" + strings.Join(keep, ":")
		}
		out = append(out, e)
	}
	return out
}
