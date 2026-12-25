//go:build onmac

package main

import "net"

// On a Mac the test's X server listens on a port of this computer only.
func init() {
	dialServer = func(number string) (net.Conn, error) { return net.Dial("tcp", "127.0.0.1:60"+number) }
}
