//go:build fake || (!windows && !linux)

package main

func newDesktop() Desktop {
	d, _ := scene()
	return d
}
