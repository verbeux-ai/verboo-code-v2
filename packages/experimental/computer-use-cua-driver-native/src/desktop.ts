import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'

const actions = ['windows', 'observe', 'screenshot', 'click', 'double_click', 'right_click', 'drag', 'type_text', 'press_key', 'scroll'] as const
const directions = ['up', 'down', 'left', 'right'] as const
const toolName = 'desktop_computer_use'
const input = z.strictObject({
  action: z.enum(actions),
  pid: z.number().int().positive().max(0xFFFFFFFF).optional(),
  window_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  element_token: z.string().min(1).max(512).optional(),
  x: z.number().nonnegative().optional(),
  y: z.number().nonnegative().optional(),
  to_x: z.number().nonnegative().optional(),
  to_y: z.number().nonnegative().optional(),
  text: z.string().min(1).max(4000).optional(),
  key: z.string().regex(/^[a-z0-9_-]{1,32}$/iu).optional(),
  direction: z.enum(directions).optional(),
  delivery_mode: z.enum(['background', 'foreground']).optional(),
})

const windowList = z.object({ structuredContent: z.object({
  windows: z.array(z.object({
    pid: z.number(),
    window_id: z.number(),
    app_name: z.string(),
    title: z.string().optional(),
    window_title: z.string().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
  })),
}) })

const screenshotResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.string(), data: z.string().optional() })),
})

const degradedObservation = z.object({ structuredContent: z.object({
  degraded: z.literal(true),
}) })

