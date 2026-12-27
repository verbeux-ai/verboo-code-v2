package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"

	"github.com/mutagen-io/mutagen/pkg/synchronization/core/ignore"
	"github.com/mutagen-io/mutagen/pkg/synchronization/core/ignore/mutagen"
)

const (
	// Folders and repositories read at once, the latter by one short program after the other.
	inspections = 8
	// Repositories that travel at once, each in a stream of its own.
	exchanges = 4
)

// summary is enough to know whether a repository has to travel.
type summary struct {
	// Sum is empty when the folder is there without a repository.
	Sum  string `json:"sum,omitempty"`
	Busy bool   `json:"busy,omitempty"`
	// Problem tells why the repository could not be read.
	Problem string `json:"problem,omitempty"`

	own repository
}

// repositories lists the folders of a project that are repositories, "." being
// the project itself. A linked worktree or a submodule keeps its history in
// another folder, so it only counts when it is the whole project.
func repositories(root string) []string {
	var (
		out  []string
		mu   sync.Mutex
		open sync.WaitGroup
	)
	free := make(chan struct{}, inspections)
	var visit func(string)
	visit = func(folder string) {
		// One that this account cannot read is reported by the synchronization itself.
		entries, _ := os.ReadDir(filepath.Join(root, filepath.FromSlash(folder)))
		for _, entry := range entries {
			name := entry.Name()
			if name == ".git" && (entry.IsDir() || folder == ".") {
				mu.Lock()
				out = append(out, folder)
				mu.Unlock()
			}
			if !entry.IsDir() || name == ".git" || slices.Contains(never, name+"/") {
				continue
			}
			inner := path.Join(folder, name)
			select {
			case free <- struct{}{}:
				open.Go(func() {
					defer func() { <-free }()
					visit(inner)
				})
			default:
				visit(inner)
			}
		}
	}
	visit(".")
	open.Wait()
	return out
}

// locate finds a folder that the other side named. It has to exist, because only
// the synchronization creates folders, and to keep its history by itself.
func locate(root, folder string) (string, error) {
	local := filepath.FromSlash(folder)
	if path.Clean(filepath.ToSlash(local)) != folder {
		return "", errors.New("the folder is not valid")
	}
	// This looks at every parent, and the folder is the first one.
	if err := within(root, filepath.Join(local, ".git")); err != nil {
		return "", err
	}
	directory := filepath.Join(root, local)
	info, err := os.Lstat(filepath.Join(directory, ".git"))
	if folder != "." && err == nil && !info.IsDir() {
		return "", errors.New("the history is in another folder")
	}
	return directory, nil
}

// synchronized tells that the files of a located folder travel, so its commits can
// follow them.
func synchronized(root, folder string, rules ignore.Ignorer) bool {
	for at := folder; at != "."; at = path.Dir(at) {
		// The rules know the exact name only.
		if !named(filepath.Join(root, filepath.FromSlash(path.Dir(at))), path.Base(at)) {
			return false
		}
		if status, _ := rules.Ignore(at, true); status == ignore.IgnoreStatusIgnored {
			return false
		}
	}
	return true
}

// named tells that a folder has something with exactly this name. A disk that
// ignores case finds it under others too.
func named(directory, name string) bool {
	entries, err := os.ReadDir(directory)
	return err == nil && slices.ContainsFunc(entries, func(entry fs.DirEntry) bool { return entry.Name() == name })
}

// summarize reads the repositories in some folders of a project. It leaves out the
// folders that cannot have one here.
func summarize(ctx context.Context, root string, folders []string) map[string]summary {
	out := map[string]summary{}
	var mu sync.Mutex
	_ = each(folders, inspections, func(folder string) error {
		directory, err := locate(root, folder)
		if err != nil {
			return nil
		}
		var one summary
		if one.own, err = inspect(ctx, directory); err != nil {
			one.Problem = err.Error()
		} else {
			one.Sum, one.Busy = one.own.sum(), one.own.Busy
		}
		mu.Lock()
		defer mu.Unlock()
		out[folder] = one
		return nil
	})
	return out
}

// each does the same for every folder, a few at once, and joins what failed.
func each(folders []string, atOnce int, do func(string) error) error {
	problems := make([]error, len(folders))
	free := make(chan struct{}, atOnce)
	var open sync.WaitGroup
	for i, folder := range folders {
		free <- struct{}{}
		open.Go(func() {
			defer func() { <-free }()
			if err := do(folder); err != nil {
				problems[i] = fmt.Errorf("%q: %w", folder, err)
			}
		})
	}
	open.Wait()
	return errors.Join(problems...)
}

// pair is a project in its two places.
type pair struct {
	*host
	project, root, server, directory string
	fromServer                       bool
}

