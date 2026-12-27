package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
)

// repository is what one side has of a folder in Git. The files themselves are
// already the same on both sides when it is used.
type repository struct {
	// Present tells that the folder is a repository there.
	Present bool `json:"present"`
	// Busy tells that a merge or a rebase waits for its end.
	Busy bool `json:"busy,omitempty"`
	// Head is the branch in use, and Detached the commit when there is none.
	Head     string `json:"head,omitempty"`
	Detached string `json:"detached,omitempty"`
	// Refs maps branches and tags to their objects.
	Refs map[string]string `json:"refs,omitempty"`
	// Shallow lists the commits whose parents were never downloaded. This and what
	// follows is only known in an offer.
	Shallow []string `json:"shallow,omitempty"`
	// Settings are what a new repository starts with, in order. They hold no credential.
	Settings [][2]string `json:"settings,omitempty"`
	// Deleted lists the files of the branch in use that do not exist there.
	Deleted []string `json:"deleted,omitempty"`
}

var (
	objectPattern  = regexp.MustCompile(`^[0-9a-f]{40}([0-9a-f]{24})?$`)
	refPattern     = regexp.MustCompile(`^refs/(heads|tags)/[^\s]+$`)
	settingPattern = regexp.MustCompile(settings)
)

// settings are who commits, where the project comes from, and how the files of
// this computer differ from the ones of a commit.
const settings = `^(user\.(name|email)|remote\..+\.(url|fetch)|branch\..+\.(remote|merge)|core\.(autocrlf|eol|filemode|symlinks))$`

// quiet turns off what a repository can make Git run. Since Git 2.54 its settings
// can hold hooks too, and since 2.55 the name of an event turns those off.
var quiet = []string{
	"-c", "core.hooksPath=" + os.DevNull, "-c", "hook.reference-transaction.enabled=false", "-c", "hook.post-index-change.enabled=false",
	"-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false",
}

// git runs one command in a repository. Its hooks, other machines and questions
// to the person have no place in a copy.
func git(ctx context.Context, directory string, in io.Reader, out io.Writer, args ...string) error {
	program, err := gitProgram(ctx)
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, program, slices.Concat(quiet, args)...) // #nosec G204 -- fixed program; every argument is chosen by this file.
	cmd.Dir = directory
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_NO_LAZY_FETCH=1", "GIT_ALLOW_PROTOCOL=none", "LC_ALL=C", "GIT_CEILING_DIRECTORIES="+filepath.Dir(directory))
	var problem bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = in, out, &problem
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("git %s: %w: %s", args[0], err, strings.TrimSpace(problem.String()))
	}
	return nil
}

func gitText(ctx context.Context, directory string, args ...string) (string, error) {
	var out bytes.Buffer
	err := git(ctx, directory, nil, &out, args...)
	return strings.TrimSpace(out.String()), err
}

func gitList(ctx context.Context, directory string, args ...string) ([]string, error) {
	var out bytes.Buffer
	err := git(ctx, directory, nil, &out, args...)
	return strings.FieldsFunc(out.String(), func(r rune) bool { return r == 0 }), err
}

var (
	errNoGit = errors.New("Git is not installed")
	// tools is the Git of the developer tools of macOS, once they were there.
	tools atomic.Pointer[string]
)

func gitProgram(ctx context.Context) (string, error) {
	program, err := exec.LookPath("git")
	if err != nil {
		return "", errNoGit
	}
	if runtime.GOOS != "darwin" || program != "/usr/bin/git" {
		return program, nil
	}
	if known := tools.Load(); known != nil {
		if _, err := os.Stat(*known); err == nil {
			return *known, nil
		}
	}
	// This program looks for the real one each time, which takes longer than most
	// commands. Without the developer tools it only opens a window that offers them.
	folder, err := exec.CommandContext(ctx, "xcode-select", "-p").Output()
	if err != nil {
		return "", errNoGit
	}
	found := filepath.Join(strings.TrimSpace(string(folder)), "usr", "bin", "git")
	if _, err := os.Stat(found); err != nil {
		return program, nil
	}
	tools.Store(&found)
	return found, nil
}

