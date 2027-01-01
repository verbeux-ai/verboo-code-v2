/**
 * Plays the Host and the interface of the desktop application on a Wayland desktop.
 *
 * The page calls the native commands that the computer button calls. The
 * requests are those of the computer tool. The script that starts this file
 * acts as the user and as the applications on the screen.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const proof = process.env.VERBOO_PROOF
const user = (...actions) => execFileSync('python3', [process.env.VERBOO_TEST_USER, ...actions], { stdio: 'inherit' })
const send = event => process.stdout.write(`VERBOO_HOST_V1\t${JSON.stringify(event)}\n`)
const log = text => { console.error(`--- ${text}`) }
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const expect = (holds, what) => { if (!holds) throw new Error(what) }

/** Resolve when `read` returns something, and fail with `what` after a while. */
async function until(read, what, seconds = 15) {
  for (let left = seconds * 10; left > 0; left--) {
    const value = read()
    if (value) return value
    await wait(100)
  }
  throw new Error(`${what} did not happen`)
}

const events = []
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
async function native(command, args = {}) {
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
/** Send a request of the computer tool. */
async function request(command) {
  const id = `tool-${++ids}`
  send({ type: 'computer-request', id, sessionId: 'session', command })
  return await until(() => replies.get(id), command.type, 30)
}

/** Evaluate an expression about `image`, a picture of the screen. */
function picture(name, expression) {
  const file = join(proof, `${name}.png`)
  user(`picture=${file}`)
  const program = `import sys; from PIL import Image; image = Image.open(sys.argv[1]).convert("RGB"); print(int(${expression}))`
  return Number(execFileSync('python3', ['-c', program, file]))
}

/** Whether the magenta page of the application is on the screen. */
const visible = name => picture(name, 'sum(n for n, color in image.getcolors(1 << 24) if color == (255, 0, 255))') > 10_000

async function scenario() {
  await until(() => pageAsks, 'the page')
  await wait(2000)
  const event = type => until(() => events.find(item => item.type === type), `event ${type}`)
  log('the panel tells that the desktop is shared')
  const first = await native('computer_use_snapshot')
  expect(first.supported && !first.on && first.stop === 'desktop' && !first.captureAllowed, `unexpected state ${JSON.stringify(first)}`)

  log('turning control on asks for the screen')
  await native('computer_use_set', { on: true })
  await wait(3000)
  user(`picture=${join(proof, 'question.png')}`, 'click=897,323', 'click=922,189')
  await event('access')
  expect((await native('computer_use_snapshot')).captureAllowed, 'the answer of the user is missing')

  log('the bar opens')
  await native('computer_bar_toggle')
  // The page of the bar asks for its state as soon as it runs.
  await until(() => events.filter(item => item.type === 'opened').length > 1, 'the page of the bar')
  await wait(1000)
  expect(visible('with-windows'), 'the main window is not on the screen')
  // The bar is what the page below the title bar does not show.
  const height = picture('bar', 'max(sum(image.getpixel((x, y)) != (255, 0, 255) for y in range(75, image.height)) for x in range(0, image.width, 20))')
  expect(height === 56, `the bar is ${height} pixels high`)

  log('the agent works without the windows of the application')
  const note = join(proof, 'note.txt')
  writeFileSync(note, '')
  const editor = spawn('gnome-text-editor', ['-s', note], { stdio: 'ignore' })
  await wait(4000)
  const { epoch } = await request({ type: 'state' })
  const { windows } = await request({ type: 'windows', epoch })
  const [screen] = windows
  expect(windows.length === 1 && screen.screen, `unexpected windows ${JSON.stringify(windows)}`)
  const before = await request({ type: 'capture', epoch, window: screen })
  expect(before.image, `no picture: ${JSON.stringify(before)}`)
  writeFileSync(join(proof, 'seen.jpg'), Buffer.from(before.image.data, 'base64'))
  expect(!visible('without-windows'), 'the main window covers the applications')
  const size = { width: before.image.width, height: before.image.height }
  const act = async action => {
    const view = await request({ type: 'act', epoch, window: screen, action })
    expect(view.image, `${action.kind}: ${JSON.stringify(view)}`)
  }
  await act({ kind: 'click', at: { size, x: size.width / 2, y: size.height / 2 }, button: 'left', count: 1 })
  await act({ kind: 'text', text: 'Olá, Verboo 123' })
  await act({ kind: 'keys', keys: ['ctrl', 's'] })
  await until(() => readFileSync(note, 'utf8').trim() === 'Olá, Verboo 123', 'the note')
  editor.kill()

  log('the windows return at the end of the turn')
  await native('computer_use_finished')
  await wait(1000)
  expect(visible('returned'), 'the main window did not return')

  log('ending the sharing stops the agent')
  await request({ type: 'capture', epoch, window: screen })
  expect(!visible('sharing'), 'the main window covers the applications again')
  user(`end-sharing=${join(proof, 'sign.png')}`)
  await event('stop')
  await wait(1000)
  expect(visible('stopped'), 'the main window did not return after the stop')

  log('turning control off refuses the tool')
  await native('computer_use_set', { on: false })
  const refused = await request({ type: 'capture', epoch, window: screen })
  expect(refused.error === 'turned_off', `not refused: ${JSON.stringify(refused)}`)
  log('the application passed')
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.type === 'computer-reply') replies.set(message.id, message.result)
  else if (message.type === 'shutdown') { send({ type: 'stopped' }); process.exit(0) }
  else if (message.requestId !== undefined) send({ type: 'quit-response', requestId: message.requestId, kind: 'unknown' })
})

server.listen(0, '127.0.0.1', () => {
  send({ type: 'ready', url: `http://127.0.0.1:${server.address().port}/?token=${'x'.repeat(32)}` })
  scenario().then(() => 'passed', (error) => {
    console.error(error)
    user(`picture=${join(proof, 'failure.png')}`)
    return 'failed'
  }).then((result) => { writeFileSync(join(proof, 'result'), result) })
})
