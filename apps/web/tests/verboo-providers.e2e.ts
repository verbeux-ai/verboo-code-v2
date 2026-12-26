/**
 * Browser coverage for Connections → Providers over the shipped Verboo profile:
 * the reader installs the sign-in program, signs in to the Claude Console, uses
 * a Claude model with a tool, and disconnects. A loopback double answers for
 * Anthropic and for the product API, and a script stands in for `ant`.
 */
import { createServer } from 'node:http'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, vi } from 'vitest'
import { launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { saveFailureShot, writeComposerDraft } from './support.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ARTIFACTS = process.env.PROVIDERS_QA_DIR ?? join(tmpdir(), 'verboo-providers-qa')
const ACCOUNT = '00000000-0000-4000-8000-000000000004'
/** A Console token has the prefix that pi-ai takes for a Claude plan token. */
const TOKEN = 'sk-ant-oat01-providers-e2e'

const yes = { supported: true }
/** Models the double's workspace lists, newest first. The first one exists only here. */
const LISTED = [
  ['claude-opus-9', 'Claude Opus 9'], ['claude-haiku-5-5', 'Claude Haiku 5.5'],
  ['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-opus-5', 'Claude Opus 5'],
].map(([id, name]) => ({
  type: 'model', id, display_name: name, lifecycle: 'active', line: id!.split('-')[1], max_input_tokens: 1_000_000, max_tokens: 128_000,
  capabilities: {
    image_input: yes, effort: { ...yes, low: yes, medium: yes, high: yes, xhigh: yes, max: yes },
    thinking: { ...yes, types: { adaptive: yes, disabled: { supported: false } } },
  },
}))

interface ClaudeRequest {
  model: string
  thinking?: { block_binding?: { prefix_mismatch_behavior?: string } }
  tools?: { name: string }[]
  messages: { role: string; content: string | { type: string; signature?: string; tool_use_id?: string }[] }[]
}

/** Serialize one Messages API stream whose reply holds signed thinking and one more block. */
function reply(request: ClaudeRequest, block: { text: string } | { tool: string; input: object }): string {
  const usage = { input_tokens: 10, output_tokens: 0 }
  const events = [
    { type: 'message_start', message: { id: 'msg_e2e', type: 'message', role: 'assistant', model: request.model, content: [], stop_reason: null, usage } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed-by-the-double' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: 'text' in block
      ? { type: 'text', text: '' } : { type: 'tool_use', id: 'toolu_e2e', name: block.tool, input: {} } },
    { type: 'content_block_delta', index: 1, delta: 'text' in block
      ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'text' in block ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ]
  return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
}

/** Loopback Anthropic API that accepts one access token, beside an empty product API. */
async function claudeDouble() {
  const requests: ClaudeRequest[] = []
  const server = createServer((req, res) => {
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)) }
    if (!req.url?.startsWith('/v1/')) {
      if (req.url?.startsWith('/api/me/connections')) json(200, { data: { available: false, toolkits: [], accounts: [] } })
      else json(200, { data: [] })
      return
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}` || req.headers['x-api-key'] !== undefined
      || req.headers['user-agent']?.includes('claude-cli')) {
      json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid bearer token' } })
      return
    }
    if (req.method === 'GET') {
      json(200, { has_more: false, data: LISTED })
      return
    }
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
    req.on('end', () => {
      const request = JSON.parse(body) as ClaudeRequest
      requests.push(request)
      const answered = JSON.stringify(request.messages).includes('toolu_e2e')
      const usesTool = request.tools?.some(tool => tool.name === 'todo_write') === true && !answered
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(reply(request, usesTool
        ? { tool: 'todo_write', input: { todos: [{ content: 'Check the provider', status: 'in_progress' }] } }
        : { text: 'Claude answered through the double.' }))
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Loopback API did not start')
  return {
    requests, origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}

// Windows cannot start the script that stands in for `ant`.
describe.skipIf(webSnapshotMode() === 'record' || process.platform === 'win32')('Verboo providers in the built application', () => {
  let double: Awaited<ReturnType<typeof claudeDouble>>
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let directory: string
  const claude = () => page.getByRole('group', { name: 'Claude', exact: true })
  const openProviders = async () => {
    await page.getByRole('button', { name: 'Connections', exact: true }).first().click()
    await page.getByRole('button', { name: 'Providers', exact: true }).click()
    await claude().waitFor()
  }
  /** Click a control that opens the approval page and report where the browser would return. */
  const approvalCallback = async (click: () => Promise<void>) => {
    const opened = page.context().waitForEvent('page')
    await click()
    const approval = await opened
    await approval.waitForURL('https://platform.claude.com/oauth/authorize?**')
    const callback = new URL(approval.url()).searchParams.get('redirect_uri')!
    await approval.close()
    await page.getByRole('dialog').getByText(/Approve access on the page/).waitFor()
    await page.screenshot({ path: join(ARTIFACTS, 'claude-waiting.png'), animations: 'disabled' })
    return callback
  }
  /** Sign in with the answer the Claude Console would send. */
  const approve = async (click: () => Promise<void>, answer: string) => {
    await fetch(`${await approvalCallback(click)}?${answer}`)
  }
  /** Open the model list and report the names it offers. */
  const openModels = async () => {
    await page.getByRole('button', { name: /^Select model/ }).click()
    await page.locator('[data-model-quick-controls] [data-model-menu-current]').click()
    const list = page.getByRole('menu', { name: 'Model', exact: true })
    await list.getByRole('menuitemradio', { name: 'Fixture model', exact: true }).waitFor()
    return list
  }

  beforeAll(async () => {
    double = await claudeDouble()
    directory = await mkdtemp(join(tmpdir(), 'verboo-providers-browser-'))
    await mkdir(ARTIFACTS, { recursive: true })
    await mkdir(join(directory, 'project'))
    const fixture = (path: string) => JSON.stringify(fileURLToPath(new URL(`./fixtures/${path}`, import.meta.url)))
    const origin = JSON.stringify(double.origin)
    const overlay = join(directory, 'providers.patch.yml')
    await writeFile(overlay, `- id: verboo-account
  disabled: true
- id: llm-anthropic-console
  config:
    baseURL: ${origin}
    allowLoopbackHttp: true
    executable: ${JSON.stringify(join(directory, 'ant'))}
- id: verboo-product
  config:
    apiOrigin: ${origin}
    routerBaseURL: ${JSON.stringify(double.origin + '/router/v1')}
    allowLoopbackHttp: true
- id: agent-default-model
  config:
    provider: deepseek-account
    model: unlimited/deepseek-v4-flash
- insert:
    - id: providers-fixture-account
      name: ${fixture('verboo-stamina/account.mjs')}
      config:
        accountId: ${ACCOUNT}
        apiOrigin: ${origin}
`)
    scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [{ dir: join(ROOT, 'packages/bundle/verboo-app'), enabled: true }] },
      welcomeNoticePending: true,
      replayFixture: join(ROOT, 'apps/web/tests/fixtures/model-badge/session.v4.jsonl'),
      replayProvidersOnly: true,
      replayProviders: [
        { id: 'deepseek-account', name: 'Verboo Code fixture', models: [{ id: 'unlimited/deepseek-v4-flash', name: 'Fixture model', contextWindow: 128000 }] },
        { id: 'deepseek-official', name: 'Recorded fixture provider', models: [{ id: 'deepseek-v4-flash', name: 'Recorded fixture model', contextWindow: 128000 }] },
      ],
      extraOverlayPath: [join(ROOT, 'apps/web/tests/pin-browse-picker.overlay.yml'), overlay],
    })
    browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {})
    page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US' })
    page.setDefaultTimeout(15_000)
    await page.context().route('https://platform.claude.com/**', route => route.fulfill({ contentType: 'text/html', body: 'Claude Console' }))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load', timeout: 45_000 })
    await page.locator('[data-verboo-onboarding]').waitFor({ state: 'hidden' })
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    await double?.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  it('keeps ChatGPT and Claude in separate rows of the Providers tab', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-verboo-providers'))
    await openProviders()
    expect(await page.locator('[data-verboo-provider]').evaluateAll(rows => rows.map(row => row.getAttribute('data-verboo-provider'))))
      .toEqual(['chatgpt', 'claude'])
    await claude().getByText('Disconnected', { exact: true }).waitFor()
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 })
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
        await page.screenshot({ path: join(ARTIFACTS, `providers-${theme}-${width}.png`), animations: 'disabled' })
      }
    }
    await page.setViewportSize({ width: 1280, height: 800 })
  })

  it('explains how to install the sign-in program, then connects once the reader approves', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-verboo-providers'))
    await claude().getByRole('button', { name: 'Connect' }).click()
    const dialog = page.getByRole('dialog', { name: 'Connect Claude' })
    await dialog.getByText('curl -fsSL https://platform.claude.com/install/ant.sh | sh', { exact: true }).waitFor()
    await page.screenshot({ path: join(ARTIFACTS, 'claude-install.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: 'Check again' }).click()
    await dialog.getByText(/was not found on this computer/).waitFor()
    await copyFile(fileURLToPath(new URL('./fixtures/claude-provider/ant.mjs', import.meta.url)), join(directory, 'ant'))
    await dialog.getByRole('button', { name: 'Check again' }).click()

    const signIn = dialog.getByRole('button', { name: 'Sign in with the browser' })
    await signIn.waitFor()
    await page.screenshot({ path: join(ARTIFACTS, 'claude-sign-in.png'), animations: 'disabled' })
    const abandoned = await approvalCallback(() => signIn.click())
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'hidden' })
    // Nothing is left waiting to store a sign-in the reader gave up.
    await vi.waitFor(() => expect(fetch(`${abandoned}?code=${TOKEN}`)).rejects.toThrow('fetch failed'), { timeout: 10_000 })
    await claude().getByRole('button', { name: 'Connect' }).click()
    await approve(() => signIn.click(), 'error=access_denied')
    await dialog.getByText(/The sign-in was not completed/).waitFor()
    await approve(() => signIn.click(), 'code=refused-by-the-double')
    await dialog.getByText(/Anthropic refused this sign-in/).waitFor()
    await page.screenshot({ path: join(ARTIFACTS, 'claude-refused.png'), animations: 'disabled' })
    await approve(() => signIn.click(), `code=${TOKEN}`)
    await dialog.waitFor({ state: 'hidden' })
    await claude().getByText('Connected', { exact: true }).waitFor()
    await page.screenshot({ path: join(ARTIFACTS, 'providers-connected.png'), animations: 'disabled' })
    expect(await page.content()).not.toContain(TOKEN)
  })

  it('answers with a tool call and a second turn, leaving the default model alone', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-verboo-providers'))
    await page.evaluate((folder) => {
      const host = globalThis as typeof globalThis & { __DSH_DIRECTORY_PICKER__?: { pick(): Promise<string | null> } }
      host.__DSH_DIRECTORY_PICKER__ = { pick: async () => folder }
    }, join(directory, 'project'))
    await page.getByRole('button', { name: 'Add project', exact: true }).click()
    const composer = page.locator('[data-composer-input]').first()
    await composer.waitFor()
    expect(await page.getByRole('button', { name: /^Select model/ }).textContent()).toContain('Fixture model')
    const models = await openModels()
    // The names come from the double: one model this build never heard of, and two generations of each line.
    expect(await models.getByRole('menuitemradio', { name: /^Claude/ }).allTextContents())
      .toEqual(['Claude Opus 9', 'Claude Haiku 5.5', 'Claude Opus 5.5'].map(name => expect.stringContaining(name) as string))
    await page.screenshot({ path: join(ARTIFACTS, 'claude-models.png'), animations: 'disabled' })
    await models.getByRole('menuitemradio', { name: 'Claude Opus 9', exact: true }).click()
    await page.keyboard.press('Escape')

    const answer = page.getByText('Claude answered through the double.', { exact: true })
    await writeComposerDraft(page, composer, 'Plan the check')
    await composer.press('Enter')
    await expect.poll(() => answer.count()).toBe(1)
    await writeComposerDraft(page, composer, 'And once more')
    await composer.press('Enter')
    await expect.poll(() => answer.count()).toBe(2)

    const turns = double.requests.filter(request => request.tools?.some(tool => tool.name === 'todo_write'))
    expect(turns.length).toBeGreaterThanOrEqual(3)
    for (const turn of turns) {
      expect(turn.model).toBe('claude-opus-9')
      expect(turn.thinking?.block_binding?.prefix_mismatch_behavior).toBe('drop_block')
    }
    // The tool result and the signed thinking that led to it return together.
    const blocks = turns.at(-1)!.messages.flatMap(message => typeof message.content === 'string' ? [] : message.content)
    expect(blocks).toContainEqual(expect.objectContaining({ type: 'tool_result', tool_use_id: 'toolu_e2e' }))
    expect(blocks).toContainEqual(expect.objectContaining({ type: 'thinking', signature: 'signed-by-the-double' }))
    await page.screenshot({ path: join(ARTIFACTS, 'claude-conversation.png'), animations: 'disabled' })
  })

  it('withdraws the models when the reader disconnects', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-verboo-providers'))
    await openProviders()
    await claude().getByRole('button', { name: 'Manage' }).click()
    const dialog = page.getByRole('dialog', { name: 'Claude', exact: true })
    await page.screenshot({ path: join(ARTIFACTS, 'claude-manage.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: 'Disconnect' }).click()
    await dialog.waitFor({ state: 'hidden' })
    await claude().getByText('Disconnected', { exact: true }).waitFor()
    const listed = scaffold.ctx.llm.listModels('anthropic')
    await expect(listed).resolves.toEqual([])
  })
})
