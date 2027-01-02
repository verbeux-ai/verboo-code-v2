/** Browser tab: the page runs on this computer, or on the server where its conversation works. */
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type { BrowserInjected } from '../browser/BrowserController.ts'
import type { BrowserStore } from '../browser/store.ts'
import { ServerBrowserBody, type ServerBrowserInjected } from '../server/ServerBrowserBody.tsx'
import { BrowserBody } from './BrowserBody.tsx'

/** Browser body props assembled by the tab seat. */
export type SidebarBrowserBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsStore<BrowserStore> & PropsLocale<'sidebarBrowser'>
  & InjectFace<BrowserInjected & ServerBrowserInjected>

/**
 * Show the browser of the place where the conversation works. The tab of this computer stays as it was for when it returns.
 * @param props - tab, both browsers and labels.
 * @returns body of the tab.
 */
export function SidebarBrowserBody(props: SidebarBrowserBodyProps): ReactNode {
  return props.useServerBrowser(view => view.server) ? <ServerBrowserBody {...props} /> : <BrowserBody {...props} />
}
