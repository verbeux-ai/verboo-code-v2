/** Result format of the tools of this package. @module */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** A JSON value that the model reads as text. */
export const output = {
  schema: { type: 'json' },
  render(_args: unknown, value: JsonValue) {
    return [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }]
  },
} as const