// inspect reads which commits and branches a folder has.
func inspect(ctx context.Context, directory string) (repository, error) {
	var out repository
	info, err := os.Lstat(filepath.Join(directory, ".git"))
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	folder, err := historyOf(ctx, directory, info)
	if err != nil {
		return out, err
	}
	out.Present = true
	for _, mark := range []string{"MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"} {
		if _, err := os.Lstat(filepath.Join(folder, mark)); err == nil {
			out.Busy = true
		}
	}
	if out.Head, err = gitText(ctx, directory, "symbolic-ref", "-q", "HEAD"); err != nil {
		out.Head = ""
		if out.Detached, err = gitText(ctx, directory, "rev-parse", "--verify", "HEAD^{commit}"); err != nil {
			return out, err
		}
	}
	refs, err := gitText(ctx, directory, "for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/tags")
	if err != nil {
		return out, err
	}
	out.Refs = map[string]string{}
	for line := range strings.Lines(refs) {
		if object, name, ok := strings.Cut(strings.TrimSpace(line), " "); ok {
			out.Refs[name] = object
		}
	}
	return out, nil
}

// historyOf finds where Git keeps the history of a folder. When the one of the
// folder is not valid, Git takes another: the one around it, or the folder itself
// when its files, which the other side can write, look like a history.
func historyOf(ctx context.Context, directory string, own os.FileInfo) (string, error) {
	if !named(directory, ".git") {
		return "", errors.New("the history has another name")
	}
	folder, err := gitText(ctx, directory, "rev-parse", "--absolute-git-dir")
	if err != nil || !own.IsDir() {
		return folder, err
	}
	if used, err := os.Stat(folder); err != nil || !os.SameFile(own, used) {
		return "", errors.New("the history is not valid")
	}
	return folder, nil
}

// offer adds to a repository what the other side needs to follow it.
func offer(ctx context.Context, directory string) (repository, error) {
	out, err := inspect(ctx, directory)
	if err != nil || !out.Present {
		return out, err
	}
	shallow, err := gitText(ctx, directory, "rev-parse", "--path-format=absolute", "--git-path", "shallow")
	if err != nil {
		return out, err
	}
	if data, err := os.ReadFile(shallow); err == nil { // #nosec G304 -- named by Git inside the project.
		out.Shallow = strings.Fields(string(data))
	}
	if out.Deleted, err = gitList(ctx, directory, "ls-files", "-d", "-z"); err != nil {
		return out, err
	}
	// It fails when there is none.
	values, _ := gitList(ctx, directory, "config", "-z", "--get-regexp", settings)
	for _, entry := range values {
		name, value, _ := strings.Cut(entry, "\n")
		out.Settings = append(out.Settings, [2]string{name, withoutCredential(value)})
	}
	return out, nil
}

// withoutCredential removes a user and a password from an address.
func withoutCredential(value string) string {
	if at, err := url.Parse(value); err == nil && at.User != nil && (at.Scheme == "http" || at.Scheme == "https") {
		at.User = nil
		return at.String()
	}
	return value
}

// sum is the same on both sides when nothing has to travel.
func (r repository) sum() string {
	if !r.Present {
		return ""
	}
	hash := sha256.New()
	_, _ = fmt.Fprintln(hash, r.Head, r.Detached)
	for _, name := range slices.Sorted(maps.Keys(r.Refs)) {
		_, _ = fmt.Fprintln(hash, r.Refs[name], name)
	}
	return hex.EncodeToString(hash.Sum(nil))
}

// objects lists where the history of a side starts.
func (r repository) objects() []string {
	out := slices.Collect(maps.Values(r.Refs))
	if r.Detached != "" {
		out = append(out, r.Detached)
	}
	slices.Sort(out)
	return slices.Compact(out)
}

func (r repository) current() string {
	if r.Head == "" {
		return r.Detached
	}
	return r.Refs[r.Head]
}

// check refuses names that Git could read as something else.
func (r repository) check() error {
	for name, object := range r.Refs {
		if !refPattern.MatchString(name) || !objectPattern.MatchString(object) {
			return errors.New("a reference is not valid")
		}
	}
	for _, object := range r.Shallow {
		if !objectPattern.MatchString(object) {
			return errors.New("a limit of the history is not valid")
		}
	}
	for _, one := range r.Settings {
		if !settingPattern.MatchString(one[0]) {
			return errors.New("a setting is not valid")
		}
	}
	if (r.Head == "") == (r.Detached == "") || r.Head != "" && !strings.HasPrefix(r.Head, "refs/heads/") || r.Detached != "" && !objectPattern.MatchString(r.Detached) {
		return errors.New("the current branch is not valid")
	}
	return nil
}

