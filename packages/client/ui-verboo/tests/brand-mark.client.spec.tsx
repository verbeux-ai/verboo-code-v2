// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AssistantMark, Brand, BrandMark } from '../src/client/Brand.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('keeps one accessible brand label at either size', () => {
  const messages: Readonly<Record<string, string>> = en
  const t = (key: string) => messages[key] ?? key
  const view = render(<Brand t={t} />)
  const mark = screen.getByRole('img', { name: en.product })
  const mascot = mark.querySelector('img')
  expect(mascot?.getAttribute('width')).toBe('26')
  expect(mascot?.getAttribute('alt')).toBe('')
  view.rerender(<Brand large t={t} />)
  expect(mark.hasAttribute('data-large')).toBe(true)
  expect(mascot?.getAttribute('width')).toBe('32')
  expect(mascot?.getAttribute('height')).toBe('32')
})

describe('assistant mark', () => {
  it('draws the mascot on the reply that closes the Turn', () => {
    const view = render(<AssistantMark closing />)
    expect(view.container.querySelector('img')).not.toBeNull()
  })

  it('draws nothing on a reply that only continues the Turn', () => {
    const view = render(<AssistantMark closing={false} />)
    expect(view.container.querySelector('img')).toBeNull()
    expect(view.container.innerHTML).toBe('')
  })

  it('keeps the bare mark available to surfaces outside the transcript', () => {
    const view = render(<BrandMark />)
    expect(view.container.querySelector('img')).not.toBeNull()
  })
})
