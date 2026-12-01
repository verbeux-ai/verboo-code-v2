/** A source the desktop owner can inspect before installing a skill bundle. */
export type PluginSource =
  | { kind: 'catalog'; id: string }
  | { kind: 'github'; url: string }
  | { kind: 'folder'; path: string }
  | { kind: 'npm'; spec: string }

/** The same source can be installed independently in each project and the profile. */
export type PluginScope = { kind: 'profile' } | { kind: 'project'; workspaceId: string }

export type PluginCatalogMcp =
  | { transport: 'streamable-http'; url: string; header?: string }
  | { transport: 'stdio'; command: string; args: string[] }

export interface PluginCatalogEntry {
  id: string
  title: string
  url: string
  version?: string
  installs?: number
  adapted?: boolean
  mcp?: PluginCatalogMcp
}

export interface PluginSkill {
  name: string
  description: string
}

export interface PluginDetails {
  title: string
  source: string
  revision?: string
  version?: string
  skills: PluginSkill[]
}

export interface PluginPreview extends PluginDetails {
  token: string
}

export interface InstalledPlugin extends PluginDetails {
  id: string
  scope: PluginScope
}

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

export type PluginResult<T> = { ok: true; value: T } | { ok: false; code: PluginErrorCode }
