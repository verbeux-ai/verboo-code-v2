#!/usr/bin/env node
/**
 * Stand-in for `ant`, Anthropic's command-line program, with the commands,
 * exit codes, and output the Claude route relies on. It keeps its sign-in in
 * ANTHROPIC_CONFIG_DIR and is approved through a loopback callback, as `ant` is.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

const directory = process.env.ANTHROPIC_CONFIG_DIR
const credential = join(directory, 'credential')
const command = process.argv.slice(2).join(' ')

if (command === '--version') console.log('ant version 0.0.0')
else if (command === 'auth print-credentials --access-token') {
  try { console.log(readFileSync(credential, 'utf8')) } catch { process.exitCode = 1 }
} else if (command === 'auth logout --all') rmSync(credential, { force: true })
else if (command.startsWith('auth login --no-browser --callback-port 0')) {
  const server = createServer((request, response) => {
    const code = new URL(request.url, 'http://localhost').searchParams.get('code')
    response.end()
    if (code === null) process.exit(1)
    mkdirSync(directory, { recursive: true })
    writeFileSync(credential, code)
    process.exit(0)
  }).listen(0, '127.0.0.1', () => {
    const callback = `http://127.0.0.1:${server.address().port}/callback`
    console.error(`Authorization URL:\n\n  https://platform.claude.com/oauth/authorize?redirect_uri=${encodeURIComponent(callback)}\n\nWaiting`)
  })
} else process.exitCode = 2
