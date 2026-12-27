package main

import (
	"bufio"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/mutagen-io/mutagen/pkg/synchronization/core/ignore"
	"github.com/mutagen-io/mutagen/pkg/synchronization/core/ignore/mutagen"
)

// never are folders whose content each machine produces by itself, usually for
// its own system, so a copy would be wrong on the other side.
var never = []string{
	"node_modules/", ".venv/", "venv/", "__pycache__/", ".next/", ".nuxt/", ".svelte-kit/", ".turbo/", ".gradle/", ".terraform/",
	".git", ".DS_Store", "Thumbs.db", "desktop.ini", "*.swp", "*~",
}

// history is every name under which a disk may find the folder that Git trusts:
// some ignore case, Windows also dots and spaces at the end, and has short names,
// and the older format of macOS also hidden characters. What is there can run
// programs, so it never comes from the other side.
var history = []string{
	".[gG][iI][tT]", ".[gG][iI][tT][. :]*", "[gG][iI][tT]~[0-9]*",
	".*" + hidden + "*", hidden + "*.*[gG]*[iI]*[tT]*",
}

const hidden = "[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]"

// secrets hold keys and passwords. They stay on their machine until the person
// allows them for a project.
var secrets = []string{
	".env", ".env.*", "!.env.example", "!.env.sample", "!.env.template", ".dev.vars", ".netrc",
	"*.pem", "*.p12", "*.pfx", "id_rsa", "id_ecdsa", "id_ed25519",
}

// ignores lists what is not synchronized in a project: what Git ignores there,
// and what never belongs on another machine. The last rule about a file wins. The
// ones of a project can also be written on the other side, so they cannot release
// a secret or a history.
func ignores(root string, withSecrets bool) ([]string, error) {
	out := slices.Clone(never)
	var found []string
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			// A folder this account cannot read is reported by the synchronization itself.
			return fs.SkipDir
		}
		if entry.IsDir() {
			if path != root && (entry.Name() == ".git" || slices.Contains(never, entry.Name()+"/")) {
				return fs.SkipDir
			}
			return nil
		}
		if entry.Name() == ".gitignore" && entry.Type().IsRegular() {
			found = append(found, path)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	// Outer files first: an inner one has the last word on its folder.
	slices.SortStableFunc(found, func(a, b string) int {
		return strings.Count(a, string(filepath.Separator)) - strings.Count(b, string(filepath.Separator))
	})
	for _, path := range found {
		folder, err := filepath.Rel(root, filepath.Dir(path))
		if err != nil {
			return nil, err
		}
		lines, err := translate(path, filepath.ToSlash(folder))
		if err != nil {
			return nil, err
		}
		out = append(out, lines...)
	}
	if withSecrets {
		// They are usually ignored by Git too, and the person asked for them.
		out = append(out, "!.env", "!.env.*", "!.dev.vars")
	} else {
		out = append(out, secrets...)
	}
	return append(out, history...), nil
}

// secretFiles lists what stays behind until the person decides.
func secretFiles(root string) ([]string, error) {
	if err := allowed(root); err != nil {
		return nil, err
	}
	rules, err := mutagen.NewIgnorer(secrets)
	if err != nil {
		return nil, err
	}
	var out []string
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() && path != root && (entry.Name() == ".git" || slices.Contains(never, entry.Name()+"/")) {
			return fs.SkipDir
		}
		name, err := filepath.Rel(root, path)
		if err != nil || entry.IsDir() {
			return err
		}
		if status, _ := rules.Ignore(filepath.ToSlash(name), false); status == ignore.IgnoreStatusIgnored {
			if out = append(out, filepath.ToSlash(name)); len(out) == maxListed {
				return fs.SkipAll
			}
		}
		return nil
	})
	return out, err
}

// translate rewrites one .gitignore for the root of the project.
func translate(path, folder string) ([]string, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	var out []string
	lines := bufio.NewScanner(file)
	for lines.Scan() {
		line := strings.TrimSuffix(lines.Text(), "\r")
		if !strings.HasSuffix(line, `\ `) {
			line = strings.TrimRight(line, " \t")
		}
		if line == "" || line[0] == '#' {
			continue
		}
		negated := line[0] == '!'
		if negated {
			line = line[1:]
		}
		line = strings.TrimPrefix(line, `\`)
		body := strings.TrimSuffix(line, "/")
		if strings.Trim(body, "/") == "" {
			continue
		}
		if folder != "." {
			// A pattern without a slash applies at any depth below its own folder.
			if strings.Contains(body, "/") {
				line = "/" + folder + "/" + strings.TrimPrefix(line, "/")
			} else {
				line = "/" + folder + "/**/" + line
			}
		}
		if negated {
			line = "!" + line
		}
		if valid(line) {
			out = append(out, line)
		}
	}
	return out, lines.Err()
}
