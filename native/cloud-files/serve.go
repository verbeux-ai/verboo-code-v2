package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/mutagen-io/mutagen/pkg/logging"
	"github.com/mutagen-io/mutagen/pkg/synchronization/endpoint/remote"
)

// projectsRoot is the volume that the server keeps for projects.
const projectsRoot = "/projects"

var identityPattern = regexp.MustCompile(`^[0-9a-f-]{36}$`)

// serve answers one stream inside the customer's environment.
func serve(stream io.ReadWriteCloser, root string, logger *logging.Logger) error {
	defer func() { _ = stream.Close() }()
	var in request
	if err := readLine(stream, &in); err != nil {
		return err
	}
	name, ok := strings.CutPrefix(in.Directory, root+"/")
	if in.Protocol != protocol {
		return writeLine(stream, response{Error: errUnsupported})
	}
	if !ok || name == "" || strings.HasPrefix(name, ".") || strings.ContainsAny(name, "/\x00\n") || !identityPattern.MatchString(in.Identity) {
		return writeLine(stream, response{Error: errInvalid})
	}
	// Beside the projects, so that a project never carries what belongs to this program.
	records := filepath.Join(root, ".verboo")
	fresh, err := claim(records, name, in.Directory, in.Identity, in.Do == "claim")
	if err != nil {
		code := errFailed
		if errors.Is(err, errDirectoryTaken) {
			code = errTaken
		} else if errors.Is(err, errDirectoryUnclaimed) {
			code = errUnclaimed
		}
		return errors.Join(err, writeLine(stream, response{Error: code}))
	}
	switch in.Do {
	case "claim":
		return writeLine(stream, response{Fresh: fresh})
	case "sync":
		if err := os.Setenv("MUTAGEN_DATA_DIRECTORY", filepath.Join(records, "state")); err != nil {
			return err
		}
		if err := writeLine(stream, response{}); err != nil {
			return err
		}
		return remote.ServeEndpoint(logger, stream)
	case "set-aside":
		if err := setAside(in.Directory, filepath.Join(records, "replaced", name), in.Paths, time.Now()); err != nil {
			return errors.Join(err, writeLine(stream, response{Error: errFailed}))
		}
		return writeLine(stream, response{})
	case "beside":
		copies, err := besideIt(in.Directory, in.Paths)
		if err != nil {
			return errors.Join(err, writeLine(stream, response{Error: errFailed}))
		}
		return writeLine(stream, response{Copies: copies})
	case "git-state", "git-give", "git-take":
		return serveGit(stream, in)
	default:
		return writeLine(stream, response{Error: errInvalid})
	}
}

// serveGit accepts a request before it looks at the repositories, which may take
// longer than the computer waits for the first answer.
func serveGit(stream io.ReadWriter, in request) error {
	ctx := context.Background()
	if in.Do == "git-state" {
		if err := writeLine(stream, response{}); err != nil {
			return err
		}
		folders := in.Paths
		if len(folders) == 0 {
			folders = repositories(in.Directory)
		}
		return writeLine(stream, response{Repositories: summarize(ctx, in.Directory, folders)})
	}
	directory, err := locate(in.Directory, in.Folder)
	if err == nil {
		err = writeLine(stream, response{})
	}
	if err == nil && in.Do == "git-give" {
		return serveGive(ctx, stream, directory, in.Has)
	}
	if err == nil {
		err = serveTake(ctx, stream, directory, in)
	}
	if err != nil {
		return errors.Join(err, writeLine(stream, response{Error: errFailed}))
	}
	return writeLine(stream, response{})
}

// serveGive offers what the server has and sends its objects.
func serveGive(ctx context.Context, stream io.Writer, directory string, has []string) error {
	own, err := offer(ctx, directory)
	if err == nil {
		err = writeLine(stream, response{Git: &own})
	}
	if err != nil {
		return errors.Join(err, writeLine(stream, response{Error: errFailed}))
	}
	out := parts{stream}
	if err := give(ctx, directory, own, has, out); err != nil {
		return err
	}
	return out.end()
}

// serveTake tells what the server has and receives what it does not.
func serveTake(ctx context.Context, stream io.ReadWriter, directory string, in request) error {
	if in.Git == nil {
		return errors.New("nothing to take")
	}
	own, err := inspect(ctx, directory)
	if err == nil {
		err = writeLine(stream, response{Git: &own})
	}
	if err != nil {
		return err
	}
	return take(ctx, directory, *in.Git, in.Common, &joined{r: stream}, "computer")
}

