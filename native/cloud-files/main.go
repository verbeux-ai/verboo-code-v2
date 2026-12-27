// Command verboo-files keeps the files of projects the same on a computer and on
// a customer server. The computer runs `host`, controlled over its standard
// streams, and the server runs `serve` once for each connection.
//
// The synchronization itself is Mutagen's, used as a library. Neither end listens
// on a port: the computer connects through the authenticated service of the server.
package main

import (
	"bufio"
	"fmt"
	"os"

	"github.com/mutagen-io/mutagen/pkg/logging"
)

// protocol changes when the two ends can no longer work together.
const protocol = 1

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: verboo-files host|serve")
		os.Exit(2)
	}
	logger := logging.NewLogger(logging.LevelWarn, os.Stderr)
	var err error
	switch os.Args[1] {
	case "host":
		err = runHost(os.Stdin, os.Stdout, projectsRoot, logger)
	case "serve":
		err = serve(standard{}, projectsRoot, logger)
	default:
		err = fmt.Errorf("unknown mode %q", os.Args[1])
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "verboo-files:", err)
		os.Exit(1)
	}
}

// standard is the program's own input and output as one stream.
type standard struct{}

// input makes reading a line byte by byte cheap.
var input = bufio.NewReader(os.Stdin)

func (standard) Read(p []byte) (int, error)  { return input.Read(p) }
func (standard) Write(p []byte) (int, error) { return os.Stdout.Write(p) }
func (standard) Close() error {
	_ = os.Stdin.Close()
	return os.Stdout.Close()
}
