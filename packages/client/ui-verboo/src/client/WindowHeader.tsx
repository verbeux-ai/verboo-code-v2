import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { CloudToggle, type CloudToggleInjected } from './CloudToggle.tsx'
import { Glyph } from './Glyph.tsx'
import product from './Product.module.css'
import css from './WindowHeader.module.css'

/** Window commands and the destination for the current conversation header. */
export interface WindowHeaderInjected extends CloudToggleInjected {
  titlebar: 'overlay' | 'native'
  setConversationHeader(this: void, element: HTMLDivElement | null): void
  toggleSidebar(this: void): void
  startSession(this: void): void
  openNavigationSearch(this: void): void
}

/**
 * Keep application navigation above the chat and docked panels.
 * Global pages always arrive with a collapsed sidebar, so they omit its toggle.
 * @param props - Sidebar posture, native controls and conversation header outlet.
 * @returns The desktop toolbar.
 */
export function WindowHeader({
  titlebar, sidebarCollapsed, usePanelInfo, toggleSidebar, startSession, openNavigationSearch, setConversationHeader, renderSlot, t,
  useCloud, toggleCloud, openCloud,
}: Pick<PropsRuntime<'shell.header'>, 'sidebarCollapsed' | 'usePanelInfo'> &
  PropsRenderSlots<'shell.header.rightbar'> & PropsLocale<'verboo'> & InjectFace<WindowHeaderInjected>) {
  const inConversation = usePanelInfo(panel => panel.activePanelId === null)
  const sidebarLabel = t(sidebarCollapsed ? 'expand' : 'collapse')
  return (
    <div className={css.bar} data-verboo-window-bar={titlebar}
      data-navigation-compact={sidebarCollapsed || undefined} data-tauri-drag-region="deep">
      <div className={css.navigation}>
        {inConversation && <Tooltip label={sidebarLabel} portal>
          <button type="button" className={product.iconButton} aria-label={sidebarLabel}
            aria-expanded={!sidebarCollapsed} aria-controls="verboo-desktop-context" onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true })
              toggleSidebar()
            }} data-sidebar-toggle>
            <Glyph name={sidebarCollapsed ? 'panel-left-open' : 'panel-left-close'} />
          </button>
        </Tooltip>}
        {sidebarCollapsed && <>
          <Tooltip label={t('newTask')} portal>
            <button type="button" className={product.iconButton} aria-label={t('newTask')} onClick={startSession}>
              <Glyph name="square-pen" />
            </button>
          </Tooltip>
          <Tooltip label={t('searchShort')} portal>
            <button type="button" className={product.iconButton} aria-label={t('searchShort')} onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true })
              openNavigationSearch()
            }}>
              <Glyph name="search" />
            </button>
          </Tooltip>
        </>}
      </div>
      {inConversation && <div className={css.conversation} data-verboo-window-conversation>
        <div ref={setConversationHeader} className={css.paneTools} data-verboo-window-header-outlet />
        <CloudToggle useCloud={useCloud} toggleCloud={toggleCloud} openCloud={openCloud} t={t} />
        <div className={css.rightbarTool}>{renderSlot('shell.header.rightbar', {})}</div>
      </div>}
    </div>
  )
}
