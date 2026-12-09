import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { Glyph } from './Glyph.tsx'
import product from './Product.module.css'
import css from './WindowHeader.module.css'

/** Window commands and the destination for the current conversation header. */
export interface WindowHeaderInjected {
  titlebar: 'overlay' | 'native'
  setConversationHeader(this: void, element: HTMLDivElement | null): void
  toggleSidebar(this: void): void
  startSession(this: void): void
}

/**
 * Keep application navigation above the chat and docked panels.
 * @param props - Sidebar posture, native controls and conversation header outlet.
 * @returns The desktop toolbar.
 */
export function WindowHeader({
  titlebar, sidebarCollapsed, drawer, usePanelInfo, toggleSidebar, startSession, setConversationHeader, renderSlot, t,
}: Pick<PropsRuntime<'shell.header'>, 'sidebarCollapsed' | 'drawer' | 'usePanelInfo'> &
  PropsRenderSlots<'shell.header.rightbar'> & PropsLocale<'verboo'> & InjectFace<WindowHeaderInjected>) {
  const inConversation = usePanelInfo(panel => panel.activePanelId === null)
  const sidebarLabel = t(sidebarCollapsed ? 'expand' : 'collapse')
  return (
    <div className={css.bar} data-verboo-window-bar={titlebar} data-tauri-drag-region="deep">
      <div className={css.navigation}>
        <Tooltip label={sidebarLabel} portal>
          <button type="button" className={product.iconButton} aria-label={sidebarLabel}
            aria-expanded={!sidebarCollapsed} onClick={toggleSidebar} data-sidebar-toggle>
            <Glyph name={sidebarCollapsed ? 'panel-left-open' : 'panel-left-close'} />
          </button>
        </Tooltip>
        <Tooltip label={t('newTask')} portal>
          <button type="button" className={product.iconButton} aria-label={t('newTask')} onClick={() => {
            if (drawer && !sidebarCollapsed) toggleSidebar()
            startSession()
          }}>
            <Glyph name="pencil-line" />
          </button>
        </Tooltip>
      </div>
      {inConversation && <div className={css.conversation} data-verboo-window-conversation>
        <div ref={setConversationHeader} className={css.paneTools} data-verboo-window-header-outlet />
        <div className={css.rightbarTool}>{renderSlot('shell.header.rightbar', {})}</div>
      </div>}
    </div>
  )
}