var (
	errDirectoryTaken     = errors.New("the directory belongs to another project")
	errDirectoryUnclaimed = errors.New("the server has nothing of this project")
)

// claim gives a directory to a project. A directory with files that nobody
// claimed is somebody's work, so it is never taken over. Only an explicit claim
// may start one, so that a server installed again is noticed.
func claim(records, name, directory, identity string, start bool) (fresh bool, err error) {
	mark := filepath.Join(records, name+".project")
	owner, err := os.ReadFile(mark)
	switch {
	case err == nil && string(owner) == identity:
	case err == nil:
		return false, errDirectoryTaken
	case !errors.Is(err, os.ErrNotExist):
		return false, err
	case !start:
		return false, errDirectoryUnclaimed
	default:
		inside, err := os.ReadDir(directory)
		if err == nil && len(inside) > 0 {
			return false, errDirectoryTaken
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return false, err
		}
		if err := os.MkdirAll(records, 0o700); err != nil {
			return false, err
		}
		file, err := os.OpenFile(mark, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if errors.Is(err, os.ErrExist) {
			return false, errDirectoryTaken
		}
		if err != nil {
			return false, err
		}
		_, err = file.WriteString(identity)
		if err := errors.Join(err, file.Close()); err != nil {
			return false, errors.Join(err, os.Remove(mark))
		}
		fresh = true
	}
	return fresh, os.MkdirAll(directory, 0o755)
}

// setAside moves the losing version of a conflict away instead of erasing it.
func setAside(directory, replaced string, paths []string, now time.Time) error {
	kept := filepath.Join(replaced, now.UTC().Format("20060102-150405.000"))
	for _, path := range paths {
		path = filepath.FromSlash(path)
		if err := within(directory, path); err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(filepath.Join(kept, path)), 0o700); err != nil {
			return err
		}
		if err := move(filepath.Join(directory, path), filepath.Join(kept, path)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

// besideIt gives the losing version of a conflict a name of its own in the same
// folder, so both versions exist on both sides and somebody can join them.
func besideIt(directory string, paths []string) ([]string, error) {
	var out []string
	for _, path := range paths {
		if err := within(directory, filepath.FromSlash(path)); err != nil {
			return out, err
		}
		stem, extension := path, filepath.Ext(path)
		if name := filepath.Base(filepath.FromSlash(path)); extension == name {
			extension = ""
		}
		stem = strings.TrimSuffix(stem, extension)
		for next := 1; ; next++ {
			other := stem + ".conflict" + extension
			if next > 1 {
				other = fmt.Sprintf("%s.conflict-%d%s", stem, next, extension)
			}
			to := filepath.Join(directory, filepath.FromSlash(other))
			if _, err := os.Lstat(to); err == nil {
				continue
			} else if !errors.Is(err, os.ErrNotExist) {
				return out, err
			}
			if err := os.Rename(filepath.Join(directory, filepath.FromSlash(path)), to); err != nil {
				return out, err
			}
			out = append(out, other)
			break
		}
	}
	return out, nil
}

// within refuses paths that lead out of the project.
func within(directory, path string) error {
	if path == "." || !filepath.IsLocal(path) {
		return errors.New("the path is outside the project")
	}
	// A folder replaced by a link would lead somewhere else.
	for parent := filepath.Dir(path); parent != "."; parent = filepath.Dir(parent) {
		info, err := os.Lstat(filepath.Join(directory, parent))
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return errors.New("the path goes through a link")
		}
	}
	return nil
}

// move also works when the two places are on different disks.
func move(from, to string) error {
	if err := os.Rename(from, to); err == nil || errors.Is(err, os.ErrNotExist) {
		return err
	}
	info, err := os.Lstat(from)
	if err != nil {
		return err
	}
	switch {
	case info.IsDir():
		err = os.CopyFS(to, os.DirFS(from))
	case info.Mode()&os.ModeSymlink != 0:
		var target string
		if target, err = os.Readlink(from); err == nil {
			err = os.Symlink(target, to)
		}
	default:
		err = copyFile(from, to, info.Mode().Perm())
	}
	if err != nil {
		return err
	}
	return os.RemoveAll(from)
}

func copyFile(from, to string, mode os.FileMode) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	return errors.Join(err, out.Close())
}
