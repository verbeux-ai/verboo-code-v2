/**
 * Uses the desktop application on an X11 desktop: the pointer that moves, the
 * balloon beside it, and the wait for a step of the user.
 */
import { execFileSync, spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { events, expect, log, look, native, play, proof, ready, request, until, wait } from './host.mjs'

/** The person at the computer. */
const user = (...action) => execFileSync('xdotool', action, { encoding: 'utf8' }).trim()
const grab = file => execFileSync('python3', ['-c', 'import sys; from PIL import ImageGrab; ImageGrab.grab(xdisplay="").save(sys.argv[1])', file])

/** Pixels in the purple of the balloon, which nothing else on this desktop has. */
const purple = 'sum(n for n, (r, g, b) in image.getcolors(1 << 24) if abs(r - 173) < 30 and abs(g - 52) < 30 and abs(b - 254) < 30)'

/** How much of a balloon is near the pointer. */
function balloon(name) {
  const [x, y] = user('getmouselocation', '--shell').match(/\d+/gu).map(Number)
  grab(join(proof, `${name}.png`))
  return look(`${name}.png`, purple.replace('image', `image.crop((${x - 310}, ${y - 150}, ${x + 310}, ${y + 150}))`))
}

async function scenario() {
  await ready()
  const note = join(proof, 'note.txt')
  writeFileSync(note, '')
  const editor = spawn('mousepad', [note], { stdio: 'ignore' })
  await wait(4000)
  const first = await native('computer_use_set', { on: true })
  expect(first.on && first.balloons && first.stop === 'escape', `unexpected state ${JSON.stringify(first)}`)

  log('the shortcut opens a small bar that takes what the user types')
  user('key', 'ctrl+space')
  await until(() => events.filter(item => item.type === 'opened').length > 1, 'the page of the bar')
  await wait(1000)
  const sizes = user('search', '--onlyvisible', '--name', '^Verboo Code$').split('\n').map(id => user('getwindowgeometry', id))
  expect(sizes.some(size => size.includes('380x44')), `no bar in ${sizes.join()}`)
  grab(join(proof, 'bar.png'))
  for (const text of ['escreva uma nota', 'com meu nome']) {
    user('type', text)
    user('key', 'Return')
    await until(() => events.find(item => item.type === 'submit' && item.text === text), `the message "${text}"`, 5)
    user('key', 'Escape')
    await wait(500)
    user('key', 'ctrl+space')
    await wait(500)
  }
  user('key', 'ctrl+space')
  await wait(500)
  expect(!user('search', '--name', '^Verboo Code$').split('\n').some(id => user('getwindowgeometry', id).includes('380x44')
    && execFileSync('xwininfo', ['-id', id], { encoding: 'utf8' }).includes('IsViewable')), 'the shortcut did not close the bar')

  log('a balloon tells what the agent does and stays out of its pictures')
  const { epoch } = await request({ type: 'state' })
  const { windows } = await request({ type: 'windows', epoch, say: 'Procurando a nota' })
  const window = windows.find(item => item.app.toLowerCase().includes('mousepad'))
  expect(window, `no editor in ${JSON.stringify(windows)}`)
  expect(windows.every(item => item.blocked || !item.app.toLowerCase().includes('verboo')), `the agent can use the windows of the application: ${JSON.stringify(windows)}`)
  await until(() => balloon('balloon') > 20, 'the balloon')
  const seen = (name, view) => {
    expect(view.image, `${name}: ${JSON.stringify(view)}`)
    writeFileSync(join(proof, `${name}.jpg`), Buffer.from(view.image.data, 'base64'))
    expect(look(`${name}.jpg`, purple) === 0, `the balloon is in the picture ${name}`)
    return { width: view.image.width, height: view.image.height }
  }
  user('mousemove', '1200', '700')
  const size = seen('before', await request({ type: 'capture', epoch, window, say: 'Olhando a nota' }))

  log('the pointer moves to the place, and typing keeps the keyboard of the application')
  const places = new Set()
  let moving = true
  const following = (async () => { while (moving) { places.add(user('getmouselocation', '--shell').split('WINDOW')[0]); await wait(5) } })()
  const act = async (action, say) => seen(action.kind, await request({ type: 'act', epoch, window, action, say }))
  await act({ kind: 'click', at: { size, x: size.width / 2, y: size.height / 2 }, button: 'left', count: 1 }, 'Clicando no texto')
  moving = false
  await following
  expect(places.size > 6, `the pointer was seen at ${places.size} places`)
  await act({ kind: 'text', text: 'Olá, Verboo 123' }, 'Escrevendo a nota para você, com um texto que ocupa mais de uma linha')
  await until(() => balloon('typing') > 20, 'the balloon while typing')
  await act({ kind: 'keys', keys: ['ctrl', 's'] }, 'Salvando')
  await until(() => readFileSync(note, 'utf8').trim() === 'Olá, Verboo 123', 'the note')

  log('the agent notices that the user did the step')
  const asked = request({ type: 'wait', epoch, window, at: { size, x: size.width / 2, y: 20 }, say: 'Escreva seu nome e aperte Enter' }, 40)
  await wait(500)
  await until(() => balloon('asking') > 100, 'the balloon that asks')
  await until(() => events.find(item => item.type === 'asked'), 'the question in the page')
  await wait(3000)
  user('type', '--delay', '60', ' Ana')
  user('key', 'Return')
  const done = await asked
  expect(done.ended === 'changed', `unexpected end ${JSON.stringify({ ...done, image: undefined })}`)
  seen('done', done)

  log('a message of the user ends the wait')
  const interrupted = request({ type: 'wait', epoch, say: 'Digite o código' })
  await wait(1500)
  await native('computer_use_answered')
  expect((await interrupted).ended === 'message', 'the message did not end the wait')

  log('Esc stops a wait and removes the balloon')
  const stopped = request({ type: 'wait', epoch, say: 'Digite o código' })
  await wait(1500)
  user('key', 'Escape')
  expect((await stopped).error === 'cancelled', `not stopped: ${JSON.stringify(await stopped)}`)
  await until(() => balloon('stopped') === 0, 'the end of the balloon')

  log('the last words leave by themselves')
  await native('computer_use_say', { text: 'Pronto, salvei a nota.', ended: true })
  await until(() => balloon('last') > 20, 'the last words')
  await until(() => balloon('left') === 0, 'the end of the last words', 10)
  editor.kill()
  log('the application passed')
}

play(scenario, () => { grab(join(proof, 'failure.png')) })
