package main

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/mutagen-io/mutagen/pkg/selection"
	"github.com/mutagen-io/mutagen/pkg/synchronization"
	"github.com/mutagen-io/mutagen/pkg/synchronization/core"
	"github.com/mutagen-io/mutagen/pkg/synchronization/rsync"
)

// project is what the application shows about one project.
type project struct {
	Project string `json:"project"`
	// State is connecting, working, same, emptied or missing.
	State string `json:"state"`
	// Side is computer or server, where the folder was emptied or is missing.
	Side string `json:"side,omitempty"`
	// Step is checking, sending, receiving or saving while it is working.
	Step string `json:"step,omitempty"`
	// Files counts the ones that one side already has of AllFiles, the whole project, whose bytes are Size.
	Files    uint64 `json:"files,omitempty"`
	AllFiles uint64 `json:"allFiles,omitempty"`
	Size     uint64 `json:"size,omitempty"`
	// Copied counts the bytes of every file copied in this step.
	Copied uint64 `json:"copied,omitempty"`
	// Path is the file being copied, with Received of its Expected bytes.
	Path      string     `json:"path,omitempty"`
	Received  uint64     `json:"received,omitempty"`
	Expected  uint64     `json:"expected,omitempty"`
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

// stopped tells what keeps both sides from being the same. Only a finished
// cycle knows whether every file fitted.
func (p project) stopped(finished bool) error {
	if p.State == "emptied" || p.State == "missing" {
		return failure(p.State)
	}
	if finished && slices.ContainsFunc(p.Problems, func(one problem) bool { return one.Reason == errFull }) {
		return failure(errFull)
	}
	return nil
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
			// Nothing happens to a paused one until it is kept again.
			if !state.Session.Paused {
				projects = append(projects, describe(state))
			}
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
		if state.AlphaState.Directories > 0 && state.BetaState.Directories > 0 {
			out.State = "emptied"
		}
	case synchronization.Status_Watching:
		if state.SuccessfulCycles > 0 {
			out.State = "same"
		}
	case synchronization.Status_Scanning, synchronization.Status_WaitingForRescan, synchronization.Status_Reconciling:
		out.Step = "checking"
	case synchronization.Status_StagingAlpha:
		out.Step = "receiving"
		out.progress(state.BetaState, state.AlphaState.StagingProgress)
	case synchronization.Status_StagingBeta:
		out.Step = "sending"
		out.progress(state.AlphaState, state.BetaState.StagingProgress)
	case synchronization.Status_Transitioning, synchronization.Status_Saving:
		out.Step = "saving"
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

// progress tells how much of the whole project is there. What an interrupted
// copy left behind is not expected again, so the count only grows.
func (p *project) progress(from *synchronization.EndpointState, at *rsync.ReceiverState) {
	if at == nil {
		return
	}
	missing := at.ExpectedFiles - min(at.ReceivedFiles, at.ExpectedFiles)
	p.AllFiles, p.Size = max(from.Files, missing), from.TotalFileSize
	p.Files = p.AllFiles - missing
	p.Copied, p.Path, p.Expected = at.TotalReceivedSize, at.Path, at.ExpectedSize
	// A file that just began still tells the bytes of the one before.
	p.Received = min(at.ReceivedSize, at.ExpectedSize)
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
		"no space left": errFull, "not enough space": errFull, "disk quota": errFull,
		"permission denied": "permission", "access is denied": "permission",
		"invalid symbolic link": "link", "unsupported content": "unsupported",
	} {
		if strings.Contains(strings.ToLower(text), part) {
			return code
		}
	}
	return "failed"
}
