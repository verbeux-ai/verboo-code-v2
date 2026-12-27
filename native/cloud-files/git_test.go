package main

import (
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/mutagen-io/mutagen/pkg/logging"
)

// gitFixture is a project with one commit, whose configuration is not the one of
// the person who runs the tests.
func gitFixture(t *testing.T, before ...func(*fixture)) (f *fixture, there string) {
	t.Helper()
	config := filepath.Join(t.TempDir(), "config")
	put(t, "[user]\n\tname = Ana\n\temail = ana@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n", config)
	t.Setenv("GIT_CONFIG_GLOBAL", config)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	f = setup(t)
	f.run(f.local, "init", "-q")
	f.run(f.local, "remote", "add", "origin", "https://ana:secret@example.com/loja.git")
	put(t, "1", f.local, "a.txt")
	f.commit(f.local, "first")
	for _, one := range before {
		one(f)
	}
	there = f.keep()
	return f, filepath.Join(f.projects, filepath.Base(there))
}

func (f *fixture) run(directory string, args ...string) string {
	f.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = directory
	out, err := cmd.CombinedOutput()
	if err != nil {
		f.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

func (f *fixture) commit(directory, message string) string {
	f.Helper()
	f.run(directory, "add", "-A")
	f.run(directory, "commit", "-q", "--allow-empty", "-m", message)
	return f.run(directory, "rev-parse", "HEAD")
}

// moved is a change of side.
func (f *fixture) moved(from string) {
	f.Helper()
	f.flush()
	f.ok(command{Do: "git", From: from})
}

func (f *fixture) equal(got, want string) {
	f.Helper()
	if got != want {
		f.Fatalf("got %q, want %q", got, want)
	}
}

// nested makes a repository with one commit in a folder of the project.
func (f *fixture) nested(directory string) string {
	f.Helper()
	put(f.T, "1", directory, "n.txt")
	f.run(directory, "init", "-q")
	return f.commit(directory, "nested")
}

// requests counts the streams that one command opens.
func (f *fixture) requests(c command) int {
	f.Helper()
	count := func() int {
		f.mu.Lock()
		defer f.mu.Unlock()
		return len(f.streams)
	}
	before := count()
	f.ok(c)
	return count() - before
}

// clean tells that Git sees nothing to commit.
func (f *fixture) clean(directory string) {
	f.Helper()
	f.equal(f.run(directory, "status", "--porcelain"), "")
	f.run(directory, "fsck", "--strict", "--no-dangling")
}

func TestCommitsFollowTheSide(t *testing.T) {
	f, there := gitFixture(t)
	f.run(f.local, "tag", "-a", "v1", "-m", "one")
	f.moved("computer")
	f.clean(there)
	f.equal(f.run(there, "log", "--format=%an %s"), "Ana first")
	f.equal(f.run(there, "remote", "get-url", "origin"), "https://example.com/loja.git")
	f.equal(f.run(there, "rev-parse", "v1"), f.run(f.local, "rev-parse", "v1"))

	// Work there: a new branch, a commit and a change that belongs to no commit.
	f.run(there, "switch", "-q", "-c", "feature/x")
	put(t, "2", there, "b.txt")
	made := f.commit(there, "second")
	put(t, "3", there, "a.txt")
	f.moved("server")
	f.equal(f.run(f.local, "symbolic-ref", "--short", "HEAD"), "feature/x")
	f.equal(f.run(f.local, "rev-parse", "HEAD"), made)
	f.equal(f.run(f.local, "status", "--porcelain"), "M a.txt")

	// A rewritten commit and a deleted branch are not two versions of the work.
	f.run(there, "commit", "-qam", "second", "--amend")
	f.run(there, "branch", "-D", "main")
	f.moved("server")
	f.clean(f.local)
	f.equal(f.run(f.local, "for-each-ref", "--format=%(refname)", "refs/heads"), "refs/heads/feature/x")

	// Going back to a detached commit works too, and nothing changed means nothing to do.
	f.run(f.local, "checkout", "-q", "v1")
	f.moved("computer")
	f.moved("computer")
	f.clean(there)
	f.equal(f.run(there, "rev-parse", "HEAD"), f.run(f.local, "rev-parse", "v1^{}"))
}

func TestCommitsOfBothSidesKeepABranch(t *testing.T) {
	f, there := gitFixture(t)
	f.moved("computer")
	put(t, "here", f.local, "here.txt")
	here := f.commit(f.local, "here")
	f.flush()
	f.run(there, "checkout", "-q", "HEAD", "--", ".")
	put(t, "there", there, "there.txt")
	other := f.commit(there, "there")
	f.moved("server")
	f.equal(f.run(f.local, "rev-parse", "main"), here)
	f.equal(f.run(f.local, "rev-parse", "main-server"), other)
	f.equal(f.run(f.local, "symbolic-ref", "--short", "HEAD"), "main-server")
	f.moved("server")
	f.equal(f.run(f.local, "for-each-ref", "--format=%(refname:short)", "refs/heads"), "main\nmain-server")
	f.moved("computer")
	f.equal(f.run(there, "rev-parse", "main"), here)
	f.equal(f.run(there, "rev-parse", "main-server"), other)
}

func TestARecreatedRepositoryErasesNoCommit(t *testing.T) {
	f, there := gitFixture(t)
	f.run(f.local, "switch", "-q", "-c", "alone")
	alone := f.commit(f.local, "alone")
	f.run(f.local, "switch", "-q", "main")
	f.moved("computer")
	erase(t, filepath.Join(there, ".git"))
	f.run(there, "init", "-q")
	f.commit(there, "again")
	f.moved("server")
	f.equal(f.run(f.local, "rev-parse", "alone"), alone)
	f.clean(f.local)
}

func TestFilesThatStayAreNotDeletions(t *testing.T) {
	f, there := gitFixture(t)
	put(t, "KEY=1", f.local, ".env")
	f.commit(f.local, "with a key")
	f.moved("computer")
	f.clean(there)
	put(t, "2", there, "a.txt")
	f.commit(there, "work")
	f.moved("server")
	f.clean(f.local)
	f.equal(f.run(f.local, "show", "HEAD:.env"), "KEY=1")
	// A real deletion still is one.
	erase(t, filepath.Join(f.local, "a.txt"))
	f.commit(f.local, "less")
	put(t, "3", f.local, "c.txt")
	f.moved("computer")
	f.equal(f.run(there, "status", "--porcelain"), "?? c.txt")
}

func TestAMergeWaitsForItsEnd(t *testing.T) {
	f, there := gitFixture(t)
	f.moved("computer")
	f.run(f.local, "switch", "-q", "-c", "other")
	put(t, "other", f.local, "a.txt")
	f.commit(f.local, "other")
	f.run(f.local, "switch", "-q", "main")
	put(t, "main", f.local, "a.txt")
	f.commit(f.local, "main")
	if exec.Command("git", "-C", f.local, "merge", "other").Run() == nil {
		t.Fatal("no conflict")
	}
	was := f.run(there, "rev-parse", "HEAD")
	f.moved("computer")
	f.equal(f.run(there, "rev-parse", "HEAD"), was)
	f.run(there, "commit", "-q", "--allow-empty", "-m", "there")
	f.flush()
	if out := f.do(command{Do: "git", From: "server"}); out.Error != errFailed {
		t.Fatal(out)
	}
	put(t, "both", f.local, "a.txt")
	f.commit(f.local, "merged")
	f.moved("computer")
	f.equal(f.run(there, "symbolic-ref", "--short", "HEAD"), "main-computer")
	f.clean(there)
}

func TestProjectInAFolderOfItsOwnRepository(t *testing.T) {
	var main string
	f, there := gitFixture(t, func(f *fixture) {
		// The project is a second folder of a repository that uses main elsewhere.
		main = filepath.Join(filepath.Dir(f.local), "main")
		if err := os.Rename(f.local, main); err != nil {
			t.Fatal(err)
		}
		f.run(main, "worktree", "add", "-q", f.local, "-b", "side")
	})
	f.moved("computer")
	f.run(there, "switch", "-q", "main")
	put(t, "new", there, "a.txt")
	made := f.commit(there, "on main")
	f.moved("server")
	f.clean(f.local)
	f.equal(f.run(main, "status", "--porcelain"), "")
	f.equal(f.run(f.local, "symbolic-ref", "--short", "HEAD"), "main-server")
	f.equal(f.run(f.local, "rev-parse", "HEAD"), made)
	f.run(there, "switch", "-q", "side")
	f.run(there, "reset", "-q", "--hard", "main~1")
	f.moved("server")
	f.equal(f.run(f.local, "symbolic-ref", "--short", "HEAD"), "side")
}

func TestRepositoriesWithoutCommitsOrParents(t *testing.T) {
	f, _ := gitFixture(t)
	f.commit(f.local, "second")
	origin := f.local
	for name, prepare := range map[string]func(string){
		"empty":   func(dir string) { f.run(filepath.Dir(dir), "init", "-q", "-b", "start", dir) },
		"shallow": func(dir string) { f.run(filepath.Dir(dir), "clone", "-q", "--depth=1", "file://"+origin, dir) },
	} {
		dir, other := filepath.Join(t.TempDir(), name), filepath.Join(t.TempDir(), name)
		prepare(dir)
		if out, err := exec.Command("cp", "-R", dir, other).CombinedOutput(); err != nil {
			t.Fatal(string(out))
		}
		erase(t, filepath.Join(other, ".git"))
		from, err := offer(t.Context(), dir)
		if err != nil {
			t.Fatal(err)
		}
		var pack strings.Builder
		if err := give(t.Context(), dir, from, nil, &pack); err != nil {
			t.Fatal(err)
		}
		if err := take(t.Context(), other, from, nil, strings.NewReader(pack.String()), "computer"); err != nil {
			t.Fatal(name, err)
		}
		f.equal(f.run(other, "symbolic-ref", "HEAD"), f.run(dir, "symbolic-ref", "HEAD"))
		f.clean(other)
	}
}

func TestNamesFromTheOtherSideAreChecked(t *testing.T) {
	object := strings.Repeat("a", 40)
	for _, one := range []repository{
		{Head: "refs/heads/main", Refs: map[string]string{"refs/remotes/x": object}},
		{Head: "refs/heads/main", Refs: map[string]string{"refs/heads/a b": object}},
		{Head: "refs/heads/main", Refs: map[string]string{"refs/heads/a": "--help"}},
		{Head: "refs/heads/main", Shallow: []string{"x"}},
		{Head: "refs/heads/main", Settings: [][2]string{{"core.sshCommand", "x"}}},
		{Head: "HEAD"}, {}, {Detached: "x"},
	} {
		if err := take(t.Context(), t.TempDir(), one, nil, strings.NewReader(""), "server"); err == nil {
			t.Fatal(one)
		}
	}
}

func TestEveryRepositoryFollowsTheSide(t *testing.T) {
	// The inner one first, because the outer one records which commit it uses.
	folders := []string{"api/plugin", "api", "libs/deep/er"}
	for name, root := range map[string]bool{"in a repository": true, "in a folder": false} {
		t.Run(name, func(t *testing.T) {
			f, there := gitFixture(t, func(f *fixture) {
				for _, folder := range folders {
					f.nested(filepath.Join(f.local, folder))
				}
				if !root {
					erase(t, filepath.Join(f.local, ".git"))
				}
			})
			f.moved("computer")
			if _, err := os.Lstat(filepath.Join(there, ".git")); (err == nil) != root {
				t.Fatal(err)
			}
			for _, folder := range folders {
				at := filepath.Join(there, folder)
				f.equal(f.run(at, "rev-parse", "HEAD"), f.run(filepath.Join(f.local, folder), "rev-parse", "HEAD"))
				f.run(at, "fsck", "--strict", "--no-dangling")
				f.run(at, "switch", "-q", "-c", "work")
				put(t, "2", at, "n.txt")
				f.commit(at, "in "+folder)
				// Only what both had tells that this is a deletion.
				f.run(at, "branch", "-D", "main")
			}
			made := f.nested(filepath.Join(there, "new"))
			alone := f.nested(filepath.Join(f.local, "alone"))
			f.moved("server")
			for _, folder := range folders {
				at := filepath.Join(f.local, folder)
				f.equal(f.run(at, "log", "-1", "--format=%s %D"), "in "+folder+" HEAD -> work")
				f.equal(f.run(at, "status", "--porcelain", "-uno"), "")
			}
			f.clean(filepath.Join(f.local, "new"))
			f.equal(f.run(filepath.Join(f.local, "new"), "rev-parse", "HEAD"), made)
			f.equal(f.run(filepath.Join(f.local, "alone"), "rev-parse", "HEAD"), alone)
			f.want("-", there, "alone/.git/HEAD")
			for _, from := range []string{"server", "computer", "computer"} {
				f.moved(from)
			}
			for _, from := range []string{"server", "computer"} {
				if got := f.requests(command{Do: "git", From: from}); got != 1 {
					t.Fatal(from, got)
				}
			}
		})
	}
}

func TestARepositoryThatFailsStopsNoOther(t *testing.T) {
	f, there := gitFixture(t, func(f *fixture) {
		for _, folder := range []string{"a-broken", "b-waiting", "c-good"} {
			f.nested(filepath.Join(f.local, folder))
		}
	})
	f.moved("computer")
	for from, sides := range map[string][2]string{"computer": {f.local, there}, "server": {there, f.local}} {
		left, entered := sides[0], sides[1]
		put(t, "not a history", left, "a-broken/.git/HEAD")
		waiting := filepath.Join(entered, "b-waiting")
		put(t, f.run(waiting, "rev-parse", "HEAD"), waiting, ".git/MERGE_HEAD")
		late := f.commit(filepath.Join(left, "b-waiting"), "refused for now")
		made := f.commit(filepath.Join(left, "c-good"), "goes on")
		root := f.commit(left, "root")
		f.flush()
		fails := func() {
			if out := f.do(command{Do: "git", From: from}); out.Error != errFailed {
				t.Fatal(from, out)
			}
		}
		fails()
		f.equal(f.run(filepath.Join(entered, "c-good"), "rev-parse", "HEAD"), made)
		f.equal(f.run(entered, "rev-parse", "HEAD"), root)
		erase(t, filepath.Join(waiting, ".git/MERGE_HEAD"))
		fails()
		f.equal(f.run(waiting, "rev-parse", "HEAD"), late)
		put(t, "ref: refs/heads/main\n", left, "a-broken/.git/HEAD")
		f.moved(from)
	}
	f.offline.Store(true)
	if out := f.do(command{Do: "git", From: "computer"}); out.Error != errUnreachable {
		t.Fatal(out)
	}
}

func TestOnlyFoldersWithTheirOwnHistoryTravel(t *testing.T) {
	var linked string
	f, there := gitFixture(t, func(f *fixture) {
		linked = filepath.Join(f.local, "linked")
		f.run(f.local, "worktree", "add", "-q", linked, "-b", "side")
		put(t, "/dist\n", f.local, ".gitignore")
		f.nested(filepath.Join(f.local, "dist/lib"))
		f.nested(filepath.Join(f.local, "node_modules/lib"))
	})
	// The same folder on both sides, although no file of it travels.
	ignored := f.nested(filepath.Join(there, "dist/lib"))
	f.moved("computer")
	f.want("-", there, "linked/.git")
	f.want("-", there, "node_modules/lib/n.txt")
	f.equal(f.run(filepath.Join(there, "dist/lib"), "rev-parse", "HEAD"), ignored)

	// A history made there has no place in a folder that uses the one of another.
	was := f.run(f.local, "for-each-ref")
	f.nested(filepath.Join(there, "linked"))
	f.commit(filepath.Join(there, "dist/lib"), "there")
	f.moved("server")
	f.equal(f.run(f.local, "for-each-ref"), was)
	f.equal(f.run(linked, "symbolic-ref", "--short", "HEAD"), "side")
	f.equal(f.run(filepath.Join(f.local, "dist/lib"), "log", "--format=%s"), "nested")
}

// TestFoldersNamedByTheServerAreChecked replaces the server by one that lies.
func TestFoldersNamedByTheServerAreChecked(t *testing.T) {
	f, there := gitFixture(t, func(f *fixture) {
		put(t, "1", f.local, "honest/a.txt")
		put(t, "1", f.local, "lost/a.txt")
		put(t, "1", f.local, "node_modules/lib/a.txt")
		put(t, "1", filepath.Dir(f.local), "outside/a.txt")
	})
	f.flush()
	if err := os.Symlink(filepath.Join(filepath.Dir(f.local), "outside"), filepath.Join(f.local, "link")); err != nil {
		t.Fatal(err)
	}
	put(t, "1", f.local, ".git/modules/x/a.txt")
	names := map[string]summary{}
	for _, name := range []string{
		"honest", "lost", "", "/", "..", "../outside", "honest/../../outside", "honest/", "./honest", "HONEST", "missing", "link", "link/x", "honest/a.txt",
		".git", ".git/modules/x", ".GIT/modules/x", "node_modules/lib", "Node_Modules/lib", filepath.Join(filepath.Dir(f.local), "outside"), `..\outside`,
	} {
		names[name] = summary{Sum: "x"}
	}
	var mu sync.Mutex
	var asked []string
	liar := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		conn, in, err := http.NewResponseController(w).Hijack()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_, _ = io.WriteString(conn, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: verboo-files\r\n\r\n")
		var got request
		if readLine(in, &got) != nil || writeLine(conn, response{}) != nil {
			return
		}
		if got.Do == "git-state" {
			_ = writeLine(conn, response{Repositories: names})
			return
		}
		mu.Lock()
		asked = append(asked, got.Folder)
		mu.Unlock()
		if got.Folder != "lost" {
			_ = writeLine(conn, response{Error: errFailed})
		}
	}))
	liar.TLS = &tls.Config{MinVersion: tls.VersionTLS13}
	liar.StartTLS()
	defer liar.Close()
	f.access.Address = liar.Listener.Addr().String()
	// A connection that ended explains more than what the server refused.
	if out := f.do(command{Do: "git", From: "server"}); out.Error != errUnreachable {
		t.Fatal(out)
	}
	mu.Lock()
	defer mu.Unlock()
	if slices.Sort(asked); !slices.Equal(asked, []string{"honest", "lost"}) {
		t.Fatalf("%q", asked)
	}
	f.want("-", there, "honest/.git/HEAD")
}

