package main

import (
	"encoding/json"
	"errors"
	"io"
)

// request opens each stream between the two ends.
type request struct {
	Protocol int    `json:"protocol"`
	Do       string `json:"do"`
	// Directory is where the project lives on the server.
	Directory string `json:"directory"`
	// Identity tells the project from any other that has the same name.
	Identity string `json:"identity"`
	// Paths are relative to the directory.
	Paths []string `json:"paths,omitempty"`
	// Has lists Git objects of the computer, Git is what it has, and Common what both had.
	Has    []string          `json:"has,omitempty"`
	Git    *repository       `json:"git,omitempty"`
	Common map[string]string `json:"common,omitempty"`
}

type response struct {
	Error string `json:"error,omitempty"`
	// Fresh tells that the server had nothing of this project.
	Fresh bool `json:"fresh,omitempty"`
	// Copies are the new names of what was kept beside another version.
	Copies []string    `json:"copies,omitempty"`
	Git    *repository `json:"git,omitempty"`
}

const (
	errTaken       = "taken"
	errUnclaimed   = "unclaimed"
	errUnsupported = "unsupported"
	errInvalid     = "invalid"
	errFailed      = "failed"
	maxLine        = 16 << 20
)

func writeLine(w io.Writer, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = w.Write(append(raw, '\n'))
	return err
}

// readLine reads no further than the line, because what follows belongs to another protocol.
func readLine(r io.Reader, value any) error {
	var line []byte
	one := make([]byte, 1)
	for {
		if _, err := io.ReadFull(r, one); err != nil {
			return err
		}
		if one[0] == '\n' {
			return json.Unmarshal(line, value)
		}
		if line = append(line, one[0]); len(line) > maxLine {
			return errors.New("line too long")
		}
	}
}
