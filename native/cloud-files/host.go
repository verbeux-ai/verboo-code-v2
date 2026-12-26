package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/mutagen-io/mutagen/pkg/housekeeping"
	"github.com/mutagen-io/mutagen/pkg/logging"
	"github.com/mutagen-io/mutagen/pkg/selection"
	"github.com/mutagen-io/mutagen/pkg/synchronization"
	"github.com/mutagen-io/mutagen/pkg/synchronization/core"
	"github.com/mutagen-io/mutagen/pkg/synchronization/core/ignore"
	"github.com/mutagen-io/mutagen/pkg/synchronization/core/ignore/mutagen"
	_ "github.com/mutagen-io/mutagen/pkg/synchronization/protocols/local"
	"github.com/mutagen-io/mutagen/pkg/url"
)

const (
	// Changes made on the server are noticed at most this many seconds later.
	pollingSeconds = 2
	// Conflicts and problems told at once; the total is always told.
	maxListed = 50
	// Pause between two states, so a large transfer does not flood the application.
	stateEvery = 200 * time.Millisecond
	// A connection that keeps failing in the middle is not tried for longer.
	flushLimit = 30 * time.Second
)

// command is one line from the application.
type command struct {
	ID int    `json:"id"`
	Do string `json:"do"`
	// Project identifies the project in every command.
	Project string `json:"project"`
	// Root is its folder on this computer.
	Root string `json:"root"`
	// Server names the server for the application, which answers how to reach it.
	Server string `json:"server"`
	// Name is the folder it should have there.
	Name string `json:"name"`
	// Secrets allows files with keys and passwords.
	Secrets bool `json:"secrets"`
	// From is the side whose Git history the other one gets.
	From string `json:"from"`
	// Path and Keep decide one conflict.
	Path string `json:"path"`
	Keep string `json:"keep"`
	// Access answers a need.
	Need   int     `json:"need"`
	Access *access `json:"access"`
}

type reply struct {
	ID        int    `json:"id"`
	Error     string `json:"error,omitempty"`
	Directory string `json:"directory,omitempty"`
	// Secrets are files of the project that hold keys and passwords.
	Secrets []string `json:"secrets,omitempty"`
	// Copies are the versions of the server that got a name of their own.
	Copies []string `json:"copies,omitempty"`
}

// host keeps projects synchronized for one application.
type host struct {
	manager *synchronization.Manager
	servers *servers
	data    string
	// projects is the folder of the server that holds the projects.
	projects string
	out      sync.Mutex
	stdout   io.Writer
	turns    sync.Map // one command at a time for each project
}

func runHost(in io.Reader, out io.Writer, projects string, logger *logging.Logger) error {
	data := os.Getenv("MUTAGEN_DATA_DIRECTORY")
	if !filepath.IsAbs(data) {
		return errors.New("MUTAGEN_DATA_DIRECTORY must be an absolute path")
	}
	h := &host{data: data, projects: projects, stdout: out}
	h.servers = newServers(h.tell)
	synchronization.ProtocolHandlers[url.Protocol_SSH] = h.servers
	housekeeping.Housekeep()
	manager, err := synchronization.NewManager(logger)
	if err != nil {
		return err
	}
	h.manager = manager
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	watching := make(chan struct{})
	go func() {
		defer close(watching)
		h.watch(ctx)
	}()
	lines := bufio.NewScanner(in)
	lines.Buffer(nil, maxLine)
	var open sync.WaitGroup
	for lines.Scan() {
		var c command
		if err := json.Unmarshal(lines.Bytes(), &c); err != nil {
			return errors.New("a command is not valid")
		}
		switch c.Do {
		case "access":
			h.servers.answer(c.Need, c.Access)
			continue
		case "cut":
			h.servers.cut(c.Server)
			continue
		}
		open.Go(func() { h.run(ctx, c) })
	}
	cancel()
	h.servers.close()
	manager.Shutdown()
	open.Wait()
	<-watching
	return lines.Err()
}

func (h *host) tell(value any) {
	h.out.Lock()
	defer h.out.Unlock()
	_ = writeLine(h.stdout, value)
}

func (h *host) run(ctx context.Context, c command) {
	turn, _ := h.turns.LoadOrStore(c.Project, &sync.Mutex{})
	turn.(*sync.Mutex).Lock()
	defer turn.(*sync.Mutex).Unlock()
	out := reply{ID: c.ID}
	var err error
	if !identityPattern.MatchString(c.Project) {
		err = failure(errInvalid)
	} else {
		switch c.Do {
		case "secrets":
			out.Secrets, err = secretFiles(c.Root)
		case "keep":
			out.Directory, err = h.keep(ctx, c)
		case "flush":
			err = h.flush(ctx, c.Project)
		case "git":
			err = h.git(ctx, c)
		case "forget":
			err = h.manager.Terminate(ctx, chosen(c.Project), "")
		case "restore":
			err = h.manager.Reset(ctx, chosen(c.Project), "")
		case "resolve":
			out.Copies, err = h.resolve(ctx, c)
		default:
			err = failure(errInvalid)
		}
	}
	if err != nil {
		var known failure
		out.Error = errFailed
		if errors.As(err, &known) {
			out.Error = string(known)
		}
		fmt.Fprintf(os.Stderr, "verboo-files: %s: %v\n", c.Do, err)
	}
	h.tell(out)
}