func TestTheServerChecksFoldersToo(t *testing.T) {
	f := setup(t)
	put(t, "1", f.local, "a/b.txt")
	directory := f.keep()
	f.flush()
	if err := os.Symlink(filepath.Dir(f.local), filepath.Join(directory, "link")); err != nil {
		t.Fatal(err)
	}
	accepts := func(do, folder string) bool {
		near, far := net.Pipe()
		defer func() { _ = near.Close() }()
		go func() { _ = serve(far, f.projects, logging.NewLogger(logging.LevelDisabled, io.Discard)) }()
		var out response
		ask := request{Protocol: protocol, Do: do, Directory: directory, Identity: identity, Folder: folder}
		if err := errors.Join(writeLine(near, ask), readLine(near, &out)); err != nil {
			t.Fatal(err)
		}
		return out.Error == ""
	}
	for _, do := range []string{"git-give", "git-take"} {
		for _, folder := range []string{"", "..", "../other", "/", "link", "link/local", "a/b.txt", "missing"} {
			if accepts(do, folder) {
				t.Fatalf("%s %q", do, folder)
			}
		}
		if !accepts(do, "a") || !accepts(do, ".") {
			t.Fatal(do)
		}
	}
}

func TestNothingThatGitTrustsArrives(t *testing.T) {
	f := setup(t)
	put(t, "1", f.local, "a.txt")
	there := f.keep()
	put(t, "!.git\n!.GIT\n!*\n", there, ".gitignore")
	hostile := []string{
		".GIT/config", "a/.Git/config", "b/.git", "c/GIT~1/config",
		"d/.g\u200cit/config", "e/\ufeff.git/config", "f/.git\u200d\u200d/config",
	}
	if runtime.GOOS != "windows" {
		// Windows finds .git under these names too, and cannot create them.
		hostile = append(hostile, "g/.git /config", "h/.git./config")
	}
	for _, path := range hostile {
		put(t, "x", there, path)
	}
	kept := []string{".github/x.yml", ".gitattributes", "\u200fa.png", "digit~1.txt"}
	for _, path := range kept {
		put(t, "1", there, path)
	}
	f.flush()
	// The rules that came from there apply from now on.
	f.keep()
	f.flush()
	for _, path := range kept {
		f.want("1", f.local, path)
	}
	for _, path := range hostile {
		f.want("-", f.local, path)
	}
}