type Args = z.infer<typeof input>
type DriverCall = (tool: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
const windowsAccessibilityTimeoutMs = 5000

const messages = {
  windows: { en: 'Allow Computer Use to list open windows?', pt: 'Permitir que o Computer Use liste as janelas abertas?' },
  observe: { en: 'Allow Computer Use to inspect this window?', pt: 'Permitir que o Computer Use inspecione esta janela?' },
  screenshot: { en: 'Allow Computer Use to capture this window?', pt: 'Permitir que o Computer Use capture esta janela?' },
  input: { en: 'Allow Computer Use to send input to this window?', pt: 'Permitir que o Computer Use interaja com esta janela?' },
} as const

function coordinates(args: Args): Record<string, unknown> {
  if (args.element_token !== undefined) return { element_token: args.element_token }
  if (args.x === undefined && args.y === undefined) return {}
  if (args.x === undefined || args.y === undefined) throw new Error('Supply both coordinates or an element token.')
  return { x: args.x, y: args.y }
}

function inputParameters(args: Args): Record<string, unknown> {
  switch (args.action) {
    case 'windows':
    case 'observe':
    case 'screenshot':
      return {}
    case 'drag':
      if (args.x === undefined || args.y === undefined || args.to_x === undefined || args.to_y === undefined) {
        throw new Error('A drag requires start and end coordinates from the window screenshot.')
      }
      return { from_x: args.x, from_y: args.y, to_x: args.to_x, to_y: args.to_y }
    case 'type_text':
      if (args.text === undefined) throw new Error('Provide the text to type.')
      return { ...coordinates(args), text: args.text }
    case 'press_key':
      if (args.key === undefined) throw new Error('Provide one key.')
      return { ...coordinates(args), key: args.key }
    case 'scroll':
      if (args.direction === undefined) throw new Error('Provide a scroll direction.')
      return { ...coordinates(args), direction: args.direction }
    case 'click':
    case 'double_click':
    case 'right_click': {
      const target = coordinates(args)
      if (Object.keys(target).length === 0) throw new Error('Select a target from the current window.')
      return target
    }
  }
}

async function approve(ctx: Context, exec: Readonly<ToolExecution>, message: keyof typeof messages,
  signal: AbortSignal, target?: string): Promise<void> {
  const approval = ctx.get('approval')
  if (exec.agent === undefined || approval === undefined) throw new Error('Computer Use requires a conversation approval.')
  const description = messages[message]
  const detail = target === undefined ? '' : ` (${target})`
  const resolution = await approval.request({
    agent: exec.agent, toolName, callId: exec.callId, signal,
    reason: description.en,
    displayReason: { en: description.en + detail, pt: description.pt + detail },
  })
  signal.throwIfAborted()
  if (resolution !== 'allowed-once') throw new Error('Computer Use approval was declined or cancelled.')
}

/**
 * Restrict a desktop task to exact native windows and the conversation approval channel.
 * @param ctx - Desktop provider context and approval services.
 * @param call - Adapter for calls to the native driver.
 * @param signal - Cancellation signal for the provider.
 * @param wayland - Whether to limit input to Wayland accessibility operations.
 * @returns The Desktop tool with an approval gate for window operations.
 */
export function desktopComputerTool(ctx: Context, call: DriverCall, signal: AbortSignal, wayland = false):
ReturnType<typeof createMcpToolDefinition> {
  let busy = false
  return createMcpToolDefinition(ctx, {
    name: toolName,
    rawName: toolName,
    description: 'Operate an open desktop application with one-time approvals in the conversation. '
      + (wayland
        ? 'On Wayland (including XWayland), use observe, then click or type_text with a fresh element_token and background delivery. Verify the effect with a new observation. Window screenshots require compositor support. '
        : 'List windows, observe or capture an exact window, then click, type, press a key, drag or scroll. Verify the effect with a new observation. ')
      + (process.platform === 'darwin'
        ? 'If macOS denies input or capture, ask the user to grant the relevant access from the Computer Use menu and reopen the app if macOS asks. '
        : '')
      + 'Use this tool for operating system apps. Use the sidebar browser tools for web tasks and the workspace shell tool for commands.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: actions },
        pid: { type: 'integer', description: 'Process ID returned by windows.' },
        window_id: { type: 'integer', description: 'Exact window ID returned by windows.' },
        element_token: { type: 'string', description: 'Opaque token from the latest observation.' },
        x: { type: 'number' }, y: { type: 'number' },
        to_x: { type: 'number' }, to_y: { type: 'number' },
        text: { type: 'string' }, key: { type: 'string' },
        direction: { type: 'string', enum: directions },
        delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
      },
    },
    async call(raw, exec) {
      const args = input.parse(raw)
      const parameters = inputParameters(args)
      const active = AbortSignal.any([exec.signal, signal])
      active.throwIfAborted()
      if (busy) throw new Error('Another Computer Use operation is in progress.')
      busy = true
      try {
        if (args.action === 'windows') {
          await approve(ctx, exec, 'windows', active)
          return await call('list_windows', { on_screen_only: true }, active)
        }
        if (args.pid === undefined || args.window_id === undefined) throw new Error('List windows and select one exact window first.')
        if (args.action === 'screenshot') {
          const route = exec.agent?.session.requestHeader()?.config
          const provider = route?.provider ?? exec.agent?.options.provider
          const model = route?.model ?? exec.agent?.options.model
          const llm = ctx.get('llm')
          if (provider === undefined || model === undefined || llm === undefined ||
            !(await llm.resolveModelInfo(provider, model, active)).inputModalities?.includes('image')) {
            throw new Error('Computer Use screenshots require a model that accepts images. Choose one and retry.')
          }
          active.throwIfAborted()
        }
        const operation = args.action === 'observe' || args.action === 'screenshot' ? args.action : 'input'
        if (wayland && operation === 'input' && (
          (args.action !== 'click' && args.action !== 'type_text') || args.element_token === undefined
          || args.x !== undefined || args.y !== undefined || args.delivery_mode === 'foreground'
        )) {
          throw new Error('Wayland input requires click or type_text with an element_token from a fresh observation and background delivery.')
        }
        const target = { pid: args.pid, window_id: args.window_id }
        const currentWindow = async () => {
          const result = windowList.parse(await call('list_windows', { pid: target.pid, on_screen_only: true }, active))
          const window = result.structuredContent.windows.find(item => item.pid === target.pid && item.window_id === target.window_id)
          if (window === undefined) throw new Error('The selected window is no longer available.')
          const terminal = /terminal|powershell|cmd\.exe|konsole|ghostty|xterm|kitty|alacritty|wezterm/iu
          const protectedApp = /settings|control panel|verboo[ _-]+code|chatgpt|codex/iu
          if (terminal.test(window.app_name) || protectedApp.test(window.app_name)) {
            throw new Error('Use the workspace tools or take control to interact with this application.')
          }
          return window
        }
        const before = await currentWindow()
        const title = (before.window_title ?? before.title ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 120)
        const app = before.app_name.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 80)
        const description = [app, title, args.action, args.delivery_mode].filter(Boolean).join(' · ')
        await approve(ctx, exec, operation, active, description)
        if (!isDeepStrictEqual(await currentWindow(), before)) throw new Error('The window changed during approval. Observe it again.')
        active.throwIfAborted()
        if (operation !== 'input') {
          const observation = await call('get_window_state', {
            ...target,
            include_accessibility_tree: operation === 'observe',
            include_screenshot: operation === 'screenshot',
            max_elements: 500,
            max_dimension: 1600,
            // Windows UI Automation may need extra time to read the first control in a cold app.
            ...(operation === 'observe' && process.platform === 'win32'
              ? { timeout_ms: windowsAccessibilityTimeoutMs }
              : {}),
          }, active)
          if (wayland && operation === 'observe' && degradedObservation.safeParse(observation).success) {
            throw new Error('Wayland could not read the window accessibility tree reliably. Observe the window again before taking or confirming another action.')
          }
          if (operation === 'screenshot') {
            const result = screenshotResult.safeParse(observation)
            if (result.success && !result.data.isError && !result.data.content.some(part => part.type === 'image' && part.data)) {
              throw new Error('This display backend did not return a window screenshot. Use the window observation when available.')
            }
          }
          return observation
        }
        return await call(args.action, { ...target, ...parameters, delivery_mode: args.delivery_mode ?? 'background' }, active)
      } finally {
        busy = false
      }
    },
  })
}
