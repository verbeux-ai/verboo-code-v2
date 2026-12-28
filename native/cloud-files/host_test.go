package main

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mutagen-io/mutagen/pkg/logging"
	"github.com/mutagen-io/mutagen/pkg/synchronization"
	"github.com/mutagen-io/mutagen/pkg/synchronization/rsync"
	"github.com/mutagen-io/mutagen/pkg/url"
)

const identity = "11111111-2222-4333-8444-555555555555"

// TestMain also serves as the far end, which is a process of its own because
// each end keeps state in the folder that its environment names.
func TestMain(m *testing.M) {
	if root := os.Getenv("TEST_SERVE"); root != "" {
		if err := serve(standard{}, root, logging.NewLogger(logging.LevelDisabled, io.Discard)); err != nil {
			_, _ = io.WriteString(os.Stderr, "serve: "+err.Error()+"\n")
			os.Exit(1)
		}
		return
	}
	os.Exit(m.Run())
}

type fixture struct {
	*testing.T
	local, projects string
	in              io.WriteCloser
	ended           chan error
	access          access
	offline         atomic.Bool
	expired         atomic.Bool
	// How long the server takes to read each part, how many bytes it read, and how many streams it accepted.
	pace, sent, entered atomic.Int64

	mu      sync.Mutex
	last    int
	replies map[int]chan reply
	state   project
	streams map[io.Closer]bool
}

