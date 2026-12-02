// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserDownloads } from '../src/client/view/BrowserDownloads.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const copy: Readonly<Record<string, string>> = en

it('shows only this tab’s downloads and retries failed reveal actions', async () => {
  const reveal = vi.fn<(id: number) => Promise<boolean>>()
    .mockRejectedValueOnce(new Error('reveal unavailable')).mockResolvedValueOnce(true)
  const t = (key: string) => copy[key] ?? key
  const view = render(<BrowserDownloads entries={[]} reveal={reveal} t={t} />)
  expect(screen.getByText(en['downloads.empty'])).toBeTruthy()
  view.rerender(<BrowserDownloads entries={[
    { id: 1, name: 'in-progress.zip', status: 'downloading' },
    { id: 2, name: 'report.pdf', status: 'complete' },
    { id: 3, name: 'failed.zip', status: 'failed' },
  ]} reveal={reveal} t={t} />)
  expect(screen.getAllByRole('listitem').map(row => row.querySelector('[title]')?.getAttribute('title')))
    .toEqual(['failed.zip', 'report.pdf', 'in-progress.zip'])
  expect(screen.getByText(en['downloads.downloading'])).toBeTruthy()
  expect(screen.getByText(en['downloads.failed'])).toBeTruthy()
  const revealButton = screen.getByRole('button', { name: en['downloads.reveal'] })
  fireEvent.click(revealButton)
  expect(await screen.findByRole('alert')).toBeTruthy()
  fireEvent.click(revealButton)
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  expect(reveal.mock.calls).toEqual([[2], [2]])
})
