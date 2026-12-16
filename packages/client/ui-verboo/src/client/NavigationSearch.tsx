import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { MenuSurface, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ProductProps } from './contracts.ts'
import { Glyph } from './Glyph.tsx'
import css from './Product.module.css'

/** An existing navigation command or a destination found in the local indexes. */
export interface NavigationResult {
  id: string
  title: string
  icon: ComponentProps<typeof Glyph>['name']
  run(): void
}

/** Open a keyboard-operated selector without moving the sidebar or conversation. */
export function NavigationSearch({ open, t, results, onClose }: {
  open: boolean
  t: ProductProps['t']
  results: readonly NavigationResult[]
  onClose(this: void): void
}) {
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState(0)
  const listId = useId()
  const list = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    if (list.current !== null) list.current.scrollTop = 0
  }, [open, query])
  const words = query.trim().toLocaleLowerCase().split(/\s+/u)
  const matches = results.filter(result => words.every(word => result.title.toLocaleLowerCase().includes(word)))
  const listed = query.trim() === '' ? [
    ...matches.filter(result => !result.id.startsWith('session:') && !result.id.startsWith('project:')),
    ...matches.filter(result => result.id.startsWith('session:')).slice(0, 10),
  ] : matches
  const selected = Math.min(position, listed.length - 1)
  const dismiss = useCallback(() => {
    setQuery('')
    setPosition(0)
    onClose()
  }, [onClose])
  const choose = (result: NavigationResult) => {
    dismiss()
    result.run()
  }
  return <Modal open={open} onClose={dismiss} title={t('searchShort')} headless className={[css.navigationSearch].join(' ')}>
    <input className={css.navigationSearchInput} data-modal-autofocus role="combobox"
      aria-label={t('navSearch')} placeholder={t('navSearch')} aria-expanded={open}
      aria-controls={listId} aria-autocomplete="list"
      aria-activedescendant={selected < 0 ? undefined : `${listId}-${selected}`}
      value={query} onChange={(event) => {
        setQuery(event.target.value)
        setPosition(0)
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          const result = listed[selected]
          if (result === undefined) return
          event.preventDefault()
          choose(result)
        } else if (listed.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault()
          const direction = event.key === 'ArrowDown' ? 1 : -1
          const next = (selected + direction + listed.length) % listed.length
          setPosition(next)
          list.current?.children.item(next)?.scrollIntoView({ block: 'nearest' })
        }
      }} />
    <MenuSurface compact opaque className={css.navigationSearchSurface}>
      <ul id={listId} ref={list} role="listbox" aria-label={t('searchShort')} className={css.navigationSearchResults}>
        {listed.map((result, index) => (
          <li key={result.id} id={`${listId}-${index}`} role="option" aria-selected={index === selected}
            title={result.title} onMouseDown={(event) => { event.preventDefault() }} onClick={() => { choose(result) }}>
            <Glyph name={result.icon} size={16} />
            <span>{result.title}</span>
          </li>
        ))}
      </ul>
    </MenuSurface>
    {listed.length === 0 && <p className={css.navigationSearchEmpty} role="status">{t('navNoResults')}</p>}
  </Modal>
}
