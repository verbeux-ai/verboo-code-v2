// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { BootPage } from '../src/boot-page.ts'

afterEach(() => { document.body.innerHTML = '' })

function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  return { el, page: new BootPage(el) }
}

describe('BootPage', () => {
  it('draws the loading skeleton before any plugin state arrives', () => {
    const { el } = mount()
    expect(el.firstElementChild?.getAttribute('data-dsh-boot')).toBe('')
    expect(el.textContent).toContain('Verboo Code')
    expect(el.textContent).toContain('Opening your workspace…')
    expect(el.querySelector('[data-dsh-boot-spinner]')?.textContent).toBe('∞')
  })

  it('keeps loading while entries are active or loading', () => {
    const { el, page } = mount()
    const spinner = el.querySelector('[data-dsh-boot-spinner]')
    expect(spinner?.textContent).toBe('∞')
    page.setState('a', 'active')
    page.setState('b', 'loading')
    expect(el.querySelector('[data-dsh-boot-spinner]')).toBe(spinner)
    page.setState('b', 'active')
    expect(el.querySelector('[data-dsh-boot-spinner]')).toBe(spinner)
    expect(el.textContent).toContain('Opening your workspace…')
    expect(el.textContent).not.toContain('Couldn’t open Verboo Code')
  })

  it('shows a useful startup failure without exposing internal package names', () => {
    const { el, page } = mount()
    page.setState('@deepseek-ai/dsh-client-ui-layout', 'failed')
    page.setState('ok', 'active')
    page.setState('@deepseek-ai/dsh-client-ui-tool', 'failed')
    expect(el.textContent).not.toContain('@deepseek-ai/dsh-client-ui-layout')
    expect(el.textContent).not.toContain('@deepseek-ai/dsh-client-ui-tool')
    expect(el.textContent).toContain('Couldn’t open Verboo Code')
    expect(el.textContent).not.toContain('ok')
    expect(el.textContent).not.toContain('Opening your workspace…')
  })

  it('keeps internal activation diagnostics out of the product failure screen', () => {
    const { el, page } = mount()
    const report = 'web boot: 1 entry did not activate\nx: pending (waiting for service: y)'
    page.fail(report)
    page.setState('a', 'active')
    expect(el.textContent).not.toContain(report)
    expect(el.querySelector('button')?.textContent).toBe('Try again')
    expect(el.textContent).not.toContain('Opening your workspace…')
  })

  it('detaches on disposal', () => {
    const { el, page } = mount()
    page.dispose()
    expect(el.childNodes).toHaveLength(0)
  })
})
