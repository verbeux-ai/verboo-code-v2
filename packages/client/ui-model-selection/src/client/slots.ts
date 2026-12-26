/** Composer model selection injection and inline label extension. */
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelCatalogModel, ModelProviderGroup } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ObservableSnapshot, SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelDirectoryState } from './directory.ts'

/** Catalog data for a model name inside the composer's existing controls. */
export interface ModelLabelOwner {
  /** Provider identity and localized display name; contains no connection configuration. */
  provider: Pick<ModelProviderGroup, 'id' | 'name'>
  /** The exact provider's model catalog entry. */
  model: ModelCatalogModel
  /** Trigger caption, root-menu current value, or selectable model row. */
  placement: 'trigger' | 'menu' | 'option'
  /** Whether this provider/model pair is the current selection. */
  selected: boolean
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** Session options in the root model and reasoning menu. */
    'conversation.input.model.options': {
      kind: 'list'
      scope: 'session'
      owner: {
        /** Compact menus place options marked data-model-menu-leading beside the model. */
        compact?: boolean
        /** Whether the composer currently refuses selection changes. */
        locked: boolean
        /** Close the menu and focus its trigger synchronously before opening another overlay. */
        dismiss: () => void
        /** Report a failed selection through the menu owner's persistent toast. */
        reportFailure: (message: string) => void
      }
    }
    /**
     * Non-interactive inline model label; selection controls remain owner-managed.
     * Without a contribution, the badge precedes the catalog name in the trigger
     * and follows it in menus.
     * @example
     * return {
     *   inject: ['slots'],
     *   apply(ctx) {
     *     ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register(
     *       { name: 'conversation.input.model.label' },
     *       ({ provider, model }) => React.createElement('span', { title: provider.name }, model.name),
     *     ))
     *   },
     * }
     */
    'conversation.input.model.label': {
      kind: 'single'
      scope: 'session'
      inline: true
      owner: ModelLabelOwner
    }
  }
}

/** Injected business face of the composer model seat. */
export interface ModelSelectInjected {
  hooks: {
    /** Presentation of the model and reasoning controls. */
    modelMenuPresentation: ObservableSnapshot<{ compact: boolean }>
  }
  /** Whether this session supports Agent-bound model inspection and selection. */
  available: boolean
  /** The session's shared directory store (same instance the /model popup reads). */
  directory: SnapshotStore<ModelDirectoryState>
  /** Load the shared catalog, bypassing the cache for an explicit retry. */
  load: (retry?: boolean) => void
  /**
   * Choose a catalog badge's provider-authored text for the active locale.
   * @param text - the badge's literal text or translations.
   * @returns the text to display.
   */
  resolveText: (text: NonNullable<ModelCatalogModel['badge']>['text']) => string
  /**
   * Describe the price of a route billed per token in the active locale.
   * @param model - catalog entry.
   * @returns the prices to display, or undefined for a route without list prices.
   */
  prices: (model: ModelCatalogModel) => string | undefined
  /**
   * Select a complete provider/model/reasoning selection.
   * @param selection - model selection and optional adapter-owned effort.
   * @param intent - the control used to make the selection.
   * @returns the Host outcome, or undefined when selection is superseded or unavailable.
   */
  select: (selection: ModelSelection, intent?: 'model_selected' | 'effort_selected') => Promise<RemoteResult<void> | undefined>
}
