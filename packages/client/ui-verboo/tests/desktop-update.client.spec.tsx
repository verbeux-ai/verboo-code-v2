// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DesktopUpdate } from '../src/client/DesktopUpdate.tsx'
import { createUpdateSource, type DesktopUpdateState } from '../src/client/update-source.ts'
import { pt } from '../src/client/locales.ts'
import type { ProductProps } from '../src/client/contracts.ts'

const t = ((key: keyof typeof pt) => pt[key]) as ProductProps['t']
const originalBridge = globalThis.__VERBOO_UPDATE__
afterEach(() => { cleanup(); vi.restoreAllMocks(); globalThis.__VERBOO_UPDATE__ = originalBridge })

function actions() {
  return {
    setPaused: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
    retry: vi.fn().mockResolvedValue(undefined),
    install: vi.fn().mockResolvedValue(undefined),
  }
}

describe('desktop update indicator', () => {
  it.each([
    ['checking', pt.updateChecking],
    ['installing', pt.updateInstalling],
  ] as const)('shows %s without an available action', (phase, label) => {
    render(<DesktopUpdate state={{ phase, percent: null }} t={t} {...actions()} />)
    expect(screen.getByRole('status', { name: label })).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('offers transfer controls when the total download size is unknown', () => {
    render(<DesktopUpdate state={{ phase: 'downloading', percent: null }} t={t} {...actions()} />)
    expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false)
    expect(screen.getByRole('button', { name: pt.updatePause })).toBeTruthy()
  })

  it('pauses and resumes with the current progress and lets the user cancel', async () => {
    const update = actions()
    const view = render(<DesktopUpdate state={{ phase: 'downloading', percent: 42 }} t={t} {...update} />)
    const progress = screen.getByRole('progressbar', { name: pt.updateDownloading })
    expect(progress.getAttribute('aria-valuenow')).toBe('42')
    expect(progress.querySelector('circle[stroke-dashoffset="58"]')).not.toBeNull()
    const pause = screen.getByRole('button', { name: pt.updatePause })
    fireEvent.click(pause)
    expect(update.setPaused).toHaveBeenLastCalledWith(true)
    await waitFor(() => { expect(pause.hasAttribute('disabled')).toBe(false) })
    view.rerender(<DesktopUpdate state={{ phase: 'paused', percent: 42 }} t={t} {...update} />)
    expect(screen.getByRole('progressbar', { name: pt.updatePaused }).getAttribute('aria-valuenow')).toBe('42')
    const resume = screen.getByRole('button', { name: pt.updateResume })
    fireEvent.click(resume)
    expect(update.setPaused).toHaveBeenLastCalledWith(false)
    await waitFor(() => { expect(resume.hasAttribute('disabled')).toBe(false) })
    view.rerender(<DesktopUpdate state={{ phase: 'downloading', percent: 42 }} t={t} {...update} />)
    const cancel = screen.getByRole('button', { name: pt.updateCancel })
    fireEvent.click(cancel)
    expect(update.cancel).toHaveBeenCalledOnce()
    await waitFor(() => { expect(cancel.hasAttribute('disabled')).toBe(false) })
    view.rerender(<DesktopUpdate state={{ phase: 'cancelled', percent: null }} t={t} {...update} />)
    expect(view.container.textContent).toBe('')
  })

  it('shows a transfer error and retries inline', async () => {
    const update = actions()
    render(<DesktopUpdate state={{ phase: 'error', percent: null }} t={t} {...update} />)
    expect(screen.getByRole('status').textContent).toBe(pt.updateError)
    expect(screen.queryByRole('dialog')).toBeNull()
    const retry = screen.getByRole('button', { name: pt.retry })
    fireEvent.click(retry)
    expect(update.retry).toHaveBeenCalledOnce()
    await waitFor(() => { expect(retry.hasAttribute('disabled')).toBe(false) })
  })

  it('offers a direct restart after verification', async () => {
    const update = actions()
    const view = render(<DesktopUpdate state={{ phase: 'verifying', percent: null }} t={t} {...update} />)
    expect(screen.getByRole('status').textContent).toBe(pt.updateVerifying)
    expect(screen.queryByRole('button')).toBeNull()
    view.rerender(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} {...update} />)
    const restart = screen.getByRole('button', { name: pt.updateRestart })
    fireEvent.click(restart)
    expect(update.install).toHaveBeenCalledWith(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('tooltip')).toBeNull()
    await waitFor(() => { expect(restart.hasAttribute('disabled')).toBe(false) })
  })

  it('asks before interrupting work and only proceeds after confirmation', async () => {
    const install = vi.fn().mockRejectedValueOnce('update_confirmation_required').mockResolvedValueOnce(undefined)
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} {...actions()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    const confirmation = await screen.findByRole('dialog', { name: 'Reiniciar agora?' })
    expect(confirmation.textContent).toContain('Conversas ou tarefas em andamento serão interrompidas')
    expect(install).toHaveBeenCalledTimes(1)
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Reiniciar agora' }))
    expect(install).toHaveBeenLastCalledWith(true)
  })

  it('does not restart if the interruption confirmation is cancelled', async () => {
    const install = vi.fn().mockRejectedValue('update_confirmation_required')
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} {...actions()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    const confirmation = await screen.findByRole('dialog', { name: 'Reiniciar agora?' })
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancelar' }))
    expect(install).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Reiniciar agora?' })).toBeNull()
  })

  it('dismisses restart confirmation with Escape', async () => {
    const install = vi.fn().mockRejectedValue('update_confirmation_required')
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} {...actions()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: pt.updateRestart }))
    const confirmation = await screen.findByRole('dialog', { name: pt.updateConfirmTitle })
    fireEvent.keyDown(confirmation, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(install).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('keeps the failure visible if the restart request is rejected', async () => {
    const install = vi.fn().mockRejectedValue({ code: 'unavailable' })
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} {...actions()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('Não foi possível concluir a atualização.') })
    expect(screen.getByRole('button', { name: 'Reiniciar agora' }).hasAttribute('disabled')).toBe(false)
  })

  it('explains that another instance must close and permits a retry', async () => {
    const install = vi.fn().mockRejectedValueOnce(new Error('update_other_instance_active')).mockResolvedValueOnce(undefined)
    render(<DesktopUpdate state={{ phase: 'ready', percent: 100 }} t={t} {...actions()} install={install} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('Feche a outra janela do Verboo Code e tente novamente.') })
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar agora' }))
    await waitFor(() => { expect(install).toHaveBeenCalledTimes(2) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('renders nothing while the updater is idle', () => {
    const view = render(<DesktopUpdate state={{ phase: 'idle', percent: null }} t={t} {...actions()} />)
    expect(view.container.textContent).toBe('')
  })
})

describe('desktop update source', () => {
  it('forwards update actions to the native bridge', async () => {
    const bridge = actions()
    globalThis.__VERBOO_UPDATE__ = {
      getState: async () => ({ phase: 'idle', percent: null }),
      subscribe: () => () => {},
      ...bridge,
    }
    const source = createUpdateSource()
    await source.setPaused(true)
    await source.setPaused(false)
    await source.cancel()
    await source.install(true)
    await source.retry()
    expect(bridge.setPaused.mock.calls).toEqual([[true], [false]])
    expect(bridge.cancel).toHaveBeenCalledOnce()
    expect(bridge.install).toHaveBeenCalledExactlyOnceWith(true)
    expect(bridge.retry).toHaveBeenCalledOnce()
  })

  it('stays idle without a native bridge and rejects unavailable actions', async () => {
    globalThis.__VERBOO_UPDATE__ = undefined
    const source = createUpdateSource()
    const stop = source.start()
    expect(source.state.getSnapshot()).toEqual({ phase: 'idle', percent: null })
    for (const action of [() => source.setPaused(true), () => source.cancel(), () => source.install(false), () => source.retry()]) {
      await expect(action()).rejects.toThrow('desktop update bridge unavailable')
    }
    stop()
  })

  it('accepts new lifecycle events after a failed initial snapshot', async () => {
    let publish: ((state: DesktopUpdateState) => void) | undefined
    const initial = Promise.withResolvers<DesktopUpdateState>()
    globalThis.__VERBOO_UPDATE__ = {
      getState: () => initial.promise,
      subscribe: (listener) => { publish = listener; return () => {} },
      ...actions(),
    }
    const source = createUpdateSource()
    const stop = source.start()
    initial.reject(new Error('fixture snapshot failed'))
    await expect(initial.promise).rejects.toThrow('fixture snapshot failed')
    expect(source.state.getSnapshot().phase).toBe('idle')
    publish?.({ phase: 'paused', percent: 37 })
    expect(source.state.getSnapshot()).toEqual({ phase: 'paused', percent: 37 })
    stop()
    publish?.({ phase: 'ready', percent: 100 })
    expect(source.state.getSnapshot()).toEqual({ phase: 'paused', percent: 37 })
  })

  it('keeps a replacement subscription that starts during disposal', () => {
    const source = createUpdateSource()
    let stopReplacement: (() => void) | undefined
    let publish: ((state: DesktopUpdateState) => void) | undefined
    globalThis.__VERBOO_UPDATE__ = {
      getState: async () => ({ phase: 'idle', percent: null }),
      subscribe: vi.fn().mockImplementationOnce(() => () => {
        stopReplacement = source.start()
      }).mockImplementation((listener: (state: DesktopUpdateState) => void) => {
        publish = listener
        return () => {}
      }),
      ...actions(),
    }
    const stopFirst = source.start()
    stopFirst()
    publish?.({ phase: 'ready', percent: 100 })
    expect(source.state.getSnapshot()).toEqual({ phase: 'ready', percent: 100 })
    stopReplacement?.()
  })

  it('does not overwrite a newer event with an older initial snapshot', async () => {
    let listener: ((state: DesktopUpdateState) => void) | undefined
    let resolve!: (state: DesktopUpdateState) => void
    const pending = new Promise<DesktopUpdateState>((done) => { resolve = done })
    const unsubscribe = vi.fn()
    globalThis.__VERBOO_UPDATE__ = {
      getState: () => pending,
      subscribe: (callback) => { listener = callback; return unsubscribe },
      ...actions(),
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
      ...actions(),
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
    expect(source.state.getSnapshot()).toEqual({ phase: 'ready', percent: 100 })
    expect(subscriptions[1]?.stop).not.toHaveBeenCalled()
    subscriptions[1]?.listener({ phase: 'downloading', percent: 42 })
    expect(source.state.getSnapshot()).toEqual({ phase: 'downloading', percent: 42 })
    stopSecond()
    expect(subscriptions[0]?.stop).toHaveBeenCalledOnce()
    expect(subscriptions[1]?.stop).toHaveBeenCalledOnce()
  })

})
