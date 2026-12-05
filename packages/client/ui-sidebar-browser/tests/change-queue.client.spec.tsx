// @vitest-environment jsdom
import { useSyncExternalStore } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createBrowserStore } from '../src/client/browser/store.ts'
import { BrowserChangeDock, BrowserChangeQueue } from '../src/client/view/BrowserChangeQueue.tsx'
import { BrowserChangeRequest } from '../src/client/view/BrowserChangeRequest.tsx'
import { changeBatchPrompt, type ChangeBatch } from '../src/client/browser/changeRequests.ts'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const messages: Readonly<Record<string, string>> = en
const translate: TranslateNS<'sidebarBrowser'> = (key, params) => (messages[key] ?? key).replace(/\{(\w+)\}/gu,
  (match, name: string) => (params as Record<string, string> | undefined)?.[name] ?? match)

const selected = { title: 'Preview title', text: 'Selected text', target: 'card', url: 'https://example.test/',
  capturedAt: '2026-11-28T21:00:00Z', x: 0 }

it('uses selection text, then the page title or a generic label for the request form', () => {
  const onAdd = vi.fn<(text: string) => boolean>().mockReturnValue(true)
  const props = { onAdd, onCancel: vi.fn(), t: translate }
  const { rerender } = render(<BrowserChangeRequest {...props} element={selected} />)
  expect(screen.getByText(selected.text)).toBeTruthy()
  rerender(<BrowserChangeRequest {...props} element={{ ...selected, text: '' }} />)
  expect(screen.getByText(selected.title)).toBeTruthy()
  rerender(<BrowserChangeRequest {...props} element={{ ...selected, title: '', text: '' }} />)
  expect(screen.getByText(messages['type.label']!)).toBeTruthy()
  rerender(<BrowserChangeRequest {...props} element={{ ...selected, region: [0.1, 0.2, 0.6, 0.7] }} />)
  expect(screen.getByText(messages['change.region']!)).toBeTruthy()
})

it('adds an element request with Enter and keeps modified Enter available for composing the draft', () => {
  const onAdd = vi.fn<(text: string) => boolean>().mockReturnValueOnce(false).mockReturnValue(true)
  const cancel = vi.fn()
  render(<BrowserChangeRequest element={selected} onAdd={onAdd} onCancel={cancel} t={translate} />)
  const input = screen.getByRole<HTMLTextAreaElement>('textbox')
  fireEvent.change(input, { target: { value: 'Move title' } })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true })
  fireEvent.keyDown(input, { key: 'Enter', repeat: true })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  expect(onAdd).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onAdd).toHaveBeenCalledExactlyOnceWith('Move title')
  expect(screen.getByRole('alert')).toBeTruthy()

  input.setSelectionRange(4, 5)
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
  expect(input.value).toBe('Move\ntitle')
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onAdd).toHaveBeenLastCalledWith('Move\ntitle')
  input.setSelectionRange(4, 4)
  fireEvent.keyDown(input, { key: 'Enter', altKey: true })
  expect(input.value).toBe('Move\n\ntitle')

  const full = 'x'.repeat(input.maxLength)
  fireEvent.change(input, { target: { value: full } })
  input.setSelectionRange(1, 1)
  fireEvent.keyDown(input, { key: 'Enter', altKey: true })
  expect(input.value).toBe(full)
  fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
  expect(cancel).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(cancel).toHaveBeenCalledOnce()
  expect(onAdd).toHaveBeenCalledTimes(2)
})

it('keeps request ordering, named DOM targets and screenshot regions in the visible prompt', () => {
  const batch: ChangeBatch = { id: 'batch', items: [
    { id: 'first', instruction: 'Rename the label', element: { ...selected, selector: '#name' } },
    { id: 'second', instruction: 'Align the card', element: { ...selected, text: '', selector: 'section > div' } },
    { id: 'third', instruction: 'Shift the image', element: { ...selected, region: [0.132, 0.2, 0.632, 0.7] } },
    { id: 'fourth', instruction: 'Space the border', element: { ...selected, text: '', region: [0.2, 0.2, 0.7, 0.7] } },
  ] }
  const prompt = changeBatchPrompt(batch, translate)
  expect(prompt.match(/^\d+\. .+$/gmu)).toEqual([
    '1. Rename the label', '2. Align the card', '3. Shift the image', '4. Space the border',
  ])
  expect(prompt).toContain(translate('change.batch-target', { label: 'card', url: selected.url }))
  expect(prompt).toContain(translate('change.batch-id', { id: 'name' }))
  expect(prompt).not.toContain('section > div')
  expect(prompt).toContain(translate('change.batch-region', { url: selected.url, left: '13', top: '20', right: '63', bottom: '70' }))
  expect(prompt).toContain(translate('change.batch-region-text', { text: selected.text }))
})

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
  const activity = createSnapshotStore({ pickers: 0, sending: false })
  const submitChanges = async (id: string, prompt: string): Promise<void> => {
    if (activity.getSnapshot().sending) return
    activity.set({ pickers: 0, sending: true })
    store.actions.startBatch(id)
    try {
      if (await submit(id, prompt)) store.actions.clearBatch(id)
    } catch {
      // The submitted batch stays available for retry.
    } finally {
      activity.set({ pickers: 0, sending: false })
    }
  }

  const subscribeToTabs = (listener: () => void) => store.subscribe(listener)
  const readTabs = () => store.getSnapshot()
  const subscribeToActivity = (listener: () => void) => activity.subscribe(listener)
  const readActivity = () => activity.getSnapshot()
  render(<BrowserChangeDock actions={store.actions} submitChanges={submitChanges} t={translate}
    useStore={select => select(useSyncExternalStore(subscribeToTabs, readTabs))}
    useBrowserChangeActivity={select => select(useSyncExternalStore(subscribeToActivity, readActivity))} />)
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

it('keeps a rejected batch available and pauses submission while editing or selecting', async () => {
  const store = createBrowserStore().create('browser-queue-cancel')
  store.actions.addChange({ id: 'one', instruction: 'Rename the action', element: { ...selected, text: '', title: '' } })
  store.actions.addChange({ id: 'two', instruction: 'Move controls', element: { ...selected, text: '' } })
  const batch = store.getSnapshot().changes
  if (batch === undefined) throw new Error('No batch available for review')
  const submit = vi.fn(async (id: string) => { store.actions.startBatch(id) })
  const props = { batch, actions: store.actions, submit, sending: false, t: translate }
  const view = render(<BrowserChangeQueue {...props} picking />)
  fireEvent.click(screen.getByRole('button', { name: 'Requests (2)' }))
  expect(screen.getByText(selected.url)).toBeTruthy()
  expect(screen.getByText(selected.title)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Submit requests' }).hasAttribute('disabled')).toBe(true)
  view.rerender(<BrowserChangeQueue {...props} picking={false} />)
  fireEvent.click(screen.getByRole('button', { name: 'Edit request 1' }))
  expect(screen.getByRole('button', { name: 'Submit requests' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit request 2' }))
  expect(screen.getByRole('textbox')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Submit requests' }))
  const rejected = store.getSnapshot().changes
  if (rejected === undefined) throw new Error('Rejected batch was discarded')
  view.rerender(<BrowserChangeQueue {...props} batch={rejected} picking={false} />)
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(submit).toHaveBeenCalledOnce()
  expect(store.getSnapshot().changes).toEqual({ ...batch, submitted: true })
})
