/** A source the desktop owner can inspect before installing a skill bundle. */
export type PluginSource =
  | { kind: 'catalog'; id: string }
  | { kind: 'github'; url: string }
  | { kind: 'folder'; path: string }
  | { kind: 'npm'; spec: string }

/** The same source can be installed independently in each project and the profile. */
export type PluginScope = { kind: 'profile' } | { kind: 'project'; workspaceId: string }

/** Transport configuration for a curated MCP connection. */
export type PluginCatalogMcp =
  | { transport: 'streamable-http'; url: string; header?: string }
  | { transport: 'stdio'; command: string; args: string[] }

/** Public metadata for a curated plugin. */
export interface PluginCatalogEntry {
  id: string
  title: string
  url: string
  version?: string
  installs?: number
  adapted?: boolean
  mcp?: PluginCatalogMcp
}

/** Display metadata for a skill included in a plugin. */
export interface PluginSkill {
  name: string
  description: string
}

/** Source and skill metadata shared by previews and installations. */
export interface PluginDetails {
  title: string
  source: string
  revision?: string
  version?: string
  skills: PluginSkill[]
}

/** Reviewed source metadata with a token for installing its staged files. */
export interface PluginPreview extends PluginDetails {
  token: string
}

/** A stored skill bundle and the scope that can use it. */
export interface InstalledPlugin extends PluginDetails {
  id: string
  scope: PluginScope
}

/** Failure codes the client can translate into actionable messages. */
export type PluginErrorCode =
  | 'invalid-source'
  | 'source-unavailable'
  | 'integrity-mismatch'
  | 'too-large'
  | 'no-skills'
  | 'duplicate-skill'
  | 'preview-expired'
  | 'project-unavailable'
  | 'plugin-limit'
  | 'already-installed'
  | 'storage-error'

/** Success or failure returned by a plugin operation. */
export type PluginResult<T> = { ok: true; value: T } | { ok: false; code: PluginErrorCode }
