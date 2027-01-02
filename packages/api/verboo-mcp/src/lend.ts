/**
 * Tells which definitions can run on a server of the user, which has the projects of this computer and nothing else of it.
 *
 * @module
 */
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { isIP } from 'node:net'
import type { LentMcpServer } from './types.ts'

/** IPv4 ranges that mean this computer or its own network. */
const NEAR_IPV4 = /^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./

/** Whether an address leads to this computer or to its own network. */
function near(url: string): boolean {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(host) === 4) return NEAR_IPV4.test(host)
  if (isIP(host) === 6) return /^(?:::|f[cd]|fe[89ab])/.test(host)
  return !host.includes('.') || /\.(?:localhost|local|lan|internal|home\.arpa)$/.test(host)
}

/** Whether a value names something on the disk of this computer. `--option=value` counts by its value. */
async function onDisk(value: string): Promise<boolean> {
  for (const text of [value, value.slice(value.indexOf('=') + 1)]) {
    if (/^\.{1,2}[\\/]/.test(text)) return true
    const path = /^~[\\/]/.test(text) ? join(homedir(), text.slice(2)) : text
    if (isAbsolute(path) && await access(path).then(() => true, () => false)) return true
  }
  return false
}

/**
 * Tell whether a definition works on this computer only: its address is in this network, or it uses a file of this disk.
 * @param server - definition with its values.
 * @returns true when a server of the user could not run it.
 */
export async function onlyHere(server: LentMcpServer): Promise<boolean> {
  const { url, command = '', args = [], env = {} } = server
  if (url !== undefined) return near(url)
  if (/[\\/]/.test(command)) return true
  return (await Promise.all([...args, ...Object.values(env)].map(onDisk))).includes(true)
}
