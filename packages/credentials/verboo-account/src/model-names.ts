/** Names from models.dev for compatibility with routers that return a plan and model alias. */
const legacyModelNames = new Map([
  ['deepseek-v4-flash', 'DeepSeek V4 Flash'],
  ['deepseek-v4-flash-0731', 'DeepSeek V4 Flash 0731'],
  ['deepseek-v4-pro', 'DeepSeek V4 Pro'],
  ['deepseek-v4-pro-0813', 'DeepSeek V4 Pro 0813'],
  ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'],
  ['deepseek-v4.1-flash-1017', 'DeepSeek V4.1 Flash 1017'],
  ['glm-5.2', 'GLM-5.2'],
  ['glm-5.3', 'GLM-5.3'],
  ['glm-5.3-flash', 'GLM-5.3-Flash'],
  ['glm-5.3-flash-cheap', 'GLM-5.3-Flash'],
  ['glm-5.4', 'GLM-5.4'],
  ['hy4-flash', 'Hy4 flash'],
  ['jev-router', 'Verboo Auto'],
  ['kimi-k3', 'Kimi K3'],
  ['kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ['mimo-v2.6-flash', 'MiMo-V2.6-Flash'],
  ['minimax-m3.1', 'MiniMax-M3.1-Flash'],
  ['minimax-m3.1-flash', 'MiniMax-M3.1-Flash'],
  ['minimax-m4', 'MiniMax-M4'],
  ['qwen3.8-27b', 'Qwen3.8 27B'],
  ['qwen3.8-flash', 'Qwen3.8 Flash'],
  ['qwen3.8-max', 'Qwen3.8 Max'],
  ['qwen38-27b', 'Qwen3.8 27B'],
])

/**
 * Read a public name while keeping compatibility with the older route catalog.
 * @param id - the exact route identifier used to select the model.
 * @param name - display_name or an older name field from the router.
 * @returns a display label suitable for the composer and the model list.
 */
export function publicModelName(id: string, name: string | undefined): string {
  const route = id.slice(id.indexOf('/') + 1)
  const label = name?.trim()
  if (label && label !== id && label !== route && !label.endsWith(` (${route})`)) return label
  return legacyModelNames.get(route.toLowerCase()) ?? 'Verboo Code'
}
