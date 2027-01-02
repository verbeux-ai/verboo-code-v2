// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit'
import { BrowserNavigation } from '../src/client/browser/BrowserNavigation.ts'
import type { BrowserTitleProps } from '../src/client/view/BrowserTitle.tsx'
import type { ServerBrowserView } from '../src/client/server/room.ts'
import { BrowserTitle } from '../src/client/view/BrowserTitle.tsx'

afterEach(cleanup)

const TAB = 'tab' as TabId

function props(entry = false, server: Partial<ServerBrowserView> = { server: false }): BrowserTitleProps {
  const state = entry
    ? {
      ...BrowserNavigation.empty(),
      entries: [{ kind: 'https' as const, url: 'https://example.test/', title: 'Loaded page' }],
      index: 0,
    }
    : BrowserNavigation.empty()
  return {
    useTabInfo: () => ({ tab: { id: TAB, title: 'Browser' } }),
    useServerBrowser: selector => selector(server as ServerBrowserView),
    useStore: selector => selector({ byTab: { [TAB]: state } }),
  } as BrowserTitleProps
}

describe('BrowserTitle', () => {
  it('uses the current page title and falls back to the tab title', () => {
    const view = render(<BrowserTitle {...props(true)} />)
    expect(view.getByText('Loaded page')).toBeDefined()
    view.rerender(<BrowserTitle {...props()} />)
    expect(view.getByText('Browser')).toBeDefined()
  })

  it('uses the page of the server while the conversation works there', () => {
    const tab = { id: 'one', url: 'https://server.example/', title: 'Server page', loading: false }
    const page = { type: 'state', tabs: [tab], active: 'one', back: false, forward: false, attached: false, working: false, uses: 0, user: false, downloads: [] } as const
    const view = render(<BrowserTitle {...props(true, { server: true, page })} />)
    expect(view.getByText('Server page')).toBeDefined()
    view.rerender(<BrowserTitle {...props(true, { server: true, page: { ...page, tabs: [], active: undefined } })} />)
    expect(view.getByText('Browser')).toBeDefined()
  })
})
