package main

import (
	"context"
	"maps"
	"slices"

	"github.com/mutagen-io/mutagen/pkg/logging"
	"github.com/mutagen-io/mutagen/pkg/synchronization"
	"github.com/mutagen-io/mutagen/pkg/synchronization/core"
	"github.com/mutagen-io/mutagen/pkg/url"
)

func init() {
	synchronization.ProtocolHandlers[url.Protocol_Local] = guard{synchronization.ProtocolHandlers[url.Protocol_Local]}
}

// guard keeps an emptied folder from erasing the other one. The library already
// halts when the folder had two entries or more, and a small project can have
// everything in one.
type guard struct {
	synchronization.ProtocolHandler
}

func (g guard) Connect(
	ctx context.Context, logger *logging.Logger, at *url.URL, prompter, session string, version synchronization.Version,
	configuration *synchronization.Configuration, alpha bool,
) (synchronization.Endpoint, error) {
	endpoint, err := g.ProtocolHandler.Connect(ctx, logger, at, prompter, session, version, configuration, alpha)
	if err != nil {
		return nil, err
	}
	return &guarded{Endpoint: endpoint}, nil
}

type guarded struct {
	synchronization.Endpoint
	// emptied tells that the last scan hid the folder.
	emptied bool
}

// Scan reports a folder that lost its only entry as one that is not there, which
// halts the library before it erases the other side. The folder still counts, so
// the state can tell both apart.
func (g *guarded) Scan(ctx context.Context, before *core.Entry, full bool) (*core.Snapshot, error, bool) {
	found, err, again := g.Endpoint.Scan(ctx, before, full)
	g.emptied = err == nil && len(before.GetContents()) == 1 && found.Content != nil &&
		found.Content.Kind == core.EntryKind_Directory && len(found.Content.Contents) == 0
	if g.emptied {
		found = &core.Snapshot{PreservesExecutability: found.PreservesExecutability, DecomposesUnicode: found.DecomposesUnicode, Directories: 1}
	}
	return found, err, again
}

// Transition fills a folder that the scan hid. When the other side has something
// new the library does not halt, and it would create the folder again.
func (g *guarded) Transition(ctx context.Context, changes []*core.Change) ([]*core.Entry, []*core.Problem, bool, error) {
	if !g.emptied || len(changes) != 1 || changes[0].Path != "" || changes[0].New == nil || changes[0].New.Kind != core.EntryKind_Directory {
		return g.Endpoint.Transition(ctx, changes)
	}
	names := slices.Sorted(maps.Keys(changes[0].New.Contents))
	inside := make([]*core.Change, len(names))
	for i, name := range names {
		inside[i] = &core.Change{Path: name, New: changes[0].New.Contents[name]}
	}
	done, problems, missing, err := g.Endpoint.Transition(ctx, inside)
	if err != nil {
		return nil, problems, missing, err
	}
	root := &core.Entry{Kind: core.EntryKind_Directory, Contents: map[string]*core.Entry{}}
	for i, name := range names {
		if done[i] != nil {
			root.Contents[name] = done[i]
		}
	}
	return []*core.Entry{root}, problems, missing, nil
}
