/**
 * Composer blocks: the one way another plugin stops a session's input.
 *
 * The composer cannot read the plugins that would know — the dependency runs
 * ui-model-selection → ui-conversation, never back — so a blocker pushes here and the
 * bar reads its own session's store. A block carries the localized reason it
 * exists, because the plugin that raised it owns that copy; the composer only
 * knows how to render an inert textarea with a placeholder, exactly as it
 * already does for a session with no workspace.
 *
 * This is an affordance, not enforcement: the Host refuses a prompt it cannot
 * route regardless of what any client disables.
 */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ComposerBlock, ComposerBlocks } from '../contract/composer-blocks.ts'

const defaultOwner = Symbol('default composer block')

/** The per-session composer-block registry (one instance per plugin fiber). */
export class ComposerBlockRegistry implements ComposerBlocks {
  private readonly stores = new Map<SessionId, SnapshotStore<ComposerBlock | undefined>>()
  private readonly reasons = new Map<SessionId, Map<symbol, ComposerBlock>>()

  /** @inheritdoc */
  set(sessionId: SessionId, block: ComposerBlock | undefined, owner = defaultOwner): void {
    let reasons = this.reasons.get(sessionId)
    if (reasons === undefined) {
      if (block === undefined) return
      reasons = new Map()
      this.reasons.set(sessionId, reasons)
    }
    if (block === undefined) reasons.delete(owner)
    else reasons.set(owner, block)
    if (reasons.size === 0) this.reasons.delete(sessionId)
    const next = [...reasons.values()].find(reason => !reason.sendOnly) ?? reasons.values().next().value
    const store = this.storeFor(sessionId)
    const current = store.getSnapshot()
    if (current?.reason === next?.reason && current?.sendOnly === next?.sendOnly) return
    store.set(next)
  }

  /** @inheritdoc */
  storeFor(sessionId: SessionId): SnapshotStore<ComposerBlock | undefined> {
    const existing = this.stores.get(sessionId)
    if (existing !== undefined) return existing
    const created = createSnapshotStore<ComposerBlock | undefined>(undefined)
    this.stores.set(sessionId, created)
    return created
  }

  /** @inheritdoc */
  forget(sessionId: SessionId): void {
    this.reasons.delete(sessionId)
    this.stores.delete(sessionId)
  }
}
