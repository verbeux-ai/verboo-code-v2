package main

import (
	"bytes"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

var update = flag.Bool("update", false, "write the licenses of the linked modules")

// Every distributed build carries this file, so it names what any of them links.
const notices = "THIRD-PARTY-LICENSES"

func TestNotices(t *testing.T) {
	root, err := exec.Command("go", "env", "GOROOT").Output()
	if err != nil {
		t.Fatal(err)
	}
	modules := map[string]string{"Go standard library": strings.TrimSpace(string(root))}
	for _, system := range []string{"darwin", "linux", "windows"} {
		list := exec.Command("go", "list", "-deps", "-f", "{{.ImportPath}}\t{{with .Module}}{{.Path}} {{.Version}}\t{{.Dir}}{{end}}", ".")
		list.Env = append(os.Environ(), "GOWORK=off", "GOOS="+system, "GOARCH=amd64", "CGO_ENABLED=1")
		out, err := list.Output()
		if err != nil {
			t.Fatal(err)
		}
		for line := range strings.Lines(string(out)) {
			part := strings.Split(strings.TrimRight(line, "\r\n"), "\t")
			if strings.Contains(part[0], "/sspl/") {
				t.Errorf("%s is not under a permissive license", part[0])
			}
			if len(part) == 3 && !strings.HasSuffix(part[1], " ") {
				modules[part[1]] = part[2]
			}
		}
	}
	names := []string{}
	for name := range modules {
		names = append(names, name)
	}
	slices.Sort(names)
	var want bytes.Buffer
	fmt.Fprintln(&want, "verboo-files includes the following modules.")
	for _, name := range names {
		files := []string{}
		for _, pattern := range []string{"LICENSE*", "COPYING*", "NOTICE*"} {
			found, _ := filepath.Glob(filepath.Join(modules[name], pattern))
			files = append(files, found...)
		}
		if len(files) == 0 {
			t.Errorf("%s has no license file", name)
		}
		for _, file := range files {
			text, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			fmt.Fprintf(&want, "\n%s\n%s (%s)\n\n%s\n", strings.Repeat("=", 80), name, filepath.Base(file),
				strings.TrimSpace(strings.ReplaceAll(string(text), "\r\n", "\n")))
		}
	}
	if *update {
		if err := os.WriteFile(notices, want.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	have, err := os.ReadFile(notices)
	if err != nil || !bytes.Equal(bytes.ReplaceAll(have, []byte("\r\n"), []byte("\n")), want.Bytes()) {
		t.Errorf("%s is out of date: run go test -run TestNotices -update .", notices)
	}
}
