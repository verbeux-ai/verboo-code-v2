// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { Hero, RunningIndicator } from '../src/client/Hero.tsx'
import { pt } from '../src/client/locales.ts'

afterEach(cleanup)
const copy: Readonly<Record<string, string>> = pt
const t: ComponentProps<typeof Hero>['t'] = key => copy[key] ?? key

it('renders the first-open heading and an aria-hidden running indicator', () => {
  const { container } = render(<><Hero t={t} /><RunningIndicator /></>)
  expect(screen.getByRole('heading', { name: pt.homeTitle })).toBeTruthy()
  expect(container.querySelector('[data-verboo-running]')?.getAttribute('aria-hidden')).toBe('true')
})
