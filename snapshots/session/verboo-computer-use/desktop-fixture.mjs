/** Desktop replies and the user's permission for the recorded run; no application is touched. */
export const name = 'desktop-fixture'
export const inject = ['computerUse', 'tools', 'llm']

const notes = { id: 7, pid: 42, app: 'Notes', appId: 'com.example.notes', title: 'Shopping list', x: 0, y: 0, width: 8, height: 4 }
const replies = {
  state: { on: true, supported: true, epoch: 1, shortcut: 'ctrl+space' },
  windows: { windows: [{ ...notes, blocked: false }] },
}
const view = { window: notes, image: { data: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDkqKKK/RT1j//Z', width: 8, height: 4 } }

/** Mount the provider behind the recorded desktop transport. */
export async function apply(ctx) {
  ctx.provide('desktopComputer', { request: async (_session, command) => replies[command.type] ?? view })
  ctx.on('approval/request', (request, next) => request.toolName === 'desktop_computer_use' ? Promise.resolve('allowed-once') : next())
  await ctx.plugin(await import('@deepseek-ai/dsh-verboo-computer-use'))
}
