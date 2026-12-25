package main

import (
	"strconv"
	"strings"
	"unicode/utf16"
)

func itoa(n int) string { return strconv.Itoa(n) }

func units(s string) []uint16 { return utf16.Encode([]rune(s)) }

func unitLen(s string) int { return len(units(s)) }

// breaks writes every line break as one "\n". Windows apps use "\r\n" and "\r" as well.
func breaks(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
}

func same(a, b string) bool { return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b)) }

// splice puts text in place of the units from start to end.
func splice(s string, start, end int, text string) string {
	u := units(s)
	start = min(max(0, start), len(u))
	end = min(max(start, end), len(u))
	out := append(append(append([]uint16{}, u[:start]...), units(text)...), u[end:]...)
	return string(utf16.Decode(out))
}

func firstOf(ss ...string) string {
	for _, s := range ss {
		if t := strings.TrimSpace(s); t != "" {
			return t
		}
	}
	return ""
}

func formatFloat(v float64) string { return strconv.FormatFloat(v, 'f', 6, 64) }

func utf16Decode(u []uint16) []rune { return utf16.Decode(u) }

// commandPath is the program in a command line, as Windows keeps them for the apps that open web addresses.
func commandPath(line string) string {
	line = strings.TrimSpace(line)
	if rest, ok := strings.CutPrefix(line, `"`); ok {
		path, _, _ := strings.Cut(rest, `"`)
		return path
	}
	if i := strings.Index(strings.ToLower(line), ".exe"); i >= 0 {
		return line[:i+4]
	}
	return line
}

// exeName is a program's file name in lower case. The engine's safety lists know apps by it.
func exeName(path string) string {
	return strings.ToLower(path[strings.LastIndexAny(path, `\/`)+1:])
}

// guid is how Windows names an interface.
type guid struct {
	a    uint32
	b, c uint16
	d    [8]byte
}
