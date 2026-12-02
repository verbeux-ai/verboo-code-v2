import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { defineTool, parameterSchemaSpecToJsonSchema, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { PAGE_ACTION_SCHEMA, VISUAL_ACTION_SCHEMA } from '../src/action-schemas.ts'
import { registerTool } from '../src/tool-registration.ts'

describe('Verboo browser action schemas', () => {
  it('compiles the DOM and screenshot action unions through the supported tool schema DSL', () => {
    expect(() => parameterSchemaSpecToJsonSchema({
      action: { ...PAGE_ACTION_SCHEMA, required: true },
    })).not.toThrow()

    const visualSchema = parameterSchemaSpecToJsonSchema({
      action: { ...VISUAL_ACTION_SCHEMA, required: true },
    })

    const coordinates: unknown = expect.objectContaining({
      x: {
        type: 'number',
        description: 'Horizontal position normalized to the screenshot width, from 0 to 1.',
      },
      y: {
        type: 'number',
        description: 'Vertical position normalized to the screenshot height, from 0 to 1.',
      },
    })
    const action: unknown = expect.objectContaining({ properties: coordinates })
    expect(visualSchema).toHaveProperty(['properties', 'action', 'oneOf'], expect.arrayContaining([action]))
  })

  it('registers browser actions with a closed parameter root and preserves their handlers', () => {
    const ctx = new Context()
    const register = vi.fn<(definition: ToolDefinition) => void>()
    Object.defineProperty(ctx, 'tools', { value: { register } })
    const tool = defineTool({
      name: 'fixture_browser_action',
      description: 'Fixture for browser action registration.',
      parameters: { target: { type: 'string', description: 'Fixture target.', required: true } },
      output: { schema: { type: 'string' }, render: () => [] },
      execute: async () => 'fixture',
    })
    const declared: ToolDefinition = { ...tool, parameters: { ...tool.parameters, additionalProperties: true } }
    registerTool(ctx, declared)
    expect(register).toHaveBeenCalledExactlyOnceWith({
      ...declared, parameters: { ...declared.parameters, additionalProperties: false },
    })
    expect(declared.parameters.additionalProperties).toBe(true)
  })
})
