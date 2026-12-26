package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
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
	if err := os.RemoveAll(filepath.Join(there, ".git")); err != nil {
		t.Fatal(err)
	}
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
	if err := os.Remove(filepath.Join(f.local, "a.txt")); err != nil {
		t.Fatal(err)
	}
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
		if err := os.RemoveAll(filepath.Join(other, ".git")); err != nil {
			t.Fatal(err)
		}
		from, err := inspect(t.Context(), dir)
		if err != nil {
			t.Fatal(err)
		}
		var pack strings.Builder
		if err := give(t.Context(), dir, nil, &pack); err != nil {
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