func setup(t *testing.T) *fixture {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{T: t, local: filepath.Join(base, "local"), projects: filepath.Join(base, "projects"), replies: map[int]chan reply{}, streams: map[io.Closer]bool{}}
	for _, dir := range []string{f.local, f.projects} {
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	server := httptest.NewUnstartedServer(http.HandlerFunc(f.answer))
	server.TLS = &tls.Config{MinVersion: tls.VersionTLS13}
	server.StartTLS()
	t.Cleanup(server.Close)
	hash := sha256.Sum256(server.Certificate().Raw)
	f.access = access{Address: server.Listener.Addr().String(), Fingerprint: hex.EncodeToString(hash[:]), Session: "good"}
	t.Setenv("MUTAGEN_DATA_DIRECTORY", filepath.Join(base, "data"))
	f.start()
	t.Cleanup(f.stop)
	return f
}

func (f *fixture) start() {
	in, stdin := io.Pipe()
	stdout, out := io.Pipe()
	f.in, f.ended = stdin, make(chan error, 1)
	go func() {
		err := runHost(in, out, f.projects, logging.NewLogger(logging.LevelDisabled, io.Discard))
		_ = out.Close()
		f.ended <- err
	}()
	go f.listen(stdout)
}

func (f *fixture) stop() {
	if f.in == nil {
		return
	}
	_ = f.in.Close()
	if err := <-f.ended; err != nil {
		f.Error(err)
	}
	f.in = nil
}

// answer is the part of Verboo Server that matters here.
func (f *fixture) answer(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer good" {
		http.Error(w, "session_rejected", http.StatusUnauthorized)
		return
	}
	conn, in, err := http.NewResponseController(w).Hijack()
	if err != nil {
		return
	}
	defer func() { _ = conn.Close() }()
	f.entered.Add(1)
	f.mu.Lock()
	f.streams[conn] = true
	f.mu.Unlock()
	_, _ = io.WriteString(conn, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: verboo-files\r\n\r\n")
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(os.Environ(), "TEST_SERVE="+f.projects)
	cmd.Stdout, cmd.Stderr = conn, os.Stderr
	stdin, _ := cmd.StdinPipe()
	if cmd.Start() == nil {
		go func() { _, _ = io.Copy(stdin, &paced{in, f}); _ = stdin.Close() }()
		_ = cmd.Wait()
	}
}

// paced is what the server receives, as slowly as the test wants.
type paced struct {
	io.Reader
	f *fixture
}

func (p *paced) Read(to []byte) (int, error) {
	time.Sleep(time.Duration(p.f.pace.Load()))
	n, err := p.Reader.Read(to)
	p.f.sent.Add(int64(n))
	return n, err
}

func (f *fixture) cut() {
	f.mu.Lock()
	defer f.mu.Unlock()
	for one := range f.streams {
		_ = one.Close()
		delete(f.streams, one)
	}
}

// apart changes something while the two sides do not see each other, and joins
// them again as a switch does.
func (f *fixture) apart(change func()) {
	f.Helper()
	f.offline.Store(true)
	f.cut()
	f.until("apart", func(p project) bool { return p.State == "connecting" })
	change()
	f.offline.Store(false)
	f.keep()
}

// staged counts the files that the server received and did not put in place yet.
func (f *fixture) staged() (count int) {
	_ = filepath.WalkDir(f.projects, func(path string, entry fs.DirEntry, err error) error {
		if err == nil && entry.Type().IsRegular() && strings.Contains(path, "staging") {
			count++
		}
		return nil
	})
	return count
}

// copying waits until the first copy of a project is in the middle, then tells how much the server has.
func (f *fixture) copying() int {
	f.Helper()
	var staged int
	eventually(f.T, func() bool { staged = f.staged(); return staged > 3 })
	return staged
}

func (f *fixture) listen(out io.Reader) {
	lines := bufio.NewScanner(out)
	for lines.Scan() {
		var line struct {
			reply
			need
			Projects *[]project `json:"projects"`
		}
		_ = json.Unmarshal(lines.Bytes(), &line)
		switch {
		case line.Projects != nil:
			f.mu.Lock()
			f.state = project{}
			if len(*line.Projects) > 0 {
				f.state = (*line.Projects)[0]
			}
			f.mu.Unlock()
		case line.Need != 0:
			var a *access
			if !f.offline.Load() {
				given := f.access
				if f.expired.Load() && !line.Rejected {
					given.Session = "old"
				}
				a = &given
			}
			go f.write(map[string]any{"do": "access", "need": line.Need, "access": a})
		default:
			f.mu.Lock()
			f.replies[line.ID] <- line.reply
			f.mu.Unlock()
		}
	}
}

func (f *fixture) write(value any) { _ = writeLine(f.in, value) }

func (f *fixture) do(c command) reply {
	f.Helper()
	answered := make(chan reply, 1)
	f.mu.Lock()
	f.last++
	c.ID, c.Project = f.last, identity
	f.replies[c.ID] = answered
	f.mu.Unlock()
	f.write(c)
	select {
	case out := <-answered:
		return out
	case <-time.After(30 * time.Second):
		f.Fatalf("%s did not answer", c.Do)
		return reply{}
	}
}

func (f *fixture) ok(c command) reply {
	f.Helper()
	out := f.do(c)
	if out.Error != "" {
		f.Fatalf("%s: %s", c.Do, out.Error)
	}
	return out
}

func (f *fixture) keep() string {
	f.Helper()
	return f.ok(command{Do: "keep", Root: f.local, Server: "one", Name: "site"}).Directory
}

func (f *fixture) flush() { f.Helper(); f.ok(command{Do: "flush"}) }

func put(t *testing.T, content string, path ...string) {
	t.Helper()
	at := filepath.Join(path...)
	if err := os.MkdirAll(filepath.Dir(at), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(at, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func read(path ...string) string {
	raw, err := os.ReadFile(filepath.Join(path...))
	if err != nil {
		return "-"
	}
	return string(raw)
}

func (f *fixture) want(content string, path ...string) {
	f.Helper()
	if got := read(path...); got != content {
		f.Fatalf("%s has %q, want %q", filepath.Join(path...), got, content)
	}
}

func (f *fixture) until(what string, done func(project) bool) project {
	f.Helper()
	for range 300 {
		f.mu.Lock()
		state := f.state
		f.mu.Unlock()
		if done(state) {
			return state
		}
		time.Sleep(100 * time.Millisecond)
	}
	f.Fatalf("never %s: %+v", what, f.state)
	return project{}
}

func TestProjectStaysTheSameOnBothSides(t *testing.T) {
	f := setup(t)
	put(t, "here", f.local, "src/a.txt")
	put(t, "KEY=1", f.local, ".env")
	put(t, "KEY=", f.local, ".env.example")
	put(t, "big", f.local, "node_modules/x/index.js")
	put(t, "ref", f.local, ".git/HEAD")
	if got := f.ok(command{Do: "secrets", Root: f.local}).Secrets; !slices.Equal(got, []string{".env"}) {
		t.Fatal(got)
	}
	directory := f.keep()
	f.flush()
	// The server names its directories with slashes, whatever runs this test.
	if directory != path.Join(f.projects, "site") {
		t.Fatal(directory)
	}
	f.want("here", directory, "src/a.txt")
	f.want("KEY=", directory, ".env.example")
	for _, private := range []string{".env", "node_modules/x/index.js", ".git/HEAD"} {
		f.want("-", directory, private)
	}
	f.until("the same", func(p project) bool { return p.State == "same" && p.Project == identity })

	// Without anybody asking, a change crosses in both directions, and so does a removal.
	put(t, "there", directory, "b.txt")
	put(t, "again", f.local, "src/a.txt")
	eventually(t, func() bool { return read(f.local, "b.txt") == "there" && read(directory, "src/a.txt") == "again" })
	erase(t, filepath.Join(f.local, "b.txt"))
	eventually(t, func() bool { return read(directory, "b.txt") == "-" })

	// No rule written there brings a secret from here.
	put(t, "!.env\n!**/.env\n!/.env\n", directory, ".gitignore")
	eventually(t, func() bool { return read(f.local, ".gitignore") != "-" })
	f.keep()
	f.flush()
	f.want("-", directory, ".env")

	// Permission to carry secrets, and then a new rule of Git, apply to what is already there.
	f.ok(command{Do: "keep", Root: f.local, Server: "one", Name: "site", Secrets: true})
	f.flush()
	f.want("KEY=1", directory, ".env")
	put(t, "*.log\n", f.local, ".gitignore")
	f.ok(command{Do: "keep", Root: f.local, Server: "one", Name: "site", Secrets: true})
	put(t, "noise", f.local, "x.log")
	f.flush()
	f.want("-", directory, "x.log")
	f.want("*.log\n", directory, ".gitignore")

	f.ok(command{Do: "forget"})
	f.want("again", directory, "src/a.txt")
}

func TestBothVersionsSurviveAConflict(t *testing.T) {
	for _, keep := range []string{"computer", "server"} {
		t.Run(keep, func(t *testing.T) {
			f := setup(t)
			put(t, "base", f.local, "a.txt")
			directory := f.keep()
			f.flush()
			f.offline.Store(true)
			f.write(command{Do: "cut", Server: "other", All: true})
			f.write(command{Do: "cut", Server: "one", All: true})
			f.until("connecting", func(p project) bool { return p.State == "connecting" })
			put(t, "mine", f.local, "a.txt")
			put(t, "theirs", directory, "a.txt")
			if out := f.do(command{Do: "keep", Root: f.local, Server: "one", Name: "site"}); out.Error != errUnreachable {
				t.Fatal(out)
			}
			if out := f.do(command{Do: "flush"}); out.Error != errUnreachable {
				t.Fatal(out)
			}
			f.offline.Store(false)
			f.flush()
			f.want("mine", f.local, "a.txt")
			f.want("theirs", directory, "a.txt")
			state := f.until("in conflict", func(p project) bool { return len(p.Conflicts) == 1 && p.State == "same" })
			if state.Conflicts[0] != (conflict{Path: "a.txt", Computer: "changed", Server: "changed"}) {
				t.Fatal(state.Conflicts)
			}
			f.ok(command{Do: "resolve", Path: "a.txt", Keep: keep})
			kept := map[string]string{"computer": "mine", "server": "theirs"}[keep]
			f.want(kept, f.local, "a.txt")
			f.want(kept, directory, "a.txt")
			f.until("settled", func(p project) bool { return len(p.Conflicts) == 0 })
			f.ok(command{Do: "resolve", Path: "a.txt", Keep: keep})
			aside, _ := filepath.Glob(filepath.Join(f.projects, ".verboo/replaced/site/*/a.txt"))
			if keep == "server" {
				aside, _ = filepath.Glob(filepath.Join(os.Getenv("MUTAGEN_DATA_DIRECTORY"), "replaced", identity, "*/a.txt"))
			}
			if len(aside) != 1 || read(aside[0]) == kept {
				t.Fatal("the other version was lost", aside)
			}
		})
	}
}

func TestBothVersionsCanStay(t *testing.T) {
	f := setup(t)
	put(t, "base", f.local, "src/a.txt")
	put(t, "taken", f.local, "src/a.conflict.txt")
	directory := f.keep()
	f.flush()
	f.offline.Store(true)
	f.write(command{Do: "cut", Server: "one", All: true})
	f.until("connecting", func(p project) bool { return p.State == "connecting" })
	put(t, "mine", f.local, "src/a.txt")
	put(t, "theirs", directory, "src/a.txt")
	f.offline.Store(false)
	f.flush()
	f.until("in conflict", func(p project) bool { return len(p.Conflicts) == 1 })
	out := f.ok(command{Do: "resolve", Path: "src/a.txt", Keep: "both"})
	if !slices.Equal(out.Copies, []string{"src/a.conflict-2.txt"}) {
		t.Fatal(out)
	}
	for _, side := range []string{f.local, directory} {
		f.want("mine", side, "src/a.txt")
		f.want("theirs", side, "src/a.conflict-2.txt")
		f.want("taken", side, "src/a.conflict.txt")
	}
	put(t, "x", directory, ".env")
	copies, err := besideIt(directory, []string{".env"})
	if err != nil || !slices.Equal(copies, []string{".env.conflict"}) {
		t.Fatal(copies, err)
	}
	for _, path := range []string{"../a", "gone.txt"} {
		if _, err := besideIt(directory, []string{path}); err == nil {
			t.Fatal(path)
		}
	}
}

func TestASmallProjectIsNotErasedEither(t *testing.T) {
	for _, side := range []string{"computer", "server"} {
		t.Run(side, func(t *testing.T) {
			f := setup(t)
			put(t, "1", f.local, "only/a.txt")
			put(t, "2", f.local, "only/b/c.txt")
			there := f.keep()
			f.flush()
			emptied, other := f.local, there
			if side == "server" {
				emptied, other = there, f.local
			}
			f.apart(func() { erase(t, filepath.Join(emptied, "only")) })
			if state := f.until("emptied", func(p project) bool { return p.State == "emptied" }); state.Side != side {
				t.Fatal(state)
			}
			f.want("1", other, "only/a.txt")
			f.ok(command{Do: "restore"})
			f.flush()
			f.want("2", emptied, "only/b/c.txt")

			// What the other side wrote meanwhile comes back without a question.
			f.apart(func() {
				erase(t, filepath.Join(emptied, "only"))
				put(t, "3", other, "only/a.txt")
				put(t, "4", other, "new/e.txt")
			})
			f.flush()
			for _, folder := range []string{emptied, other} {
				f.want("3", folder, "only/a.txt")
				f.want("4", folder, "new/e.txt")
			}
			if state := f.until("the same", func(p project) bool { return p.State == "same" }); len(state.Problems)+len(state.Conflicts) > 0 {
				t.Fatal(state)
			}

			// Emptied on both sides, there is nothing to protect.
			f.apart(func() {
				for _, folder := range []string{emptied, other} {
					erase(t, filepath.Join(folder, "only"))
					erase(t, filepath.Join(folder, "new"))
				}
			})
			f.flush()
			put(t, "5", emptied, "d.txt")
			f.flush()
			f.want("5", other, "d.txt")
		})
	}
}

func TestAnEmptyFolderErasesNothing(t *testing.T) {
	f := setup(t)
	put(t, "1", f.local, "a.txt")
	put(t, "2", f.local, "b/c.txt")
	directory := f.keep()
	f.flush()
	// While both sides are connected, one file erased before the others is only a file erased.
	f.apart(func() {
		erase(t, filepath.Join(directory, "a.txt"))
		erase(t, filepath.Join(directory, "b"))
	})
	state := f.until("emptied", func(p project) bool { return p.State == "emptied" })
	if state.Side != "server" {
		t.Fatal(state)
	}
	f.want("1", f.local, "a.txt")
	if out := f.do(command{Do: "flush"}); out.Error != "emptied" {
		t.Fatal(out)
	}
	f.ok(command{Do: "restore"})
	f.flush()
	f.want("2", directory, "b/c.txt")

	// A server installed again has not even the folder.
	f.apart(func() {
		erase(t, filepath.Join(f.projects, ".verboo"))
		erase(t, directory)
	})
	f.flush()
	f.want("1", f.local, "a.txt")
	f.want("1", directory, "a.txt")
}

func TestFolderOfAnotherProjectIsNeverUsed(t *testing.T) {
	f := setup(t)
	put(t, "somebody's", f.projects, "site/work.txt")
	put(t, "99999999-2222-4333-8444-555555555555", f.projects, ".verboo/site-2.project")
	put(t, "mine", f.local, "a.txt")
	if directory := f.keep(); directory != path.Join(f.projects, "site-3") {
		t.Fatal(directory)
	}
	f.flush()
	f.want("-", f.local, "work.txt")
}

func TestSynchronizationContinuesAfterARestart(t *testing.T) {
	f := setup(t)
	put(t, "1", f.local, "a.txt")
	directory := f.keep()
	f.flush()
	f.stop()
	put(t, "2", directory, "a.txt")
	f.expired.Store(true)
	f.start()
	eventually(t, func() bool { return read(f.local, "a.txt") == "2" })
	if out := f.keep(); out != directory {
		t.Fatal(out)
	}
}

func TestRefusals(t *testing.T) {
	f := setup(t)
	home, _ := os.UserHomeDir()
	for root, want := range map[string]string{home: errFolder, filepath.Dir(home): errFolder, filepath.VolumeName(home) + string(filepath.Separator): errFolder, "relative": errInvalid, filepath.Join(f.local, "missing"): errFolder} {
		if out := f.do(command{Do: "keep", Root: root, Server: "one", Name: "site"}); out.Error != want {
			t.Fatal(root, out)
		}
	}
	for _, name := range []string{"", "a/b", ".verboo", "..", "a\nb"} {
		if out := f.do(command{Do: "keep", Root: f.local, Server: "one", Name: name}); out.Error != errInvalid {
			t.Fatal(name, out)
		}
	}
	if out := f.do(command{Do: "other"}); out.Error != errInvalid {
		t.Fatal(out)
	}
	if out := f.do(command{Do: "resolve", Path: "a", Keep: "server"}); out.Error != errInvalid {
		t.Fatal(out)
	}
	f.access.Fingerprint = strings.Repeat("0", 64)
	if out := f.do(command{Do: "keep", Root: f.local, Server: "one", Name: "site"}); out.Error != errUnreachable {
		t.Fatal(out)
	}
}

// erase removes a path. Windows refuses it while the synchronization reads a file there.
func erase(t *testing.T, path string) {
	t.Helper()
	eventually(t, func() bool { return os.RemoveAll(path) == nil })
}

func eventually(t *testing.T, done func() bool) {
	t.Helper()
	for range 300 {
		if done() {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("it never happened")
}

func TestSetAsideStaysInTheProject(t *testing.T) {
	base := t.TempDir()
	directory := filepath.Join(base, "site")
	put(t, "x", directory, "a.txt")
	put(t, "secret", base, "outside/a.txt")
	if err := os.Symlink(filepath.Join(base, "outside"), filepath.Join(directory, "link")); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"../outside/a.txt", "/etc/passwd", ".", "", "link/a.txt", "missing/a.txt"} {
		if err := setAside(directory, filepath.Join(base, "replaced"), []string{path}, time.Now()); err == nil {
			t.Fatal(path)
		}
	}
	if err := setAside(directory, filepath.Join(base, "replaced"), []string{"a.txt", "link", "gone.txt"}, time.Now()); err != nil {
		t.Fatal(err)
	}
	if read(directory, "a.txt") != "-" || read(base, "outside/a.txt") != "secret" {
		t.Fatal("the wrong file moved")
	}
}

func TestIgnoresFollowGit(t *testing.T) {
	root := t.TempDir()
	put(t, "# comment\n\n/dist\n*.log\r\n!keep.log\nbuild/ \n\\#odd\n/\n[\n", root, ".gitignore")
	put(t, "cache\nout/tmp\n!/here\n", root, "app/.gitignore")
	put(t, "never read", root, "node_modules/x/.gitignore")
	got, err := ignores(root, false)
	if err != nil {
		t.Fatal(err)
	}
	want := slices.Concat(never, []string{"/dist", "*.log", "!keep.log", "build/", "#odd", "/app/**/cache", "/app/out/tmp", "!/app/here"}, secrets, history)
	if !slices.Equal(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
	if got, err = ignores(root, true); err != nil || slices.Contains(got, ".env") || !slices.Contains(got, "!.env") {
		t.Fatal(got, err)
	}
}

func TestWhatStopsAProject(t *testing.T) {
	full := []problem{{Path: "a", Side: "server", Reason: errFull}}
	for _, c := range []struct {
		project  project
		finished bool
		want     error
	}{
		{project{State: "same"}, true, nil},
		{project{State: "missing"}, false, failure("missing")},
		{project{State: "emptied"}, true, failure("emptied")},
		{project{State: "same", Problems: full}, true, failure(errFull)},
		// The problem is from a cycle before the connection was lost.
		{project{State: "connecting", Problems: full}, false, nil},
	} {
		if got := c.project.stopped(c.finished); got != c.want {
			t.Errorf("%+v: %v", c.project, got)
		}
	}
}

func TestProgressCountsTheWholeProject(t *testing.T) {
	big := &synchronization.EndpointState{Files: 1_000, TotalFileSize: 9_000}
	at := func(status synchronization.Status, received, expected uint64) project {
		progress := &rsync.ReceiverState{
			Path: "a/b", ReceivedSize: 7, ExpectedSize: 5, ReceivedFiles: received, ExpectedFiles: expected, TotalReceivedSize: 40,
		}
		state := &synchronization.State{Session: &synchronization.Session{Beta: &url.URL{}}, Status: status, AlphaState: big, BetaState: &synchronization.EndpointState{}}
		state.BetaState.StagingProgress = progress
		if status == synchronization.Status_StagingAlpha {
			state.AlphaState, state.BetaState = &synchronization.EndpointState{StagingProgress: progress}, big
		}
		return describe(state)
	}
	for _, c := range []struct {
		status             synchronization.Status
		received, expected uint64
		step               string
		files, all         uint64
	}{
		{synchronization.Status_StagingBeta, 0, 1_000, "sending", 0, 1_000},
		{synchronization.Status_StagingBeta, 400, 1_000, "sending", 400, 1_000},
		// The copy continues after it was interrupted, with what is still missing.
		{synchronization.Status_StagingBeta, 0, 600, "sending", 400, 1_000},
		{synchronization.Status_StagingAlpha, 1, 2, "receiving", 999, 1_000},
		// New files since the last look.
		{synchronization.Status_StagingBeta, 0, 1_200, "sending", 0, 1_200},
		{synchronization.Status_Scanning, 0, 0, "checking", 0, 0},
		{synchronization.Status_Transitioning, 0, 0, "saving", 0, 0},
	} {
		got := at(c.status, c.received, c.expected)
		if got.State != "working" || got.Step != c.step || got.Files != c.files || got.AllFiles != c.all {
			t.Errorf("%v %d/%d: %+v", c.status, c.received, c.expected, got)
		}
		if c.all > 0 && (got.Size != 9_000 || got.Copied != 40 || got.Path != "a/b" || got.Received != 5 || got.Expected != 5) {
			t.Errorf("%v: %+v", c.status, got)
		}
	}
}

// big makes a project that takes a while to copy over a slow connection.
func big(t *testing.T, root string) {
	t.Helper()
	for i := range 40 {
		raw := make([]byte, 64<<10)
		_, _ = rand.Read(raw)
		put(t, string(raw), root, fmt.Sprintf("big/%02d.bin", i))
	}
}

func TestACopyThatLosesTheServerGoesOn(t *testing.T) {
	limit := flushLimit
	flushLimit = 100 * time.Millisecond
	t.Cleanup(func() { flushLimit = limit })
	f := setup(t)
	f.pace.Store(int64(20 * time.Millisecond))
	big(t, f.local)
	directory := f.keep()
	copied := make(chan reply, 1)
	go func() { copied <- f.do(command{Do: "flush", Patient: true}) }()
	before := f.copying()

	// The control connection of the application was lost, and this one still copies.
	entered := f.entered.Load()
	f.write(command{Do: "cut", Server: "one"})
	time.Sleep(300 * time.Millisecond)
	if now := f.entered.Load(); now != entered {
		t.Fatal("the copy was cut")
	}

	// The server itself is lost for longer than a flush that is not patient tries.
	f.offline.Store(true)
	f.cut()
	f.until("connecting", func(p project) bool { return p.State == "connecting" })
	time.Sleep(2 * flushLimit)
	select {
	case out := <-copied:
		t.Fatal("gave up", out)
	default:
	}
	f.sent.Store(0)
	f.offline.Store(false)
	if out := <-copied; out.Error != "" {
		t.Fatal(out)
	}
	for i := range 40 {
		name := fmt.Sprintf("big/%02d.bin", i)
		f.want(read(f.local, name), directory, name)
	}
	if sent, all := f.sent.Load(), int64(40*64<<10); sent > all-int64(before-2)*(64<<10) {
		t.Fatalf("sent %d bytes again of %d, and the server had %d files", sent, all, before)
	}
}

func TestPauseStopsACopyUntilItIsKeptAgain(t *testing.T) {
	f := setup(t)
	if out := f.do(command{Do: "pause"}); out.Error != "" {
		t.Fatal(out)
	}
	f.pace.Store(int64(20 * time.Millisecond))
	big(t, f.local)
	directory := f.keep()
	copied := make(chan reply, 1)
	go func() { copied <- f.do(command{Do: "flush", Patient: true}) }()
	f.copying()

	// Nobody can reach the server either, which must not hold the answer.
	f.offline.Store(true)
	f.cut()
	f.until("connecting", func(p project) bool { return p.State == "connecting" })
	began := time.Now()
	f.ok(command{Do: "pause"})
	if out := <-copied; out.Error == "" {
		t.Fatal("the copy went on")
	}
	if took := time.Since(began); took > 5*time.Second {
		t.Fatal("took", took)
	}
	f.offline.Store(false)
	f.until("not listed", func(p project) bool { return p.Project == "" })
	staged := f.staged()
	f.stop()
	f.start()
	f.pace.Store(0)
	time.Sleep(time.Second)
	if now := f.staged(); now != staged || read(directory, "big/00.bin") != "-" {
		t.Fatal("something was copied", staged, now)
	}

	f.keep()
	f.ok(command{Do: "flush", Patient: true})
	f.want(read(f.local, "big/39.bin"), directory, "big/39.bin")
}

func TestAStreamThatAcceptsNothingEnds(t *testing.T) {
	limit := stallLimit
	stallLimit = 200 * time.Millisecond
	t.Cleanup(func() { stallLimit = limit })
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = listener.Close() }()
	accepted := make(chan net.Conn, 1)
	go func() { conn, _ := listener.Accept(); accepted <- conn }()
	conn, err := net.Dial("tcp", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	other := <-accepted
	defer func() { _ = other.Close() }()
	one := &stream{Conn: conn, in: bufio.NewReader(conn), closed: func() {}}
	if one.copying(time.Now()) {
		t.Fatal("nothing was sent yet")
	}
	// It takes longer than the limit, and something is accepted all the time.
	slow := make(chan struct{})
	go func() {
		defer close(slow)
		part := make([]byte, 64<<10)
		for read := 0; read < 16<<20; {
			n, err := other.Read(part)
			if err != nil {
				return
			}
			read += n
			time.Sleep(2 * time.Millisecond)
		}
	}()
	if n, err := one.Write(make([]byte, 16<<20)); n != 16<<20 || err != nil {
		t.Fatal(n, err)
	}
	<-slow
	if !one.copying(time.Now()) || one.copying(time.Now().Add(2*movingFor)) {
		t.Fatal("wrong about what moved")
	}
	began := time.Now()
	if n, err := one.Write(make([]byte, 64<<20)); n == 64<<20 || err == nil {
		t.Fatal("everything was accepted")
	}
	if took := time.Since(began); took > 10*time.Second {
		t.Fatal("took", took)
	}
	if _, err := one.Read(make([]byte, 1)); err == nil {
		t.Fatal("the stream stayed open")
	}
}

func TestAPausedProjectAcceptsAnotherChoiceAboutSecrets(t *testing.T) {
	f := setup(t)
	put(t, "a", f.local, "a.txt")
	put(t, "KEY=1", f.local, ".env")
	directory := f.keep()
	f.ok(command{Do: "pause"})
	put(t, "b", f.local, "b.txt")
	f.ok(command{Do: "keep", Root: f.local, Server: "one", Name: "site", Secrets: true})
	f.flush()
	f.want("b", directory, "b.txt")
	f.want("KEY=1", directory, ".env")
}
