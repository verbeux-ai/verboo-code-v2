// @vitest-environment jsdom
import { useSyncExternalStore } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { createBrowserStore } from '../src/client/browser/store.ts'
import { BrowserChangeQueue } from '../src/client/view/BrowserChangeQueue.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const messages: Readonly<Record<string, string>> = en
const translate: TranslateNS<'sidebarBrowser'> = (key, params) => (messages[key] ?? key).replace(/\{(\w+)\}/gu,
  (match, name: string) => (params as Record<string, string> | undefined)?.[name] ?? match)

it('reviews 30 requests and retries the same batch after losing its acknowledgement', async () => {
  const store = createBrowserStore().create('browser-queue-one')
  const second = createBrowserStore().create('browser-queue-two')
  for (let index = 1; index <= 31; index++) {
    store.actions.addChange({
      id: String(index), instruction: `Change ${index}`,
      element: { title: 'Preview', text: 'Card', target: 'button#card', url: 'https://example.test/', capturedAt: '2026-11-28T21:00:00Z' },
    })
  }
  expect(second.getSnapshot().changes).toBeUndefined()
  const first = Promise.withResolvers<boolean>()
  const submit = vi.fn<(id: string, prompt: string) => Promise<boolean>>()
    .mockReturnValueOnce(first.promise).mockResolvedValueOnce(true)
  const subscribe = (listener: () => void) => store.subscribe(listener)
  const getSnapshot = () => store.getSnapshot()
  function Conversation() {
    const batch = useSyncExternalStore(subscribe, getSnapshot).changes
    return batch && <BrowserChangeQueue batch={batch} actions={store.actions} submit={submit} picking={false} t={translate} />
  }

  render(<Conversation />)
  fireEvent.click(screen.getByRole('button', { name: 'Requests (31)' }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit request 1' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Change 1 with added detail' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Remove request 31' }))
  await screen.findByRole('button', { name: 'Requests (30)' })
  expect(screen.getAllByRole('listitem')).toHaveLength(30)
  expect(submit).not.toHaveBeenCalled()

  const send = screen.getByRole('button', { name: 'Submit requests' })
  fireEvent.click(send)
  fireEvent.click(send)
  expect(submit).toHaveBeenCalledOnce()
  const firstCall = submit.mock.calls[0]
  if (firstCall === undefined) throw new Error('No batch was submitted')
  const [id, prompt] = firstCall
  expect(prompt).toContain('Change 1 with added detail')
  expect(prompt).not.toContain('Change 31')
  expect(prompt.match(/^\d+\. Change /gmu)).toHaveLength(30)
  expect(prompt).not.toContain('"requests"')
  first.reject(new Error('connection lost'))
  await screen.findByRole('alert')
  expect(store.getSnapshot().changes?.items).toHaveLength(30)

  fireEvent.click(screen.getByRole('button', { name: 'Retry submission' }))
  expect(submit).toHaveBeenLastCalledWith(id, prompt)
  await waitFor(() => { expect(store.getSnapshot().changes).toBeUndefined() })
})
