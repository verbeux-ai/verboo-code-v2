// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PageDiagnostics } from '../src/client/tauri/diagnostics.ts'
import { BrowserDiagnostics } from '../src/client/view/BrowserDiagnostics.tsx'
import { zh } from '../src/client/locales.ts'

type Props = ComponentProps<typeof BrowserDiagnostics>
const url = 'https://preview.example.test/orders?local=hidden#pending'
const labels: Readonly<Record<string, string>> = zh
const results: PageDiagnostics = {
  errors: [
    { message: 'Could not show summary', source: 'orders.js', line: 23 },
    { message: 'Initialization failed', source: 'setup.js', line: 0 },
  ],
  resources: [
    { url: 'https://preview.example.test/banner.png', status: 404 },
    { url: 'https://preview.example.test/style.css', status: null },
  ],
}

function fixture(overrides: Partial<Props> = {}): Props {
  return {
    tabId: 'preview-a',
    visible: true,
    url,
    read: vi.fn().mockResolvedValue(results),
    add: vi.fn().mockReturnValue(true),
    t: (key, params) => (labels[key] ?? key).replace(/\{(\w+)\}/g, (_match: string, name: string) => String(params?.[name])),
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('attaches an individual diagnostic only when the user chooses it', async () => {
  const add = vi.fn<Props['add']>().mockReturnValueOnce(true).mockReturnValueOnce(false)
  const props = fixture({ add })
  render(<BrowserDiagnostics {...props} />)
  const toggle = screen.getByRole('button', { name: zh['diagnostics.title'] })
  expect(props.read).not.toHaveBeenCalled()
  expect(toggle.getAttribute('aria-controls')).toBeNull()
  fireEvent.click(toggle)
  expect(screen.getByRole('status').textContent).toBe(zh['diagnostics.loading'])
  await screen.findByText('orders.js:23')
  expect(screen.getByText('setup.js')).toBeTruthy()
  expect(screen.getByText('HTTP 404')).toBeTruthy()
  expect(screen.getByText(zh['diagnostics.request'])).toBeTruthy()
  expect(props.read).toHaveBeenCalledExactlyOnceWith(props.tabId, url)
  expect(add).not.toHaveBeenCalled()
  const [script, , request] = screen.getAllByRole('button', { name: zh['diagnostics.add'] })
  if (script === undefined || request === undefined) throw new Error('Expected Attach controls for script and request errors')
  fireEvent.click(script)
  expect(add.mock.calls[0]?.[0]).toContain('https://preview.example.test/orders')
  expect(add.mock.calls[0]?.[0]).toContain('Could not show summary')
  expect(add.mock.calls[0]?.[0]).not.toMatch(/hidden|Initialization failed|banner\.png/u)
  expect(screen.getByRole('status').textContent).toBe(zh['diagnostics.added'])
  fireEvent.click(request)
  expect(add.mock.calls[1]?.[0]).toContain('HTTP 404')
  expect(add.mock.calls[1]?.[0]).not.toContain('Could not show summary')
  expect(screen.getByRole('status').textContent).toBe(zh['selection.draft-unavailable'])
  fireEvent.click(toggle)
  expect(screen.queryByRole('list')).toBeNull()
})

it('discards late diagnostics and feedback when switching tabs at the same URL', async () => {
  const old = Promise.withResolvers<PageDiagnostics>()
  const current = Promise.withResolvers<PageDiagnostics>()
  const read = vi.fn<Props['read']>().mockResolvedValueOnce(results).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
  const props = fixture({ read })
  const view = render(<BrowserDiagnostics {...props} />)
  const toggle = screen.getByRole('button', { name: zh['diagnostics.title'] })
  fireEvent.click(toggle)
  const [attach] = await screen.findAllByRole('button', { name: zh['diagnostics.add'] })
  if (attach === undefined) throw new Error('Expected an Attach control for the displayed results')
  fireEvent.click(attach)
  expect(screen.getByRole('status').textContent).toBe(zh['diagnostics.added'])
  view.rerender(<BrowserDiagnostics {...props} read={read.bind(undefined)} />)
  view.rerender(<BrowserDiagnostics {...props} tabId="preview-b" />)
  expect(screen.queryByText('Could not show summary')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe(zh['diagnostics.loading'])
  await act(async () => { old.resolve(results); await old.promise })
  expect(screen.queryByText('Could not show summary')).toBeNull()
  await act(async () => { current.resolve({ errors: [], resources: [] }); await current.promise })
  expect(screen.getByRole('status').textContent).toBe(zh['diagnostics.empty'])
})

it('retries a failed read while visible and stops polling when hidden', async () => {
  vi.useFakeTimers()
  const read = vi.fn<Props['read']>().mockRejectedValueOnce(new Error('Fixture service unavailable'))
    .mockResolvedValue({ errors: [], resources: [] })
  const props = fixture({ read, visible: false })
  const view = render(<BrowserDiagnostics {...props} />)
  fireEvent.click(screen.getByRole('button', { name: zh['diagnostics.title'] }))
  expect(read).not.toHaveBeenCalled()
  await act(async () => { view.rerender(<BrowserDiagnostics {...props} visible />) })
  expect(screen.getByRole('status').textContent).toBe(zh['diagnostics.unavailable'])
  await act(async () => { await vi.advanceTimersByTimeAsync(1400) })
  expect(screen.getByRole('status').textContent).toBe(zh['diagnostics.empty'])
  await act(async () => { await vi.advanceTimersByTimeAsync(1400) })
  expect(read).toHaveBeenCalledTimes(3)
  view.rerender(<BrowserDiagnostics {...props} />)
  await act(async () => { await vi.advanceTimersByTimeAsync(2800) })
  expect(read).toHaveBeenCalledTimes(3)
})
