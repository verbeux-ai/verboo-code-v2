/** Every Remote endpoint that this application asks of a customer server. The engine there offers these and no other. */

/** Calls that the side running a conversation answers. Every other one belongs to this computer. */
export const FOLLOWING: ReadonlySet<string> = new Set([
  'session/page', 'session/events', 'session/observeEvent', 'session/observeProjections', 'session/state', 'session/observeState',
  'session/wait', 'session/follow', 'session/projections', 'session/attachment', 'session/prompt', 'session/updateQueue',
  'session/cancel', 'session/rename', 'session/selectModel',
  'commands/list', 'commands/execute', 'fileUploads/upload', 'fileReferences/list', 'skills/list', 'toolResults/watch',
  'userQuestions/answer', 'userQuestions/attachWait', 'agentPresets/select', 'agentTeams/setEnabled',
  'subagents/interruptByUser', 'subagents/prompt',
  'goals/get', 'goals/clear', 'goals/complete', 'goals/create', 'goals/edit', 'goals/pause', 'goals/resume',
  'job/follow', 'job/kill', 'job/list',
  'terminal/attach', 'terminal/close', 'terminal/create', 'terminal/environment', 'terminal/list', 'terminal/rename', 'terminal/retain',
  'terminal/shells',
  'workspaceFiles/changes', 'workspaceFiles/list', 'workspaceFiles/read', 'workspaceFiles/readBytes', 'workspaceFiles/stat',
])
/** Choices about a conversation that both sides must know. */
export const SHARED: ReadonlySet<string> = new Set(['workspace/deleteSession', 'workspace/archiveSession', 'workspace/unarchiveSession'])

/** Calls about schedules that this computer and the servers answer together. */
export const SCHEDULES: ReadonlySet<string> = new Set([
  'schedule/catalog', 'schedule/deleteInactive', 'schedule/edit', 'schedule/history', 'schedule/run',
])

const OWN = [
  '$events', '$events/result', 'schedule/adopt', 'schedule/catalog', 'schedule/drop', 'schedule/stored', 'session/list', 'session/control', 'workspace/deleteSession',
  'sessionTransfer/bytes', 'sessionTransfer/changes', 'sessionTransfer/describe', 'sessionTransfer/interrupt', 'sessionTransfer/missing',
  'sessionTransfer/open', 'sessionTransfer/read', 'sessionTransfer/release', 'sessionTransfer/store', 'sessionTransfer/take',
  'sessionTransfer/working', 'sessionTransfer/write',
] as const
/** An endpoint that this computer uses for itself, not for one of its pages. */
export type OwnEndpoint = typeof OWN[number]

/** All of them, sorted. The server bundle lists the same ones. */
export const CLOUD_ENDPOINTS: readonly string[] = [
  ...new Set([...FOLLOWING, ...SHARED, ...OWN, 'schedule/edit', 'schedule/history', 'schedule/run']),
].sort()
