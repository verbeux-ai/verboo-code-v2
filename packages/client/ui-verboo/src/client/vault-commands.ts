/** Carries the commands of the vault screens to the Host. */
import type { Context } from '@deepseek-ai/cordis'
import type { VaultResult } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { CloudMode } from './cloud.ts'
import type { ServerRequestInjected } from './ServerRequestCard.tsx'
import type { VaultActions } from './vault.ts'

type Called<Value> = Promise<{ readonly ok: true; readonly value: VaultResult<Value> } | { readonly ok: false }>

/** A Host that does not answer is the same to the user as a server that does not. */
async function settle<Value>(called: Called<Value>): Promise<VaultResult<Value>> {
  const result = await called
  return result.ok ? result.value : { ok: false, code: 'server-unreachable' }
}

/**
 * Give the vault page its commands.
 * @param ctx - window services.
 * @param cloud - where each project works.
 * @returns the commands, which never reject.
 */
export function vaultActions(ctx: Pick<Context, 'remote'>, cloud: Pick<CloudMode, 'projectsOn'>): VaultActions {
  const { verboo } = ctx.remote
  return {
    listVault: (server, signal) => settle(verboo.listVault(server, signal)),
    addVaultItem: (server, item) => settle(verboo.addVaultItem(server, item)),
    editVaultItem: (server, id, change) => settle(verboo.editVaultItem(server, id, change)),
    removeVaultItem: (server, id) => settle(verboo.removeVaultItem(server, id)),
    listVaultUses: (server, id, signal) => settle(verboo.listVaultUses(server, id, signal)),
    importVault: (server, text) => settle(verboo.importVault(server, text)),
    vaultProjects: cloud.projectsOn,
  }
}

/**
 * Give the request of one conversation its way to the vault.
 * @param ctx - window services.
 * @param sessionId - conversation that asked.
 * @returns the command, which never rejects.
 */
export function vaultAnswer(ctx: Pick<Context, 'remote'>, sessionId: SessionId): ServerRequestInjected['saveSecret'] {
  return item => settle(ctx.remote.verboo.answerVaultRequest(sessionId, item))
}
