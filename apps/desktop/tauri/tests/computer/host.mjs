/**
 * Plays the Host and the interface of the desktop application.
 *
 * The page calls the native commands that the computer button calls. The
 * requests are those of the computer tool.
 */
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export const proof = process.env.VERBOO_PROOF
const send = event => process.stdout.write(`VERBOO_HOST_V1\t${JSON.stringify(event)}\n`)
export const log = text => { console.error(`--- ${text}`) }
export const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
export const expect = (holds, what) => { if (!holds) throw new Error(what) }

/** Resolve when `read` returns something, and fail with `what` after a while. */
export async function until(read, what, seconds = 15) {
  for (let left = seconds * 10; left > 0; left--) {
    const value = await read()
    if (value) return value
    await wait(100)
  }
  throw new Error(`${what} did not happen`)
}

/** Events that the application sent to the page. */
export const events = []
const answers = new Map()
const calls = []
let pageAsks
const page = `<!doctype html><title>Verboo test</title><style>html{background:#ff00ff}</style><script>
const post = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body) })
addEventListener('verboo-computer-use', event => post('/event', event.detail))
const work = async () => {
  for (;;) {
    const call = await (await fetch('/call')).json()
    const answer = await window.__TAURI_INTERNALS__.invoke(call.command, call.args).then(value => ({ value }), error => ({ error: String(error) }))
    await post('/answer', { id: call.id, answer })
  }
}
work()
</script>`

const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname
  if (path === '/call') {
    const give = () => { response.end(JSON.stringify(calls.shift())) }
    if (calls.length > 0) give()
    else {
      pageAsks = give
      // The application replaces its first document, whose question ends with it.
      response.once('close', () => { if (pageAsks === give) pageAsks = undefined })
    }
    return
  }
  if (request.method === 'POST') {
    let body = ''
    request.on('data', part => { body += part })
    request.on('end', () => {
      const value = JSON.parse(body)
      if (path === '/event') events.push(value)
      else answers.set(value.id, value.answer)
      response.end()
    })
    return
  }
  response.setHeader('content-type', 'text/html')
  response.end(page)
})

let ids = 0
/** Call a native command as the interface does. */
export async function native(command, args = {}) {
  const id = `page-${++ids}`
  calls.push({ id, command, args })
  const give = pageAsks
  pageAsks = undefined
  give?.()
  const answer = await until(() => answers.get(id), command)
  if (answer.error !== undefined) throw new Error(`${command}: ${answer.error}`)
  return answer.value
}

const replies = new Map()
/** How many requests of the tool have an answer. */
export const answered = () => replies.size
/** Send a request of the computer tool. */
export async function request(command, seconds = 30) {
  const id = `tool-${++ids}`
  send({ type: 'computer-request', id, sessionId: 'session', command })
  return await until(() => replies.get(id), command.type, seconds)
}

/** Evaluate a Python expression about `image`, a picture in the directory of the test. */
export function look(name, expression) {
  const program = `import sys; from PIL import Image; image = Image.open(sys.argv[1]).convert("RGB"); print(int(${expression}))`
  return Number(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', program, join(proof, name)]))
}

/** Wait until the page can call native commands. */
export async function ready() {
  await until(() => pageAsks, 'the page')
  await wait(2000)
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.type === 'computer-reply') replies.set(message.id, message.result)
  else if (message.type === 'shutdown') { send({ type: 'stopped' }); process.exit(0) }
  else if (message.requestId !== undefined) send({ type: 'quit-response', requestId: message.requestId, kind: 'unknown' })
})

/**
 * Serve the page, run the steps, and write their result for the script.
 * @param steps - the test, which throws when something is wrong.
 * @param failed - keeps what helps to understand a failure.
 */
export function play(steps, failed) {
  server.listen(0, '127.0.0.1', () => {
    send({ type: 'ready', url: `http://127.0.0.1:${server.address().port}/?token=${'x'.repeat(32)}` })
    steps().then(() => 'passed', (error) => {
      console.error(error)
      failed()
      return 'failed'
    }).then((result) => { writeFileSync(join(proof, 'result'), result) })
  })
}