// give writes the objects of an offer that the other side does not have, or nothing.
func give(ctx context.Context, directory string, own repository, has []string, out io.Writer) error {
	revisions := own.objects()
	if len(revisions) == 0 {
		return nil
	}
	has = slices.DeleteFunc(slices.Clone(has), func(object string) bool { return !objectPattern.MatchString(object) })
	var known bytes.Buffer
	if err := git(ctx, directory, strings.NewReader(strings.Join(has, "\n")+"\n"), &known, "cat-file", "--batch-check=%(objectname) %(objecttype)"); err != nil {
		return err
	}
	for line := range strings.Lines(known.String()) {
		if object, kind, _ := strings.Cut(strings.TrimSpace(line), " "); kind != "missing" && objectPattern.MatchString(object) {
			revisions = append(revisions, "^"+object)
		}
	}
	in := strings.Join(revisions, "\n") + "\n"
	return git(ctx, directory, strings.NewReader(in), out, "pack-objects", "--revs", "--thin", "--stdout", "--delta-base-offset", "-q")
}

// take brings a folder to what the other side has in Git. The common state is
// what both had the last time: whatever did not change here since then follows
// the other side. When both changed, each version keeps a branch.
func take(ctx context.Context, directory string, from repository, common map[string]string, objects io.Reader, side string) error {
	if err := from.check(); err != nil {
		return err
	}
	before, err := inspect(ctx, directory)
	if err != nil {
		return err
	}
	if before.Busy {
		return errors.New("a merge is waiting on this side")
	}
	if len(from.objects()) == 0 && len(before.objects()) > 0 {
		// A first copy that was interrupted leaves this, and it says nothing about branches.
		return nil
	}
	if !before.Present {
		if err := begin(ctx, directory, from); err != nil {
			return err
		}
	}
	if len(from.objects()) > 0 {
		if err := git(ctx, directory, objects, io.Discard, "index-pack", "--stdin", "--fix-thin"); err != nil {
			return err
		}
	}
	elsewhere, err := usedElsewhere(ctx, directory)
	if err != nil {
		return err
	}
	head, detached := from.Head, from.Detached
	contains := func(newer, older string) bool {
		return git(ctx, directory, nil, nil, "merge-base", "--is-ancestor", older, newer) == nil
	}
	var changes strings.Builder
	for _, name := range slices.Sorted(maps.Keys(from.Refs)) {
		object, own, tag := from.Refs[name], before.Refs[name], strings.HasPrefix(name, "refs/tags/")
		free := !slices.Contains(elsewhere, name)
		switch {
		case own == object:
		case own == "":
			fmt.Fprintf(&changes, "create %s %s\n", name, object)
		case free && own == common[name], free && !tag && contains(object, own):
			fmt.Fprintf(&changes, "update %s %s %s\n", name, object, own)
		case tag || contains(own, object):
		default:
			other := name + "-" + side
			for i := 2; before.Refs[other] != "" && !contains(object, before.Refs[other]) || from.Refs[other] != ""; i++ {
				if before.Refs[other] == object {
					break
				}
				other = fmt.Sprintf("%s-%s-%d", name, side, i)
			}
			if before.Refs[other] != object {
				fmt.Fprintf(&changes, "update %s %s\n", other, object)
			}
			if name == head {
				head = other
			}
		}
	}
	for name, object := range common {
		if from.Refs[name] != "" || before.Refs[name] != object || slices.Contains(elsewhere, name) || name == before.Head || !refPattern.MatchString(name) {
			continue
		}
		// A deleted branch goes away here too, unless its commits have no other name.
		if others, err := gitText(ctx, directory, "for-each-ref", "--format=%(refname)", "--contains", object); err == nil && others != name {
			fmt.Fprintf(&changes, "delete %s %s\n", name, object)
		}
	}
	if changes.Len() > 0 {
		if err := git(ctx, directory, strings.NewReader(changes.String()), nil, "update-ref", "-m", "verboo: copy from the "+side, "--stdin"); err != nil {
			return err
		}
	}
	if slices.Contains(elsewhere, head) {
		// Git keeps a branch in a single folder.
		if detached, err = gitText(ctx, directory, "rev-parse", "--verify", head+"^{commit}"); err != nil {
			return err
		}
		head = ""
	}
	return follow(ctx, directory, before, from.Deleted, head, detached)
}

func begin(ctx context.Context, directory string, from repository) error {
	if err := git(ctx, directory, nil, nil, "init", "-q"); err != nil {
		return err
	}
	for _, one := range from.Settings {
		action := "--add"
		if strings.HasPrefix(one[0], "core.") {
			action = "--replace-all"
		}
		if err := git(ctx, directory, nil, nil, "config", "--local", action, one[0], one[1]); err != nil {
			return err
		}
	}
	if len(from.Shallow) == 0 {
		return nil
	}
	return os.WriteFile(filepath.Join(directory, ".git", "shallow"), []byte(strings.Join(from.Shallow, "\n")+"\n"), 0o600)
}

