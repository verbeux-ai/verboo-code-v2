// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { PlanId, StaminaStatus } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { StaminaDebug, StaminaDebugReading, StaminaDebugToggle } from '../src/client/StaminaDebug.tsx'
import { initialProductSnapshot } from '../src/client/model.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const labels: Readonly<Record<string, string>> = en
const row: StaminaStatus = {
  groupId: '00000000-0000-4000-8000-000000000001' as PlanId, groupName: 'Pro',
  remainingPercent: 99.9987654321, nextOutputTps: 173, recovering: false,
  fullAt: null, accountingPending: false, asOf: '2026-11-07T18:00:00Z',
}
function fixture(): ComponentProps<typeof StaminaDebugReading> {
  return {
    group: { id: row.groupId, slug: 'pro', name: 'Pro' }, reading: row, failed: false, locale: 'en', refresh: vi.fn(),
    t: (key, values) => {
      const template = labels[key]
      if (template === undefined) throw new Error(`Missing test translation: ${key}`)
      return template.replace(/\{(\w+)\}/g, (_match: string, name: string) => {
        const value = values?.[name]
        if (value === undefined || value === null) return ''
        if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Test translation requires text or numbers')
        return String(value)
      })
    },
  }
}

const confirmSetting = (enabled: boolean): ConfigFormSnapshot<{ staminaDebug: boolean }> => ({
  status: 'ready', value: { staminaDebug: enabled }, base: {}, user: {}, revision: 1, writable: true,
})

describe('opt-in stamina diagnostics', () => {
  it('shows readings only when diagnostics are enabled for the composer', () => {
    const labels = fixture()
    let setting = confirmSetting(false)
    const useStaminaDebug: ComponentProps<typeof StaminaDebug>['useStaminaDebug'] = select => select(setting)
    const inputs: Partial<ComponentProps<typeof StaminaDebug>> = {
      t: labels.t,
      refreshStamina: labels.refresh,
      useProduct: select => select(initialProductSnapshot()),
      usePreferences: select => select({
        locale: 'en', theme: 'system', languages: [], conversationWidth: 'standard', canSetConversationWidth: true,
        fontSizes: { text: 14, code: 11, terminal: 13 },
      }),
      useStaminaModel: select => select({ current: null }),
      useResource: () => ({ status: 'none', value: undefined, failure: undefined }),
      useStaminaDebug,
    }
    const binding = inputs as ComponentProps<typeof StaminaDebug>
    const view = render(<StaminaDebug {...binding} />)
    expect(screen.queryByRole('status')).toBeNull()
    setting = confirmSetting(true)
    view.rerender(<StaminaDebug {...binding} />)
    expect(screen.getByRole('status').textContent).toContain(en.staminaDebugEmpty)
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    expect(labels.refresh).toHaveBeenCalledOnce()
  })

  it('only accepts a writable Host setting and recovers after a refused save', async () => {
    const labels = fixture()
    const firstSave = Promise.withResolvers<boolean>()
    const setStaminaDebug = vi.fn<(enabled: boolean) => Promise<boolean>>()
      .mockReturnValueOnce(firstSave.promise)
      .mockResolvedValueOnce(true)
    let setting: ConfigFormSnapshot<{ staminaDebug: boolean }> = {
      ...confirmSetting(false), status: 'loading', value: undefined,
    }
    const props: ComponentProps<typeof StaminaDebugToggle> = {
      t: labels.t,
      refreshStamina: labels.refresh,
      setStaminaDebug,
      useStaminaDebug: select => select(setting),
    }
    const view = render(<StaminaDebugToggle {...props} />)
    const checkbox = screen.getByRole<HTMLInputElement>('checkbox')
    expect(checkbox.disabled).toBe(true)
    setting = { ...confirmSetting(false), writable: false }
    view.rerender(<StaminaDebugToggle {...props} />)
    expect(checkbox.disabled).toBe(true)
    setting = confirmSetting(false)
    view.rerender(<StaminaDebugToggle {...props} />)
    fireEvent.click(checkbox)
    expect(checkbox.disabled).toBe(true)
    expect(setStaminaDebug).toHaveBeenCalledWith(true)
    await act(async () => { firstSave.resolve(false); await firstSave.promise })
    expect(checkbox.disabled).toBe(false)
    expect(checkbox.checked).toBe(false)
    expect(screen.getByRole('alert').textContent).toBe(en.staminaDebugSaveFailed)

    await act(async () => { fireEvent.click(checkbox); await Promise.resolve() })
    setting = confirmSetting(true)
    view.rerender(<StaminaDebugToggle {...props} />)
    expect(checkbox.checked).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows exact server percentages and server timestamps, without generation rates', () => {
    const props = fixture()
    const view = render(<StaminaDebugReading {...props} />)
    expect(view.container.textContent).toContain('Pro: 99.9987654321%')
    expect(view.container.querySelector('time')!.dateTime).toBe(row.asOf)
    expect(view.container.textContent).not.toMatch(/173|TPS|tok\/s|tokens\/s/)
    expect(view.getByRole('status').getAttribute('aria-live')).toBe('off')
    fireEvent.click(view.getByRole('button', { name: 'Refresh' }))
    expect(props.refresh).toHaveBeenCalledOnce()
    view.rerender(<StaminaDebugReading {...props} reading={{ ...row, remainingPercent: 99.987654321 }} />)
    expect(view.container.textContent).toContain('99.987654321%')
    expect(view.container.textContent).not.toContain('99.9987654321%')
  })
  it('retains the confirmed value during failures and exposes pending accounting', () => {
    const view = render(<StaminaDebugReading {...fixture()} reading={{ ...row, accountingPending: true }} failed />)
    expect(view.container.textContent).toContain('99.9987654321%')
    expect(view.container.textContent).toContain(en.staminaStale)
    expect(view.container.textContent).toContain(en.staminaDebugPending)
  })
  it('never invents a full reading when data is unknown or no enrollment is returned', () => {
    const props = fixture()
    const view = render(<StaminaDebugReading {...props} group={null} reading={undefined} />)
    expect(view.container.textContent).toContain(en.staminaDebugEmpty)
    expect(view.container.textContent).not.toContain('%')
    view.rerender(<StaminaDebugReading {...props} group={{ id: row.groupId, name: 'Max', slug: 'max' }} reading={undefined} />)
    expect(view.container.textContent).not.toContain('%')
    expect(view.container.textContent).toContain('Max: no stamina reading for this group')
    expect(view.container.textContent).not.toContain('Pro')
    view.rerender(<StaminaDebugReading {...props} group={null} reading={undefined} failed />)
    expect(view.container.textContent).toContain(en.staminaDebugFailed)
  })
})
