/** Requests to the desktop application, which owns the switch, the limits and the input. */
import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Private transport published by the desktop Host. */
export interface DesktopComputer {
  /**
   * Run one native operation.
   * @param sessionId - conversation that the operation belongs to.
   * @param command - operation understood by the desktop application.
   * @param signal - cancellation; the desktop releases pressed buttons and keys.
   * @returns the operation's reply.
   */
  request(sessionId: string, command: Record<string, JsonValue>, signal: AbortSignal): Promise<JsonValue>
}

const windowFields = {
  id: z.number(), pid: z.number(), app: z.string(), appId: z.string(), title: z.string(),
  x: z.number(), y: z.number(), width: z.number(), height: z.number(), screen: z.boolean(),
}
const windowSchema = z.object(windowFields)
const viewFields = {
  window: windowSchema.nullable(),
  image: z.object({ data: z.string(), width: z.number(), height: z.number() }).nullable(),
}

/** Reply schemas by operation name. */
export const replies = {
  state: z.object({ on: z.boolean(), supported: z.boolean(), epoch: z.number(), shortcut: z.string() }),
  windows: z.object({ windows: z.array(z.object({ ...windowFields, blocked: z.boolean() })) }),
  find: z.object({ app: z.string(), appId: z.string(), target: z.string() }),
  open: windowSchema,
  view: z.object(viewFields),
  /** The screen changed, the user wrote a message, or nothing happened in time. */
  wait: z.object({ ...viewFields, ended: z.enum(['changed', 'message', 'nothing']) }),
} as const

/** A visible window, or a whole screen, in desktop coordinates. */
export type DesktopWindow = z.infer<typeof windowSchema>
/** A window or screen with the picture an operation returned. */
export type DesktopView = z.infer<typeof replies.view>

const failure = z.object({ error: z.string() })

/** What the model can do about each native refusal. */
const explanations: Record<string, string> = {
  turned_off: 'The user turned computer control off. Stop, and continue only if they turn it on again.',
  desktop_unavailable: 'The desktop did not answer. Nothing was sent.',
  capture_not_allowed: 'The system does not let Verboo Code see the screen yet. Ask the user to allow it with the computer button in the conversation and to reopen the app if the system asks.',
  input_not_allowed: 'The system does not let Verboo Code use the pointer and keyboard yet. Ask the user to allow it with the computer button in the conversation.',
  app_blocked: 'This stays with the user: it is Verboo Code itself or a dialog in which the system asks for a password or a permission. Use wait_for_user for this step.',
  own_window: 'Verboo Code itself is at this position or has the keyboard. Nothing was sent. Act on the application through its own window_id, or click on it first.',
  app_not_found: 'No installed application has this name. Ask the user for the exact name.',
  app_not_opened: 'The system could not open this application.',
  app_without_window: 'The application opened without showing a window in time. List the windows again.',
  window_gone: 'This window is not on screen anymore. List the windows again.',
  window_changed: 'The window moved or changed its size after the last picture. Nothing was sent. Take a new screenshot.',
  window_not_in_front: 'The system did not bring this window to the front. Nothing was sent. Use wait_for_user and ask for a click on it.',
  window_covered: 'Another application covers this position. Nothing was sent. Take a new screenshot, or use wait_for_user to have the other window moved.',
  window_elevated: 'This program runs as administrator and ignores input from Verboo Code. Use wait_for_user for this step.',
  outside_window: 'The position is outside the last picture.',
  keys_reserved: 'This combination opens the Verboo bar, or locks or ends the session of the user. Nothing was sent.',
  unknown_key: 'Unknown key. Use names such as enter, tab, escape, left, pagedown, f5 or one character.',
  typing_interrupted: 'Another window took the keyboard while typing. Part of the text was typed. Take a screenshot before you continue.',
  capture_failed: 'The window could not be captured. An input may have been sent. List the windows and take a screenshot before acting again.',
  input_failed: 'The system refused the input. Take a screenshot before acting again.',
  cancelled: 'The operation was stopped. Take a screenshot before acting again.',
}

/**
 * Read one reply and turn a native refusal into an explanation for the model.
 * @param schema - fields of a successful reply.
 * @param value - reply from the desktop application.
 * @returns the validated reply.
 */
export function readReply<T>(schema: z.ZodType<T>, value: JsonValue): T {
  const refused = failure.safeParse(value)
  if (refused.success) {
    throw new Error(explanations[refused.data.error] ?? 'The desktop refused this operation. Take a screenshot before acting again.')
  }
  return schema.parse(value)
}