// usedElsewhere lists the branches that other folders of the same repository use.
func usedElsewhere(ctx context.Context, directory string) ([]string, error) {
	// It fails when no branch is in use.
	own, _ := gitText(ctx, directory, "symbolic-ref", "-q", "HEAD")
	lines, err := gitList(ctx, directory, "worktree", "list", "--porcelain", "-z")
	var out []string
	for _, line := range lines {
		if name, ok := strings.CutPrefix(line, "branch "); ok && name != own {
			out = append(out, name)
		}
	}
	return out, err
}

// follow makes Git use the same branch as the other side without touching any
// file, because the files already are the ones of that branch.
func follow(ctx context.Context, directory string, before repository, deleted []string, head, detached string) error {
	var err error
	if head != "" {
		err = git(ctx, directory, nil, nil, "symbolic-ref", "HEAD", head)
	} else {
		err = git(ctx, directory, nil, nil, "update-ref", "--no-deref", "HEAD", detached)
	}
	if err != nil {
		return err
	}
	after, err := inspect(ctx, directory)
	if err != nil {
		return err
	}
	if after.current() == "" {
		return nil
	}
	if after.current() != before.current() {
		if err := git(ctx, directory, nil, nil, "read-tree", "--reset", "HEAD"); err != nil {
			return err
		}
	}
	missing, err := gitList(ctx, directory, "ls-files", "-d", "-z")
	if err != nil {
		return err
	}
	// Files that exist there and are not copied, such as keys, are not deletions to commit.
	gone := make(map[string]bool, len(deleted))
	for _, path := range deleted {
		gone[path] = true
	}
	missing = slices.DeleteFunc(missing, func(path string) bool { return gone[path] })
	if len(missing) == 0 {
		return nil
	}
	return git(ctx, directory, strings.NewReader(strings.Join(missing, "\x00")+"\x00"), nil, "update-index", "-z", "--skip-worktree", "--stdin")
}

// common is what both sides had after the last exchange. Without it, or with the
// one of another place, commits are only added.
type common struct {
	Server    string            `json:"server"`
	Directory string            `json:"directory"`
	Refs      map[string]string `json:"refs"`
}

// commonPath gives each repository of a project a file. A folder can have a name
// that no file can.
func commonPath(data, project, folder string) string {
	if folder == "." {
		return filepath.Join(data, "git", project+".json")
	}
	hash := sha256.Sum256([]byte(folder))
	return filepath.Join(data, "git", project, hex.EncodeToString(hash[:])+".json")
}

func readCommon(path, server, directory string) map[string]string {
	var out common
	data, err := os.ReadFile(path) // #nosec G304 -- file of this program.
	if err != nil || json.Unmarshal(data, &out) != nil || out.Server != server || out.Directory != directory {
		return nil
	}
	return out.Refs
}

func writeCommon(path string, value common) error {
	data, err := json.Marshal(value)
	if err := errors.Join(err, os.MkdirAll(filepath.Dir(path), 0o700)); err != nil {
		return err
	}
	return errors.Join(os.WriteFile(path+".new", data, 0o600), os.Rename(path+".new", path))
}

// parts carries a flow of unknown length inside a stream that stays open.
type parts struct{ w io.Writer }

func (p parts) Write(data []byte) (int, error) {
	if len(data) == 0 {
		return 0, nil
	}
	if err := binary.Write(p.w, binary.BigEndian, uint32(len(data))); err != nil { // #nosec G115 -- writers use small buffers.
		return 0, err
	}
	return p.w.Write(data)
}

func (p parts) end() error { return binary.Write(p.w, binary.BigEndian, uint32(0)) }

type joined struct {
	r    io.Reader
	left uint32
	over bool
}

func (j *joined) Read(data []byte) (int, error) {
	if j.over {
		return 0, io.EOF
	}
	if j.left == 0 {
		if err := binary.Read(j.r, binary.BigEndian, &j.left); err != nil {
			return 0, errors.Join(io.ErrUnexpectedEOF, err)
		}
		if j.left == 0 {
			j.over = true
			return 0, io.EOF
		}
	}
	if uint64(len(data)) > uint64(j.left) {
		data = data[:j.left]
	}
	n, err := j.r.Read(data)
	j.left -= uint32(n) // #nosec G115 -- n is at most left.
	if err == io.EOF {
		err = io.ErrUnexpectedEOF
	}
	return n, err
}
