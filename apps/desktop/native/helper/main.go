// bungee-helper: Bungee's desktop layer on Windows and Linux.
//
// Started by Bungee with stdin and stdout as pipes. It leaves when stdin closes, so it can never
// outlive the app that started it. It speaks the same messages as the Mac helper (wire.go).
//
//	bungee-helper [--own-pid N]...
//
// Built on any other system, or with -tags fake, the same program runs on a make-believe desktop
// (fake.go), for the tests.

package main

import (
	"fmt"
	"os"
	"os/signal"
	"strconv"
	"syscall"
)

func main() {
	var own []int
	for i := 1; i < len(os.Args); i++ {
		switch os.Args[i] {
		case "--version":
			fmt.Printf("bungee-helper %d\n", helperVersion)
			return
		case "--own-pid":
			if i++; i < len(os.Args) {
				if n, err := strconv.Atoi(os.Args[i]); err == nil {
					own = append(own, n)
				}
			}
		}
	}
	h := newHelper(newDesktop(), os.Stdout, os.Getpid(), own)
	// Told to end from outside, it still lets go of every key and puts back what it changed.
	told := make(chan os.Signal, 1)
	signal.Notify(told, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	go func() {
		<-told
		h.releaseAll()
		h.desk.Stop()
		os.Exit(0)
	}()
	if err := h.run(os.Stdin); err != nil {
		diag("could not start: " + err.Error())
		os.Exit(1)
	}
}
