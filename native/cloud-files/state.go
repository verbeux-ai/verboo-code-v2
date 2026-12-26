package main

import (
	"context"
	"strings"
	"time"

	"github.com/mutagen-io/mutagen/pkg/selection"
	"github.com/mutagen-io/mutagen/pkg/synchronization"
	"github.com/mutagen-io/mutagen/pkg/synchronization/core"
)

// project is what the application shows about one project.
type project struct {
	Project string `json:"project"`
	// State is connecting, working, same, emptied or missing.
	State string `json:"state"`
	// Side is computer or server, where the folder was emptied or is missing.
	Side string `json:"side,omitempty"`
	// Received and Expected count bytes of the transfer in progress.
	Received  uint64     `json:"received,omitempty"`
	Expected  uint64     `json:"expected,omitempty"`
	Files     uint64     `json:"files,omitempty"`
	AllFiles  uint64     `json:"allFiles,omitempty"`
	Conflicts []conflict `json:"conflicts"`
	Problems  []problem  `json:"problems"`
	// More counts conflicts and problems left out of the lists.
	More uint64 `json:"more,omitempty"`
}

type conflict struct {
	Path string `json:"path"`
	// Computer and Server are changed or deleted.
	Computer string `json:"computer"`
	Server   string `json:"server"`
}

type problem struct {
	Path   string `json:"path"`
	Side   string `json:"side"`
	Reason string `json:"reason"`
}

// watch tells the state of every project whenever one changes.
func (h *host) watch(ctx context.Context) {
	var index uint64
	for {
		next, states, err := h.manager.List(ctx, &selection.Selection{All: true}, index)
		if err != nil {
			return
		}
		index = next
		projects := make([]project, 0, len(states))
		for _, state := range states {
			projects = append(projects, describe(state))
		}
		h.tell(struct {
			Projects []project `json:"projects"`
		}{projects})
		select {
		case <-ctx.Done():
			return
		case <-time.After(stateEvery):
		}
	}
}

func describe(state *synchronization.State) project {
	out := project{Project: state.Session.Beta.Parameters["identity"], State: "working", Conflicts: []conflict{}, Problems: []problem{}}
	switch state.Status {
	case synchronization.Status_Disconnected, synchronization.Status_ConnectingAlpha, synchronization.Status_ConnectingBeta:
		out.State = "connecting"
	case synchronization.Status_HaltedOnRootEmptied:
		out.State = "emptied"
	case synchronization.Status_HaltedOnRootDeletion, synchronization.Status_HaltedOnRootTypeChange:
		out.State = "missing"
	case synchronization.Status_Watching:
		if state.SuccessfulCycles > 0 {
			out.State = "same"
		}
	case synchronization.Status_StagingAlpha:
		out.progress(state.AlphaState)
	case synchronization.Status_StagingBeta:
		out.progress(state.BetaState)
	}
	if out.State == "emptied" || out.State == "missing" {
		out.Side = "server"
		if state.AlphaState.Files+state.AlphaState.SymbolicLinks == 0 {
			out.Side = "computer"
		}
	}
	for _, one := range state.Conflicts {
		if len(out.Conflicts) == maxListed {
			out.More++
			continue
		}
		out.Conflicts = append(out.Conflicts, conflict{Path: one.Root, Computer: happened(one.AlphaChanges), Server: happened(one.BetaChanges)})
	}
	out.More += state.ExcludedConflicts
	for side, endpoint := range map[string]*synchronization.EndpointState{"computer": state.AlphaState, "server": state.BetaState} {
		out.More += endpoint.ExcludedScanProblems + endpoint.ExcludedTransitionProblems
		for _, one := range append(endpoint.ScanProblems, endpoint.TransitionProblems...) {
			if len(out.Problems) == maxListed {
				out.More++
				continue
			}
			out.Problems = append(out.Problems, problem{Path: one.Path, Side: side, Reason: reason(one.Error)})
		}
	}
	return out
}

func (p *project) progress(endpoint *synchronization.EndpointState) {
	if at := endpoint.StagingProgress; at != nil {
		p.Files, p.AllFiles = at.ReceivedFiles, at.ExpectedFiles
		p.Received, p.Expected = at.ReceivedSize, at.ExpectedSize
	}
}

func happened(changes []*core.Change) string {
	for _, change := range changes {
		if change.New != nil {
			return "changed"
		}
	}
	return "deleted"
}

// reason reduces an error of the file system to what the application explains.
func reason(text string) string {
	for part, code := range map[string]string{
		"no space left": "full", "not enough space": "full", "disk quota": "full",
		"permission denied": "permission", "access is denied": "permission",
		"invalid symbolic link": "link", "unsupported content": "unsupported",
	} {
		if strings.Contains(strings.ToLower(text), part) {
			return code
		}
	}
	return "failed"
}