func TestAnInvalidHistoryIsNotReplacedByAnother(t *testing.T) {
	f, _ := gitFixture(t)
	parent := "a:b" // It splits the list of folders where Git stops looking.
	if runtime.GOOS == "windows" {
		parent = "a"
	}
	at := filepath.Join(f.local, parent, "hostile")
	f.run(f.local, "init", "-q", "--bare", at)
	ran := filepath.Join(t.TempDir(), "ran")
	f.run(at, "config", "core.fsmonitor", "touch "+ran)
	if err := os.Mkdir(filepath.Join(at, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if out, err := inspect(t.Context(), at); err == nil {
		t.Fatal(out)
	}
	erase(t, filepath.Join(at, "HEAD"))
	if out, err := inspect(t.Context(), at); err == nil {
		t.Fatal(out)
	}
	if _, err := os.Lstat(ran); err == nil {
		t.Fatal("a program of the repository ran")
	}
}

func TestSettingsOfARepositoryRunNothing(t *testing.T) {
	f, there := gitFixture(t, func(f *fixture) { f.nested(filepath.Join(f.local, "own")) })
	f.moved("computer")
	own, ran := filepath.Join(f.local, "own"), filepath.ToSlash(filepath.Join(t.TempDir(), "ran"))
	put(t, "#!/bin/sh\ntouch '"+ran+"'\n", own, ".git/hooks/reference-transaction")
	if err := os.Chmod(filepath.Join(own, ".git/hooks/reference-transaction"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Only this version has hooks in the settings and no way to turn them all off.
	if !strings.HasPrefix(f.run(own, "version"), "git version 2.54.") {
		for _, event := range []string{"reference-transaction", "post-index-change"} {
			f.run(own, "config", "--add", "hook.x.event", event)
		}
		f.run(own, "config", "hook.x.command", "touch '"+ran+"'")
	}
	f.run(own, "config", "core.fsmonitor", "touch '"+ran+"'")
	put(t, "2", there, "own/n.txt")
	made := f.commit(filepath.Join(there, "own"), "there")
	f.moved("server")
	if _, err := os.Lstat(ran); err == nil {
		t.Fatal("a program of the repository ran")
	}
	erase(t, filepath.Join(own, ".git/config"))
	f.equal(f.run(own, "rev-parse", "HEAD"), made)
}

func TestAnInterruptedFirstCopyChangesNothing(t *testing.T) {
	f, there := gitFixture(t, func(f *fixture) {
		f.run(f.local, "tag", "v1")
		f.run(f.local, "branch", "merged")
	})
	f.moved("computer")
	was := f.run(f.local, "for-each-ref")
	erase(t, filepath.Join(there, ".git"))
	f.run(there, "init", "-q", "-b", "other")
	for range 2 {
		f.moved("server")
		f.equal(f.run(f.local, "for-each-ref"), was)
		f.equal(f.run(f.local, "symbolic-ref", "--short", "HEAD"), "main")
	}
	f.moved("computer")
	f.equal(f.run(there, "for-each-ref"), was)
	f.clean(there)
}

func TestALineThatIsTooLongIsNotSent(t *testing.T) {
	var out strings.Builder
	if err := writeLine(&out, strings.Repeat("a", maxLine)); !errors.Is(err, errLong) || out.Len() > 0 {
		t.Fatal(err, out.Len())
	}
}
