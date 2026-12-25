//go:build !windows

package main

func newDesktop() Desktop {
	d, _ := scene()
	return d
}