// flush makes both sides equal now, or tells what is in the way.
func (h *host) flush(ctx context.Context, project string) error {
	for end := time.Now().Add(flushLimit); ; {
		err := h.manager.Flush(ctx, chosen(project), "", false)
		state, listed := h.state(ctx, project)
		if state == nil {
			return errors.Join(err, listed)
		}
		described := describe(state)
		if stopped := described.stopped(err == nil); err == nil || stopped != nil {
			return stopped
		}
		if described.State == "connecting" {
			if err := h.manager.Resume(ctx, chosen(project), ""); err != nil {
				return errors.Join(failure(errUnreachable), err)
			}
		}
		// Connected, but its first look at the files did not start yet.
		if time.Now().After(end) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// failure is a reason the application can explain.
type failure string

func (f failure) Error() string { return string(f) }

const (
	errUnreachable = "unreachable"
	errFolder      = "folder"
	errFull        = "full"
)

func sessionName(project string) string { return "p" + strings.ReplaceAll(project, "-", "") }

func chosen(project string) *selection.Selection {
	return &selection.Selection{Specifications: []string{sessionName(project)}}
}

func valid(pattern string) bool { return mutagen.EnsurePatternValid(pattern) == nil }

// keep makes a project synchronized with a server from now on. Asking again
// changes only what is different.
func (h *host) keep(ctx context.Context, c command) (string, error) {
	if err := allowed(c.Root); err != nil {
		return "", err
	}
	directory, fresh, err := h.claim(ctx, c)
	if err != nil {
		return "", err
	}
	skip, err := ignores(c.Root, c.Secrets)
	if err != nil {
		return "", err
	}
	configuration := configure(skip)
	current, err := h.session(ctx, c.Project)
	if err != nil {
		return "", err
	}
	if current != nil {
		same := current.Alpha.Path == c.Root && current.Beta.Host == c.Server && current.Beta.Path == directory
		if same && slices.Equal(current.Configuration.Ignores, skip) {
			if fresh {
				// The server lost everything, which is no reason to erase the computer.
				return directory, h.manager.Reset(ctx, chosen(c.Project), "")
			}
			return directory, h.manager.Resume(ctx, chosen(c.Project), "")
		}
		if same {
			// What was already changed goes first, while both sides still know what they had in common.
			if err := h.flush(ctx, c.Project); err != nil {
				return "", err
			}
		}
		if err := h.manager.Terminate(ctx, chosen(c.Project), ""); err != nil {
			return "", err
		}
	}
	_, err = h.manager.Create(ctx,
		&url.URL{Kind: url.Kind_Synchronization, Protocol: url.Protocol_Local, Path: c.Root},
		&url.URL{Kind: url.Kind_Synchronization, Protocol: url.Protocol_SSH, Host: c.Server, Path: directory, Parameters: map[string]string{"identity": c.Project}},
		configuration, &synchronization.Configuration{}, &synchronization.Configuration{},
		sessionName(c.Project), nil, false, "")
	return directory, err
}

func configure(skip []string) *synchronization.Configuration {
	return &synchronization.Configuration{
		// Neither side ever wins over a change of the other one.
		SynchronizationMode: core.SynchronizationMode_SynchronizationModeTwoWaySafe,
		// Beside the project, so finished files appear at once in their place.
		StageMode:            synchronization.StageMode_StageModeNeighboring,
		WatchPollingInterval: pollingSeconds,
		IgnoreSyntax:         ignore.Syntax_SyntaxMutagen,
		Ignores:              skip,
		// Commits travel as Git objects: copying a repository in use breaks it.
		IgnoreVCSMode: ignore.IgnoreVCSMode_IgnoreVCSModeIgnore,
		// A link that leaves the project means nothing on the other machine.
		SymbolicLinkMode:     core.SymbolicLinkMode_SymbolicLinkModePortable,
		PermissionsMode:      core.PermissionsMode_PermissionsModePortable,
		DefaultFileMode:      0o644,
		DefaultDirectoryMode: 0o755,
	}
}

// allowed refuses folders that hold much more than a project.
func allowed(root string) error {
	if !filepath.IsAbs(root) || filepath.Clean(root) != root {
		return failure(errInvalid)
	}
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return failure(errFolder)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	if within, err := filepath.Rel(root, home); err == nil && filepath.IsLocal(within) {
		return failure(errFolder)
	}
	return nil
}

// claim finds a folder on the server that belongs to this project only.
func (h *host) claim(ctx context.Context, c command) (string, bool, error) {
	for next := 1; next < 100; next++ {
		directory := h.projects + "/" + c.Name
		if next > 1 {
			directory += fmt.Sprintf("-%d", next)
		}
		out, err := h.servers.ask(ctx, c.Server, request{Do: "claim", Directory: directory, Identity: c.Project})
		if err != nil {
			return "", false, err
		}
		if out.Error == "" {
			return directory, out.Fresh, nil
		}
		if out.Error != errTaken {
			return "", false, failure(out.Error)
		}
	}
	return "", false, failure(errTaken)
}

func (h *host) session(ctx context.Context, project string) (*synchronization.Session, error) {
	state, err := h.state(ctx, project)
	if state == nil {
		return nil, err
	}
	return state.Session, nil
}

func (h *host) state(ctx context.Context, project string) (*synchronization.State, error) {
	_, states, err := h.manager.List(ctx, &selection.Selection{All: true}, 0)
	if err != nil {
		return nil, err
	}
	for _, state := range states {
		if state.Session.Name == sessionName(project) {
			return state, nil
		}
	}
	return nil, nil
}

// resolve keeps one side of a conflict, or both. The other version is moved away
// or gets another name, and the synchronization then copies what stayed.
func (h *host) resolve(ctx context.Context, c command) ([]string, error) {
	state, err := h.state(ctx, c.Project)
	if err != nil {
		return nil, err
	}
	if state == nil {
		return nil, failure(errInvalid)
	}
	at := slices.IndexFunc(state.Conflicts, func(one *core.Conflict) bool { return one.Root == c.Path })
	if at < 0 {
		// It was already decided, here or by a new edit.
		return nil, nil
	}
	conflict, session := state.Conflicts[at], state.Session
	var out response
	switch c.Keep {
	case "server":
		err = setAside(session.Alpha.Path, filepath.Join(h.data, "replaced", c.Project), changed(conflict.AlphaChanges), time.Now())
	case "computer", "both":
		action := map[string]string{"computer": "set-aside", "both": "beside"}[c.Keep]
		out, err = h.servers.ask(ctx, session.Beta.Host, request{
			Do: action, Directory: session.Beta.Path, Identity: c.Project, Paths: changed(conflict.BetaChanges),
		})
		if err == nil && out.Error != "" {
			err = failure(out.Error)
		}
	default:
		err = failure(errInvalid)
	}
	if err != nil {
		return nil, err
	}
	return out.Copies, h.flush(ctx, c.Project)
}

// git gives the commits of one side to the other. The files are the same already.
func (h *host) git(ctx context.Context, c command) error {
	state, err := h.state(ctx, c.Project)
	if err != nil {
		return err
	}
	if state == nil || c.From != "computer" && c.From != "server" {
		return failure(errInvalid)
	}
	root, server, directory := state.Session.Alpha.Path, state.Session.Beta.Host, state.Session.Beta.Path
	own, err := inspect(ctx, root)
	if errors.Is(err, errNoGit) {
		return nil
	}
	if err != nil {
		return err
	}
	ask := request{Do: "git-state", Directory: directory, Identity: c.Project}
	answer, err := h.servers.ask(ctx, server, ask)
	if err != nil {
		return err
	}
	if answer.Error != "" || answer.Git == nil {
		return failure(errFailed)
	}
	from, to := own, *answer.Git
	if c.From == "server" {
		from, to = to, from
	}
	// Half a merge has files that belong to no commit, so it waits for its end.
	if !from.Present || from.Busy {
		return nil
	}
	path := filepath.Join(h.data, "git", c.Project+".json")
	if !from.same(to) {
		ask.Common = readCommon(path, server, directory)
		if c.From == "server" {
			err = h.fetch(ctx, server, root, ask, from, to)
		} else {
			err = h.push(ctx, server, root, ask, from, to)
		}
		if err != nil {
			return err
		}
	}
	return writeCommon(path, common{Server: server, Directory: directory, Refs: from.Refs})
}

func (h *host) fetch(ctx context.Context, server, root string, ask request, from, to repository) error {
	common := ask.Common
	ask.Do, ask.Has, ask.Common = "git-give", to.objects(), nil
	stream, answer, err := h.servers.open(ctx, server, ask)
	if err != nil {
		return err
	}
	defer func() { _ = stream.Close() }()
	defer context.AfterFunc(ctx, func() { _ = stream.Close() })()
	if answer.Error != "" {
		return failure(errFailed)
	}
	err = take(ctx, root, from, common, &joined{r: stream}, "server")
	if errors.Is(err, errNoGit) {
		return nil
	}
	return err
}

func (h *host) push(ctx context.Context, server, root string, ask request, from, to repository) error {
	ask.Do, ask.Git = "git-take", &from
	stream, answer, err := h.servers.open(ctx, server, ask)
	if err != nil {
		return err
	}
	defer func() { _ = stream.Close() }()
	defer context.AfterFunc(ctx, func() { _ = stream.Close() })()
	if answer.Error != "" {
		return failure(errFailed)
	}
	out := parts{stream}
	if err := errors.Join(give(ctx, root, to.objects(), out), out.end(), readLine(stream, &answer)); err != nil {
		return err
	}
	if answer.Error != "" {
		return failure(errFailed)
	}
	return nil
}

func changed(changes []*core.Change) (paths []string) {
	for _, change := range changes {
		if change.New != nil {
			paths = append(paths, change.Path)
		}
	}
	return paths
}
