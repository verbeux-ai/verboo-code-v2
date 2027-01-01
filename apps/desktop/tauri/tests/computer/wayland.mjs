/**
 * Uses the desktop application on a Wayland desktop. The script that starts
 * this file acts as the user and as the applications on the screen.
 */
import { execFileSync, spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answered, events, expect, log, look, native, play, proof, ready, request, until, wait } from './host.mjs'

const user = (...actions) => execFileSync('python3', [process.env.VERBOO_TEST_USER, ...actions], { stdio: 'inherit' })

/** Evaluate an expression about `image`, a picture of the screen. */
function picture(name, expression) {
  user(`picture=${join(proof, `${name}.png`)}`)
  return look(`${name}.png`, expression)
}

/** Whether the magenta page of the application is on the screen. */
const visible = name => picture(name, 'sum(n for n, color in image.getcolors(1 << 24) if color == (255, 0, 255))') > 10_000

async function scenario() {
  await ready()
  const event = type => until(() => events.find(item => item.type === type), `event ${type}`)
  log('the panel tells that the desktop is shared')
  const first = await native('computer_use_snapshot')
  expect(first.supported && !first.on && first.stop === 'desktop' && !first.captureAllowed && !first.balloons, `unexpected state ${JSON.stringify(first)}`)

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
  expect(height === 44, `the bar is ${height} pixels high`)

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

  log('the bar asks for a step of the user, and the agent notices that it is done')
  const say = 'Escreva seu nome na nota'
  const earlier = answered()
  const asked = request({ type: 'wait', epoch, window: screen, say }, 60)
  expect((await event('asked')).text === say, 'the page does not know the question')
  const labels = { placeholder: 'Mensagem', send: 'Enviar', stop: 'Parar', hide: 'Fechar', hideKey: 'esc' }
  await native('computer_bar_present', { view: { language: 'pt', dark: true, labels, status: 'waiting', text: say } })
  await wait(5000)
  expect(!visible('asking'), 'the main window covers the applications while the user works')
  expect(answered() === earlier, 'the wait ended before the user did anything')
  user('click=640,300', 'key=0x41', 'key=0x6e', 'key=0x61')
  const done = await asked
  expect(done.ended === 'changed' && done.image, `unexpected end ${JSON.stringify({ ...done, image: undefined })}`)
  writeFileSync(join(proof, 'done.jpg'), Buffer.from(done.image.data, 'base64'))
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

play(scenario, () => { user(`picture=${join(proof, 'failure.png')}`) })
