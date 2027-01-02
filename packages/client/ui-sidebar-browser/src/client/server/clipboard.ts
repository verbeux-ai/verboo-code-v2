/** The clipboard of this computer with a page of a server. */
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'

/**
 * Copy a text that the page sends a moment later. The system accepts it only when the copy starts with the key or the click.
 * @param text - text, or an empty one when nothing is selected, which leaves the clipboard as it is.
 * @returns whether the text was copied.
 */
export async function copyLater(text: Promise<string>): Promise<boolean> {
  // Insecure contexts have no clipboard, although its type is always there.
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (typeof ClipboardItem === 'function' && navigator.clipboard?.write !== undefined) {
    const content = text.then((value) => {
      if (value === '') throw new Error('nothing is selected')
      return new Blob([value], { type: 'text/plain' })
    })
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': content })])
      return true
    } catch (_error) {
      // An engine that takes no promise still accepts the text itself below.
    }
  }
  const value = await text
  return value !== '' && await writeClipboard(value)
}

/**
 * Read the clipboard for the menu of the page.
 * @returns its text, or undefined when the system does not allow it without the shortcut.
 */
export async function readClipboard(): Promise<string | undefined> {
  try {
    return await navigator.clipboard.readText()
  } catch (_error) {
    // The user can always paste with the keyboard.
    return undefined
  }
}
