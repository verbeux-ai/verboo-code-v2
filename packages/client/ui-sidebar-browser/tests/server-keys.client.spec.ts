// @vitest-environment jsdom
/** Keys and mouse of every system, as a page on Linux understands them. */
/* oxlint-disable typescript/no-deprecated -- input methods are told apart only by keyCode, which the page needs too. */
import { describe, expect, it } from 'vitest'
import { keyInput, MODIFIER, mouseButton, mouseModifiers, pasteKeys, readKey, type KeySource } from '../src/client/server/keys.ts'

const press = (key: string, more: Partial<KeySource> = {}): KeySource => ({
  key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, keyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
  altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, ...more,
})
const codes = (result: ReturnType<typeof readKey>) => result.do === 'tap' ? result.keys.map(one => [one.key, one.modifiers])
  : result.do === 'press' ? [[result.key.key, result.key.modifiers]] : result.do

describe('keys', () => {
  it('writes characters and keeps their case', () => {
    expect(readKey(press('a'), true)).toEqual({ do: 'press', key: { key: 'a', code: 'KeyA', keyCode: 65, text: 'a', modifiers: 0 } })
    expect(readKey(press('A', { shiftKey: true }), false)).toEqual({ do: 'press', key: { key: 'A', code: 'KeyA', keyCode: 65, text: 'A', modifiers: MODIFIER.shift } })
    expect(readKey(press('Enter'), false)).toEqual({ do: 'press', key: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r', modifiers: 0 } })
  })

  it('leaves accents, input methods and pastes to the system', () => {
    for (const event of [press('Dead'), press('a', { isComposing: true }), press('Process'), press('x', { keyCode: 229 })]) {
      expect(readKey(event, true)).toEqual({ do: 'native' })
    }
    expect(readKey(press('v', { metaKey: true }), true)).toEqual({ do: 'native' })
    expect(readKey(press('v', { ctrlKey: true }), false)).toEqual({ do: 'native' })
  })

  it('copies and cuts with the shortcut of this computer', () => {
    expect(readKey(press('c', { metaKey: true }), true)).toEqual({ do: 'copy', cut: false })
    expect(readKey(press('X', { ctrlKey: true }), false)).toEqual({ do: 'copy', cut: true })
  })

  it.each([
    ['a', { metaKey: true }, [['a', MODIFIER.control]]],
    ['z', { metaKey: true, shiftKey: true }, [['z', MODIFIER.control | MODIFIER.shift]]],
    ['ArrowLeft', { metaKey: true }, [['Home', 0]]],
    ['ArrowRight', { metaKey: true, shiftKey: true }, [['End', MODIFIER.shift]]],
    ['ArrowUp', { metaKey: true }, [['Home', MODIFIER.control]]],
    ['ArrowDown', { metaKey: true }, [['End', MODIFIER.control]]],
    ['Backspace', { metaKey: true }, [['Home', MODIFIER.shift], ['Backspace', 0]]],
    ['Delete', { metaKey: true }, [['End', MODIFIER.shift], ['Delete', 0]]],
    ['Enter', { metaKey: true }, [['Enter', MODIFIER.control]]],
    ['ArrowLeft', { altKey: true }, [['ArrowLeft', MODIFIER.control]]],
    ['a', { ctrlKey: true }, [['Home', 0]]],
    ['e', { ctrlKey: true }, [['End', 0]]],
    ['k', { metaKey: true }, 'nothing'],
    ['k', { ctrlKey: true }, 'nothing'],
    ['a', { ctrlKey: true, metaKey: true }, 'nothing'],
  ] as const)('reads %s with %j on a Mac', (key, more, want) => {
    expect(codes(readKey(press(key, more), true))).toEqual(want)
  })

  it.each([
    ['a', { ctrlKey: true }, [['a', MODIFIER.control]]],
    ['ArrowLeft', { ctrlKey: true, shiftKey: true }, [['ArrowLeft', MODIFIER.control | MODIFIER.shift]]],
    ['ArrowLeft', { altKey: true }, [['ArrowLeft', MODIFIER.alt]]],
    ['ArrowLeft', { altKey: true, ctrlKey: true }, [['ArrowLeft', MODIFIER.alt | MODIFIER.control]]],
    ['k', { ctrlKey: true }, 'nothing'], ['f', { altKey: true }, 'nothing'], ['F5', {}, 'nothing'], ['Shift', { shiftKey: true }, 'nothing'],
  ] as const)('reads %s with %j elsewhere', (key, more, want) => {
    expect(codes(readKey(press(key, more), false))).toEqual(want)
  })

  it('writes what Option and AltGr produce', () => {
    expect(readKey(press('@', { altKey: true }), true)).toEqual({ do: 'text', text: '@' })
    expect(readKey(press('€', { altKey: true, ctrlKey: true }), false)).toEqual({ do: 'text', text: '€' })
  })

  it('lets the keyboard leave the page', () => {
    expect(readKey(press('Escape', { shiftKey: true }), true)).toEqual({ do: 'leave' })
    expect(codes(readKey(press('Escape'), true))).toEqual([['Escape', 0]])
  })

  it('sends the text only when the key goes down', () => {
    const key = { key: 'a', code: 'KeyA', keyCode: 65, text: 'a', modifiers: 0 }
    expect(keyInput(key, 'down', true)).toEqual({ type: 'key', event: 'down', ...key, repeat: true })
    expect(keyInput(key, 'up')).toEqual({ type: 'key', event: 'up', ...key, text: '', repeat: false })
  })
})

it('reads the mouse of each system', () => {
  const event = { altKey: true, ctrlKey: false, metaKey: true, shiftKey: true }
  expect(mouseModifiers(event, true)).toBe(MODIFIER.alt | MODIFIER.control | MODIFIER.shift)
  expect(mouseModifiers(event, false)).toBe(MODIFIER.alt | MODIFIER.shift)
  expect([0, 1, 2, 3, 4, 9].map(button => mouseButton({ button, ctrlKey: false }, true))).toEqual(['left', 'middle', 'right', 'back', 'forward', 'left'])
  expect(mouseButton({ button: 0, ctrlKey: true }, true)).toBe('right')
  expect(mouseButton({ button: 0, ctrlKey: true }, false)).toBe('left')
})

it('names the keys that paste', () => {
  expect([true, false].map(pasteKeys)).toEqual(['⌘V', 'Ctrl+V'])
})