// git gives the commits of one side to the other, in every repository of the
// project. The files are the same already.
func (h *host) git(ctx context.Context, c command) error {
	state, err := h.state(ctx, c.Project)
	if err != nil {
		return err
	}
	if state == nil || c.From != "computer" && c.From != "server" {
		return failure(errInvalid)
	}
	if _, err := gitProgram(ctx); errors.Is(err, errNoGit) {
		return nil
	}
	rules, err := mutagen.NewIgnorer(state.Session.Configuration.Ignores)
	if err != nil {
		return err
	}
	p := pair{h, c.Project, state.Session.Alpha.Path, state.Session.Beta.Host, state.Session.Beta.Path, c.From == "server"}
	here, there, err := p.look(ctx, ignore.IgnoreVCS(rules))
	if err != nil {
		return err
	}
	from, to := here, there
	if p.fromServer {
		from, to = there, here
	}
	var gone atomic.Bool
	return each(slices.Sorted(maps.Keys(from)), exchanges, func(folder string) error {
		// Half a merge has files that belong to no commit, so it waits for its end.
		if one := from[folder]; one.Busy || one.Sum == "" && one.Problem == "" {
			return nil
		}
		if _, ok := to[folder]; !ok || gone.Load() {
			return nil
		}
		err := p.level(ctx, folder, here[folder], there[folder])
		if errors.Is(err, failure(errUnreachable)) {
			gone.Store(true)
		}
		return err
	})
}

// look reads both sides of the repositories that exist on the one being left. The
// server is asked once, and what it names has to be a synchronized folder here.
func (p pair) look(ctx context.Context, rules ignore.Ignorer) (here, there map[string]summary, err error) {
	foreign := func(folder string) bool {
		_, err := locate(p.root, folder)
		return err != nil || !synchronized(p.root, folder, rules)
	}
	if !p.fromServer {
		here = summarize(ctx, p.root, slices.DeleteFunc(repositories(p.root), foreign))
		if len(here) > 0 {
			there, err = p.summaries(ctx, slices.Sorted(maps.Keys(here)))
		}
		return here, there, err
	}
	if there, err = p.summaries(ctx, nil); err != nil {
		return nil, nil, err
	}
	maps.DeleteFunc(there, func(folder string, _ summary) bool { return foreign(folder) })
	return summarize(ctx, p.root, slices.Collect(maps.Keys(there))), there, nil
}

// summaries asks for some folders of the server, or for every repository there.
func (p pair) summaries(ctx context.Context, folders []string) (out map[string]summary, err error) {
	err = p.talk(ctx, request{Do: "git-state", Paths: folders}, func(stream io.ReadWriter) error {
		answer, err := hear(stream)
		out = answer.Repositories
		return err
	})
	return out, err
}

// level makes one repository the same on both sides and remembers what they have.
func (p pair) level(ctx context.Context, folder string, here, there summary) error {
	if here.Problem != "" || there.Problem != "" {
		return fmt.Errorf("computer: %q, server: %q", here.Problem, there.Problem)
	}
	file, refs := commonPath(p.data, p.project, folder), here.own.Refs
	if here.Sum != there.Sum {
		var err error
		known := readCommon(file, p.server, p.directory)
		if p.fromServer {
			refs, err = p.fetch(ctx, folder, here.own, known)
		} else {
			refs, err = p.push(ctx, folder, known)
		}
		if err != nil {
			return err
		}
	}
	return writeCommon(file, common{Server: p.server, Directory: p.directory, Refs: refs})
}

func (p pair) fetch(ctx context.Context, folder string, own repository, known map[string]string) (refs map[string]string, err error) {
	directory, err := locate(p.root, folder)
	if err != nil {
		return nil, err
	}
	err = p.talk(ctx, request{Do: "git-give", Folder: folder, Has: own.objects()}, func(stream io.ReadWriter) error {
		from, err := hearRepository(stream)
		if err != nil {
			return err
		}
		refs = from.Refs
		return take(ctx, directory, from, known, &joined{r: stream}, "server")
	})
	return refs, err
}

func (p pair) push(ctx context.Context, folder string, known map[string]string) (map[string]string, error) {
	directory, err := locate(p.root, folder)
	if err != nil {
		return nil, err
	}
	from, err := offer(ctx, directory)
	if err != nil {
		return nil, err
	}
	return from.Refs, p.talk(ctx, request{Do: "git-take", Folder: folder, Git: &from, Common: known}, func(stream io.ReadWriter) error {
		to, err := hearRepository(stream)
		if err != nil {
			return err
		}
		out := parts{stream}
		if err := errors.Join(give(ctx, directory, from, to.objects(), out), out.end()); err != nil {
			return err
		}
		_, err = hear(stream)
		return err
	})
}

// talk opens a stream about the project, once the server accepted what is asked.
func (p pair) talk(ctx context.Context, ask request, about func(io.ReadWriter) error) error {
	ask.Directory, ask.Identity = p.directory, p.project
	stream, answer, err := p.servers.open(ctx, p.server, ask)
	if err != nil {
		return err
	}
	defer func() { _ = stream.Close() }()
	defer context.AfterFunc(ctx, func() { _ = stream.Close() })()
	if answer.Error != "" {
		return refused(answer)
	}
	return about(stream)
}

// hear waits for the next answer of a server that accepted a request.
func hear(stream io.Reader) (response, error) {
	var out response
	if err := readLine(stream, &out); err != nil {
		return out, errors.Join(failure(errUnreachable), err)
	}
	if out.Error != "" {
		return out, refused(out)
	}
	return out, nil
}

func hearRepository(stream io.Reader) (repository, error) {
	answer, err := hear(stream)
	if err != nil {
		return repository{}, err
	}
	if answer.Git == nil {
		return repository{}, errors.New("the server told no repository")
	}
	return *answer.Git, nil
}

// refused is about one repository, so it is not a failure: an unreachable server
// explains more than any of them.
func refused(answer response) error { return fmt.Errorf("the server answered %q", answer.Error) }
