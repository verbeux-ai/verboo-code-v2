/** Supported argument schemas for the page interaction tools. @module */

/** DOM-first actions against controls from a fresh page observation. */
export const PAGE_ACTION_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'click', required: true },
        targetRef: { type: 'string', required: true },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'type', required: true },
        targetRef: { type: 'string', required: true },
        text: { type: 'string', required: true, description: 'Replacement text, up to 20000 characters.' },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'select', required: true },
        targetRef: { type: 'string', required: true },
        value: { type: 'string', required: true, description: 'Exact native select option value or unique label from the latest page observation, up to 2000 characters.' },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'press', required: true },
        targetRef: { type: 'string', required: true },
        key: { type: 'string', required: true, description: 'A supported key such as Enter, Tab, Escape, an arrow key, a letter, or a digit.' },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'focus', required: true },
        targetRef: { type: 'string', required: true },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'scroll', required: true },
        direction: { type: 'string', enum: ['up', 'down'], required: true },
        amount: { type: 'integer', description: 'Scroll distance in pixels from 100 to 2000; defaults to 600.' },
      },
      additionalProperties: false,
    },
  ],
} as const

/** Screenshot-bound actions used only when DOM inspection cannot find a target. */
export const VISUAL_ACTION_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'click', required: true },
        screenshotRef: { type: 'string', required: true },
        x: { type: 'number', required: true, description: 'Horizontal position normalized to the screenshot width, from 0 to 1.' },
        y: { type: 'number', required: true, description: 'Vertical position normalized to the screenshot height, from 0 to 1.' },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'type', required: true },
        screenshotRef: { type: 'string', required: true },
        text: { type: 'string', required: true, description: 'Replace text in the currently focused non-sensitive page control, up to 20000 characters.' },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'press', required: true },
        screenshotRef: { type: 'string', required: true },
        key: { type: 'string', required: true, description: 'Enter, Tab, Escape, Backspace, Delete, an arrow key, one letter, or one digit.' },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'scroll', required: true },
        screenshotRef: { type: 'string', required: true },
        x: { type: 'number', required: true, description: 'Horizontal position normalized to the screenshot width, from 0 to 1.' },
        y: { type: 'number', required: true, description: 'Vertical position normalized to the screenshot height, from 0 to 1.' },
        direction: { type: 'string', enum: ['up', 'down'], required: true },
      },
      additionalProperties: false,
    },
  ],
} as const
