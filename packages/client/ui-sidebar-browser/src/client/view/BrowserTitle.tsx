/** Live Browser tab title from the Browser store, or from the server where the conversation works. */
import type { ReactNode } from 'react'
import { IconGlobeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import { currentBrowserTarget } from '../browser/BrowserPersistence.ts'
import type { BrowserStore } from '../browser/store.ts'
import type { ServerBrowserView } from '../server/room.ts'
import css from './Browser.module.css'

/** Browser title props assembled by the Sidebar title seat. */
export type BrowserTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> & PropsStore<BrowserStore>
  & InjectFace<{ readonly hooks: { readonly serverBrowser: HostObservable<ServerBrowserView> } }>

/** Browser icon and current host name. */
export function BrowserTitle({ useTabInfo, useStore, useServerBrowser }: BrowserTitleProps): ReactNode {
  const { tab } = useTabInfo()
  const entry = useStore(state => currentBrowserTarget(state.byTab[tab.id]))
  const server = useServerBrowser(view => view.server)
  const page = useServerBrowser(view => view.page?.tabs.find(one => one.id === view.page?.active)?.title)
  return <><IconGlobeOutlineRegular className={css.titleIcon} />{(server ? page : entry?.title) || tab.title}</>
}
