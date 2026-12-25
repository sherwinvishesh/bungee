//go:build !fake

package main

func newDesktop() Desktop { return &desktop{} }
