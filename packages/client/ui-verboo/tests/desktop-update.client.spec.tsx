// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { DesktopUpdate } from '../src/client/DesktopUpdate.tsx'
import { createUpdateSource, type DesktopUpdateState } from '../src/client/update-source.ts'
import { pt } from '../src/client/locales.ts'
import type { ProductProps } from '../src/client/contracts.ts'

const t = ((key: keyof typeof pt) => pt[key]) as ProductProps['t']
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); globalThis.__VERBOO_UPDATE__ = undefined })

describe('desktop update indicator', () => {
  it('announces a completed download when the sidebar mounts after it finished', () => {
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} retry={vi.fn()} install={vi.fn()} />)
    expect(screen.getByRole('status').textContent).toBe('Atualização baixada com sucesso')
    expect(screen.getByRole('button', { name: 'Atualização baixada com sucesso' })).toBeTruthy()
    expect(screen.getByText('Download completo')).toBeTruthy()
  })

  it('opens an error bubble with Boo and retries without restarting the app', async () => {
    const retry = vi.fn().mockResolvedValue(undefined)
    render(<DesktopUpdate state={{ phase: 'error', percent: null }} t={t} retry={retry} install={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Não foi possível concluir a atualização.' }))
    const bubble = screen.getByRole('dialog', { name: 'Não foi possível concluir a atualização.' })
    expect(bubble.querySelector('img')).not.toBeNull()
    fireEvent.click(within(bubble).getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => { expect(retry).toHaveBeenCalledOnce() })
  })

  it('installs immediately when no work is running', async () => {
    const install = vi.fn().mockResolvedValue(undefined)
    const view = render(<DesktopUpdate state={{ phase: 'downloading', percent: 42 }} t={t} retry={vi.fn()} install={install} />)
    const button = screen.getByRole('button', { name: 'Baixando atualização' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.querySelector('circle[stroke-dashoffset="58"]')).not.toBeNull()
    view.rerender(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} retry={vi.fn()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Atualização baixada com sucesso' }))
    expect(screen.queryByRole('button', { name: 'Mais tarde' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    expect(install).toHaveBeenCalledWith(false)
    expect(screen.queryByRole('dialog', { name: 'Reiniciar agora?' })).toBeNull()
  })

  it('asks before interrupting work and only proceeds after confirmation', async () => {
    const install = vi.fn().mockRejectedValueOnce('update_confirmation_required').mockResolvedValueOnce(undefined)
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} retry={vi.fn()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Atualização baixada com sucesso' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    const confirmation = await screen.findByRole('dialog', { name: 'Reiniciar agora?' })
    expect(confirmation.textContent).toContain('Conversas ou tarefas em andamento serão interrompidas')
    expect(install).toHaveBeenCalledTimes(1)
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Reiniciar agora' }))
    expect(install).toHaveBeenLastCalledWith(true)
  })

  it('does not restart if the interruption confirmation is cancelled', async () => {
    const install = vi.fn().mockRejectedValue('update_confirmation_required')
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} retry={vi.fn()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Atualização baixada com sucesso' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    const confirmation = await screen.findByRole('dialog', { name: 'Reiniciar agora?' })
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancelar' }))
    expect(install).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Reiniciar agora?' })).toBeNull()
  })

  it('keeps the failure visible if the restart request is rejected', async () => {
    const install = vi.fn().mockRejectedValue({ reason: 'native response was lost' })
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} retry={vi.fn()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Atualização baixada com sucesso' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('Não foi possível concluir a atualização.') })
    expect(screen.getByRole('button', { name: 'Reiniciar agora' }).hasAttribute('disabled')).toBe(false)
  })

  it('explains that another instance must close and permits a retry', async () => {
    const install = vi.fn().mockRejectedValueOnce(new Error('update_other_instance_active')).mockResolvedValueOnce(undefined)
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} retry={vi.fn()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Atualização baixada com sucesso' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('Feche a outra janela do Verboo Code e tente novamente.') })
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    await waitFor(() => { expect(install).toHaveBeenCalledTimes(2) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closes the speech bubble on Escape and does not render without an update', () => {
    const install = vi.fn()
    const view = render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} retry={vi.fn()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Atualização baixada com sucesso' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    view.rerender(<DesktopUpdate state={{ phase: 'idle', percent: null }} t={t} retry={vi.fn()} install={install} />)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('clears the failure notification after its deadline and recovers a rejected retry', async () => {
    vi.useFakeTimers()
    const retry = vi.fn().mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce(undefined)
    render(<DesktopUpdate state={{ phase: 'error', percent: null }} t={t} retry={retry} install={vi.fn()} />)
    expect(screen.getByRole('alert').textContent).toBe(pt.updateError)
    act(() => { vi.advanceTimersByTime(3500) })
    expect(screen.queryByRole('alert')).toBeNull()
    const anchor = screen.getByRole('button', { name: pt.updateError })
    fireEvent.click(anchor)
    const button = screen.getByRole('button', { name: pt.retry })
    await act(async () => { fireEvent.click(button) })
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(screen.getByRole('alert').textContent).toBe(pt.updateError)
    await act(async () => { fireEvent.click(button) })
    expect(retry).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(anchor.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(anchor)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('keeps the bubble during internal interactions and dismisses it on an outside pointer event', async () => {
    const install = vi.fn().mockRejectedValueOnce('update_confirmation_required')
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} retry={vi.fn()} install={install} />)
    const anchor = screen.getByRole('button', { name: pt.updateDownloaded })
    fireEvent.click(anchor)
    const bubble = screen.getByRole('dialog', { name: pt.updateDownloaded })
    fireEvent.pointerDown(anchor)
    fireEvent.pointerDown(bubble)
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(screen.getByRole('dialog', { name: pt.updateDownloaded })).toBe(bubble)
    fireEvent.click(within(bubble).getByRole('button', { name: pt.updateRestart }))
    const confirmation = await screen.findByRole('dialog', { name: pt.updateConfirmTitle })
    fireEvent.pointerDown(document.body)
    expect(screen.getByRole('dialog', { name: pt.updateDownloaded })).toBe(bubble)
    fireEvent.click(within(confirmation).getByRole('button', { name: pt.close }))
    expect(screen.queryByRole('dialog', { name: pt.updateConfirmTitle })).toBeNull()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog', { name: pt.updateDownloaded })).toBeNull()
    expect(install).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('reports checking and installing without allowing another action', () => {
    const retry = vi.fn()
    const install = vi.fn()
    const view = render(<DesktopUpdate state={{ phase: 'checking', percent: null }} t={t} retry={retry} install={install} />)
    const checking = screen.getByRole('button', { name: pt.updateChecking })
    expect(checking.closest('[data-verboo-update]')?.getAttribute('data-indeterminate')).toBe('true')
    fireEvent.click(checking)
    view.rerender(<DesktopUpdate state={{ phase: 'installing', percent: null }} t={t} retry={retry} install={install} />)
    const installing = screen.getByRole('button', { name: pt.updateInstalling })
    expect(installing.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(installing)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(retry).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
  })

  it('clears the notification when a native resize arrives as the anchor disappears', () => {
    function Update({ phase }: { phase: 'idle' | 'ready' }) {
      useLayoutEffect(() => { window.dispatchEvent(new Event('resize')) }, [phase])
      return <DesktopUpdate state={{ phase, percent: null }} t={t} retry={vi.fn()} install={vi.fn()} />
    }
    const view = render(<Update phase="ready" />)
    expect(screen.getByRole('status')).toBeTruthy()
    view.rerender(<Update phase="idle" />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('desktop update source', () => {
  it('does not expose update actions when there is no native bridge', async () => {
    const source = createUpdateSource()
    source.start()()
    expect(source.state.getSnapshot()).toEqual({ phase: 'idle', percent: null })
    await expect(source.install(false)).rejects.toThrow('desktop update bridge unavailable')
    await expect(source.retry()).rejects.toThrow('desktop update bridge unavailable')
  })

  it('defers update and retry ownership to the bridge when the initial read fails', async () => {
    const getState = vi.fn<() => Promise<DesktopUpdateState>>().mockRejectedValue(new Error('unavailable'))
    const install = vi.fn<(confirmed: boolean) => Promise<void>>().mockResolvedValue(undefined)
    const retry = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const unsubscribe = vi.fn()
    globalThis.__VERBOO_UPDATE__ = { getState, install, retry, subscribe: () => unsubscribe }
    const source = createUpdateSource()
    const stop = source.start()
    await expect(getState.mock.results[0]?.value).rejects.toThrow('unavailable')
    expect(source.state.getSnapshot()).toEqual({ phase: 'idle', percent: null })
    await source.install(true)
    await source.retry()
    expect(install).toHaveBeenCalledExactlyOnceWith(true)
    expect(retry).toHaveBeenCalledOnce()
    stop()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('does not overwrite a newer event with an older initial snapshot', async () => {
    let listener: ((state: DesktopUpdateState) => void) | undefined
    let resolve!: (state: DesktopUpdateState) => void
    const pending = new Promise<DesktopUpdateState>((done) => { resolve = done })
    const unsubscribe = vi.fn()
    globalThis.__VERBOO_UPDATE__ = {
      getState: () => pending,
      subscribe: (callback) => { listener = callback; return unsubscribe },
      install: async () => {},
      retry: async () => {},
    }
    const source = createUpdateSource()
    const stop = source.start()
    listener?.({ phase: 'ready', percent: 100 })
    resolve({ phase: 'downloading', percent: 23 })
    await pending
    await Promise.resolve()
    expect(source.state.getSnapshot()).toEqual({ phase: 'ready', percent: 100 })
    stop()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
  it('ignores a snapshot and disposer from an earlier activation', async () => {
    const snapshots: Array<(state: DesktopUpdateState) => void> = []
    const subscriptions: Array<{ listener: (state: DesktopUpdateState) => void; stop: ReturnType<typeof vi.fn> }> = []
    globalThis.__VERBOO_UPDATE__ = {
      getState: () => new Promise((resolve) => { snapshots.push(resolve) }),
      subscribe: (listener) => { const stop = vi.fn(); subscriptions.push({ listener, stop }); return stop },
      install: async () => {},
      retry: async () => {},
    }
    const source = createUpdateSource()
    const stopFirst = source.start()
    stopFirst()
    const stopSecond = source.start()
    snapshots[1]?.({ phase: 'ready', percent: 100 })
    await Promise.resolve()
    snapshots[0]?.({ phase: 'idle', percent: null })
    await Promise.resolve()
    stopFirst()
    subscriptions[0]?.listener({ phase: 'error', percent: null })
    expect(source.state.getSnapshot()).toEqual({ phase: 'ready', percent: 100 })
    expect(subscriptions[1]?.stop).not.toHaveBeenCalled()
    subscriptions[1]?.listener({ phase: 'downloading', percent: 42 })
    expect(source.state.getSnapshot()).toEqual({ phase: 'downloading', percent: 42 })
    stopSecond()
    expect(subscriptions[0]?.stop).toHaveBeenCalledOnce()
    expect(subscriptions[1]?.stop).toHaveBeenCalledOnce()
  })

  it('keeps a replacement subscription that starts during native detachment', async () => {
    const source = createUpdateSource()
    const stopReplacement = vi.fn()
    let disposeReplacement: (() => void) | undefined
    const firstDetach = vi.fn(() => { disposeReplacement = source.start() })
    const subscribe = vi.fn<NonNullable<typeof globalThis.__VERBOO_UPDATE__>['subscribe']>()
      .mockReturnValueOnce(firstDetach)
      .mockReturnValue(stopReplacement)
    const getState = vi.fn<() => Promise<DesktopUpdateState>>()
      .mockResolvedValueOnce({ phase: 'idle', percent: null })
      .mockResolvedValue({ phase: 'ready', percent: 100 })
    globalThis.__VERBOO_UPDATE__ = { getState, subscribe, install: vi.fn(), retry: vi.fn() }
    source.start()()
    await Promise.resolve()
    expect(firstDetach).toHaveBeenCalledOnce()
    expect(subscribe).toHaveBeenCalledTimes(2)
    expect(source.state.getSnapshot()).toEqual({ phase: 'ready', percent: 100 })
    disposeReplacement?.()
    expect(stopReplacement).toHaveBeenCalledOnce()
  })
})
