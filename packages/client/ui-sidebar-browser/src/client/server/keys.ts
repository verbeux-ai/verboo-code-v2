/** What the keys and the mouse of this computer mean in a page that runs on Linux. */
import type { ServerBrowserInput } from '@deepseek-ai/dsh-api-verboo-product/types'

type KeyInput = Extract<ServerBrowserInput, { type: 'key' }>
type KeyFacts = Pick<KeyInput, 'key' | 'code' | 'keyCode' | 'text' | 'modifiers'>

/** Modifier bits of the protocol. */
export const MODIFIER = { alt: 1, control: 2, meta: 4, shift: 8 } as const

/** What one key press does. */
export type PageKey =
  /** The system composes a character, or the field receives a paste. */
  | { readonly do: 'native' }
  /** A command of the application, or nothing that a page uses. */
  | { readonly do: 'nothing' }
  /** The focus goes back to the controls around the page. */
  | { readonly do: 'leave' }
  | { readonly do: 'copy'; readonly cut: boolean }
  /** Goes down now, and up with the key. */
  | { readonly do: 'press'; readonly key: KeyFacts }
  /** Complete presses, one after the other. */
  | { readonly do: 'tap'; readonly keys: readonly KeyFacts[] }
  | { readonly do: 'text'; readonly text: string }

/** Keyboard event fields that decide what a key does. */
export type KeySource = Pick<KeyboardEvent, 'key' | 'code' | 'keyCode' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing'>

const NAMED: Readonly<Record<string, number>> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46,
}
/** Combinations that edit text. Every other one belongs to the application. */
const EDITING = new Set(['a', 'b', 'i', 'u', 'y', 'z'])

function named(key: string, modifiers: number): KeyFacts {
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- callers pass keys of this table.
  return { key, code: key, keyCode: NAMED[key]!, text: key === 'Enter' ? '\r' : '', modifiers }
}

/**
 * Read one key press.
 * @param event - keyboard event.
 * @param mac - whether this computer follows the shortcuts of macOS.
 * @returns what it does in the page.
 */
export function readKey(event: KeySource, mac: boolean): PageKey {
  const { key, code, altKey, ctrlKey, metaKey, shiftKey } = event
  // oxlint-disable-next-line typescript/no-deprecated -- pages still read this number, and 229 marks a composition in every engine.
  const { keyCode } = event
  if (event.isComposing || keyCode === 229 || key === 'Dead' || key === 'Process') return { do: 'native' }
  if (key === 'Escape' && shiftKey) return { do: 'leave' }
  const shift = shiftKey ? MODIFIER.shift : 0
  const letter = key.toLowerCase()
  if ((mac ? metaKey && !ctrlKey : ctrlKey && !metaKey) && !altKey) {
    if (letter === 'v') return { do: 'native' }
    if (letter === 'c' || letter === 'x') return { do: 'copy', cut: letter === 'x' }
    if (EDITING.has(letter)) return { do: 'tap', keys: [{ key: letter, code, keyCode, text: '', modifiers: MODIFIER.control | shift }] }
    if (mac) return macCommand(key, shift)
    return key in NAMED ? { do: 'tap', keys: [named(key, MODIFIER.control | shift)] } : { do: 'nothing' }
  }
  if (metaKey) return { do: 'nothing' }
  if (key.length === 1) {
    // Option on a Mac and AltGr elsewhere write characters.
    if (altKey && (mac || ctrlKey)) return { do: 'text', text: key }
    if (ctrlKey) {
      if (letter === 'a' || letter === 'e') return { do: 'tap', keys: [named(letter === 'a' ? 'Home' : 'End', shift)] }
      return { do: 'nothing' }
    }
    return altKey ? { do: 'nothing' } : { do: 'press', key: { key, code, keyCode, text: key, modifiers: shift } }
  }
  if (!(key in NAMED)) return { do: 'nothing' }
  // Option moves by words on a Mac, as Control does elsewhere.
  const word = mac ? altKey || ctrlKey : ctrlKey
  return { do: 'press', key: named(key, (word ? MODIFIER.control : 0) | (!mac && altKey ? MODIFIER.alt : 0) | shift) }
}

/** Command with an arrow or an erasing key reaches the end of a line or of the text. */
function macCommand(key: string, shift: number): PageKey {
  switch (key) {
    case 'ArrowLeft': return { do: 'tap', keys: [named('Home', shift)] }
    case 'ArrowRight': return { do: 'tap', keys: [named('End', shift)] }
    case 'ArrowUp': return { do: 'tap', keys: [named('Home', MODIFIER.control | shift)] }
    case 'ArrowDown': return { do: 'tap', keys: [named('End', MODIFIER.control | shift)] }
    case 'Backspace': return { do: 'tap', keys: [named('Home', MODIFIER.shift), named('Backspace', 0)] }
    case 'Delete': return { do: 'tap', keys: [named('End', MODIFIER.shift), named('Delete', 0)] }
    case 'Enter': return { do: 'tap', keys: [named('Enter', MODIFIER.control | shift)] }
    default: return { do: 'nothing' }
  }
}

/**
 * Encode one direction of a key.
 * @param facts - key.
 * @param event - whether it goes down or up.
 * @param repeat - whether it is held.
 * @returns message for the server.
 */
export function keyInput(facts: KeyFacts, event: 'down' | 'up', repeat = false): KeyInput {
  return { type: 'key', event, ...facts, text: event === 'down' ? facts.text : '', repeat }
}

/**
 * Read the modifiers of a mouse event.
 * @param event - mouse event.
 * @param mac - whether this computer follows the shortcuts of macOS.
 * @returns their bits, with Command as Control.
 */
export function mouseModifiers(event: Pick<MouseEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>, mac: boolean): number {
  const control = mac ? event.metaKey : event.ctrlKey
  return (event.altKey ? MODIFIER.alt : 0) | (control ? MODIFIER.control : 0) | (event.shiftKey ? MODIFIER.shift : 0)
}

/**
 * Read which mouse button changed.
 * @param event - mouse event.
 * @param mac - whether Control with the main button asks for a menu.
 * @returns name of the button.
 */
export function mouseButton(event: Pick<MouseEvent, 'button' | 'ctrlKey'>, mac: boolean): 'left' | 'middle' | 'right' | 'back' | 'forward' {
  if (mac && event.button === 0 && event.ctrlKey) return 'right'
  return (['left', 'middle', 'right', 'back', 'forward'] as const)[event.button] ?? 'left'
}

/**
 * Name the keys that paste on this computer.
 * @param mac - whether this computer is a Mac.
 * @returns keys as its menus show them.
 */
export function pasteKeys(mac: boolean): string {
  return mac ? '⌘V' : 'Ctrl+V'
}
