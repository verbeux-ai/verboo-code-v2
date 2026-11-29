import { describe, expect, it } from 'vitest'
import { parameterSchemaSpecToJsonSchema } from '@deepseek-ai/dsh-tools'
import { PAGE_ACTION_SCHEMA, VISUAL_ACTION_SCHEMA } from '../src/action-schemas.ts'

describe('Verboo browser action schemas', () => {
  it('compiles the DOM and screenshot action unions through the supported tool schema DSL', () => {
    expect(() => parameterSchemaSpecToJsonSchema({
      action: { ...PAGE_ACTION_SCHEMA, required: true },
    })).not.toThrow()

    const visualSchema = parameterSchemaSpecToJsonSchema({
      action: { ...VISUAL_ACTION_SCHEMA, required: true },
    })

    expect(visualSchema).toMatchObject({
      properties: {
        action: {
          oneOf: expect.arrayContaining([
            expect.objectContaining({
              properties: expect.objectContaining({
                x: {
                  type: 'number',
                  description: 'Horizontal position normalized to the screenshot width, from 0 to 1.',
                },
                y: {
                  type: 'number',
                  description: 'Vertical position normalized to the screenshot height, from 0 to 1.',
                },
              }),
            }),
          ]),
        },
      },
    })
  })
})
