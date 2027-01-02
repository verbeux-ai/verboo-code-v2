/**
 * Uses the desktop application on a desktop that tells about windows: the bar,
 * the pointer of the agent beside the one of the user, the balloon, and the wait
 * for a step of the user.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answered, events, expect, log, look, native, proof, ready, request, until, wait } from './host.mjs'

/**
 * @param desktop - the editor and the person at the computer on one system.
 */
export async function scenario({ app, open, user, sizes, balloon, purple }) {
  await ready()
  const note = join(proof, 'note.txt')
  writeFileSync(note, '')
  const editor = open(note)
  await wait(4000)
  const first = await native('computer_use_set', { on: true })
  expect(first.on && first.balloons && first.stop === 'escape', `unexpected state ${JSON.stringify(first)}`)

  log('words of the conversation appear without taking the keyboard')
  const front = await user.front()
  await native('computer_use_say', { text: 'Posso começar?', ended: false })
  await until(() => balloon('question'), 'the balloon of the conversation')
  expect(await user.front() === front, `the balloon brought ${await user.front()} to the front instead of ${front}`)
  await native('computer_use_say', { text: '', ended: true })
  await until(async () => !await balloon('answered'), 'the end of the question')

  log('the button and the shortcut open a small bar that takes what the user types')
  await native('computer_bar_toggle')
  await until(() => events.filter(item => item.type === 'opened').length > 1, 'the page of the bar')
  await wait(1000)
  expect((await sizes()).includes('380x44'), `no bar in ${(await sizes()).join()}`)
  for (const text of ['escreva uma nota', 'com meu nome']) {
    await user.type(text)
    await user.key('Return')
    await until(() => events.find(item => item.type === 'submit' && item.text === text), `the message "${text}"`, 5)
    await user.key('Escape')
    await wait(500)
    await user.key('ctrl+space')
    await wait(500)
  }
  // The shortcut closes the bar once it has the keyboard, which a slow computer gives it later.
  await until(async () => {
    await user.key('ctrl+space')
    await wait(700)
    return !(await sizes()).includes('380x44')
  }, 'the end of the bar', 1)

  log('a balloon stays out of the pictures')
  const { epoch } = await request({ type: 'state' })
  const { windows } = await request({ type: 'windows', epoch })
  const window = windows.find(item => app.test(item.app))
  expect(window, `no editor in ${JSON.stringify(windows)}`)
  expect(windows.every(item => item.blocked || !item.app.toLowerCase().includes('verboo')), `the agent can use the windows of the application: ${JSON.stringify(windows)}`)
  const ask = text => native('computer_use_say', { text, ended: false })
  await ask('Posso continuar?')
  await until(() => balloon('balloon'), 'the balloon')
  const seen = (name, view) => {
    expect(view.image, `${name}: ${JSON.stringify(view)}`)
    writeFileSync(join(proof, `${name}.jpg`), Buffer.from(view.image.data, 'base64'))
    expect(look(`${name}.jpg`, purple) === 0, `the balloon or the pointer is in the picture ${name}`)
    return { width: view.image.width, height: view.image.height }
  }
  const rest = [window.x + window.width - 40, window.y + window.height - 40]
  await user.move(...rest)
  const size = seen('before', await request({ type: 'capture', epoch, window }))
  await ask('')
  await until(async () => !await balloon('silent'), 'the end of the balloon after the picture')

  log('the agent has its own pointer without words, and the one of the user stays where it is')
  const arrow = async () => (await sizes()).includes('32x32')
  const places = new Set()
  let moving = true
  const following = (async () => { while (moving) { places.add((await user.pointer()).join()); await wait(5) } })()
  const act = async action => seen(action.kind, await request({ type: 'act', epoch, window, action }))
  await act({ kind: 'click', at: { size, x: size.width / 2, y: size.height / 2 }, button: 'left', count: 1 })
  moving = false
  await following
  // The system may lend the pointer of the user for the moment of the click.
  expect(places.size <= 2, `the pointer of the user was seen at ${[...places].join(' and ')}`)
  const left = async name => expect((await user.pointer()).join() === rest.join(), `${name} left the pointer of the user at ${(await user.pointer()).join()} instead of ${rest.join()}`)
  await left('the click')
  await until(arrow, 'the pointer of the agent')
  expect(!await balloon('working'), 'a click shows a balloon')
  // The balloon lies over the target of the next click and has to let it through.
  const scale = size.width / window.width
  await ask('Posso continuar?')
  await until(() => balloon('over-target'), 'the balloon over the target')
  await act({ kind: 'click', at: { size, x: size.width / 2 + 50 * scale, y: size.height / 2 + 35 * scale }, button: 'left', count: 1 })
  await act({ kind: 'move', at: { size, x: size.width / 2, y: size.height / 2 } })
  await act({ kind: 'scroll', at: { size, x: size.width / 2, y: size.height / 2 }, dx: 0, dy: 120 })
  await act({ kind: 'drag', from: { size, x: size.width / 2, y: size.height / 2 }, to: { size, x: size.width / 3, y: size.height / 2 } })
  await left('a movement, a scroll or a drag')

  log('typing keeps the keyboard of the application')
  await ask('Posso escrever a nota para você, com um texto que ocupa mais de uma linha?')
  await act({ kind: 'text', text: 'Olá, Verboo 123' })
  await until(() => balloon('typing'), 'the balloon while typing')
  await act({ kind: 'keys', keys: ['ctrl', 's'] })
  await ask('')
  await until(() => readFileSync(note, 'utf8').trim() === 'Olá, Verboo 123', 'the note')

  log('the agent notices that the user did the step')
  const before = answered()
  const asked = request({ type: 'wait', epoch, window, at: { size, x: size.width / 2, y: 60 * scale }, say: 'Escreva seu nome e aperte Enter' }, 40)
  await wait(500)
  await until(() => balloon('asking'), 'the balloon that asks')
  await until(() => events.find(item => item.type === 'asked'), 'the question in the page')
  await wait(3000)
  expect(answered() === before, 'the wait ended before the user did anything')
  await user.type(' Ana')
  await user.key('Return')
  const done = await asked
  expect(done.ended === 'changed', `unexpected end ${JSON.stringify({ ...done, image: undefined })}`)
  seen('done', done)
  await left('the wait')

  log('a message of the user ends the wait, also one from just before it')
  await native('computer_use_answered')
  expect((await request({ type: 'wait', epoch, say: 'Digite o código' })).ended === 'message', 'the earlier message was lost')
  const interrupted = request({ type: 'wait', epoch, say: 'Digite o código' })
  await wait(1500)
  await native('computer_use_answered')
  expect((await interrupted).ended === 'message', 'the message did not end the wait')

  log('Esc stops a wait and removes the balloon and the pointer')
  const stopped = request({ type: 'wait', epoch, say: 'Digite o código' })
  await wait(1500)
  await user.key('Escape')
  expect((await stopped).error === 'cancelled', `not stopped: ${JSON.stringify(await stopped)}`)
  await until(async () => !await balloon('stopped'), 'the end of the balloon')
  await until(async () => !await arrow(), 'the end of the pointer')

  log('the last words leave by themselves')
  await native('computer_use_say', { text: 'Pronto, salvei a nota.', ended: true })
  await until(() => balloon('last'), 'the last words')
  await until(async () => !await balloon('left'), 'the end of the last words', 10)
  await until(async () => !await arrow(), 'the end of the pointer after the last words')
  editor.kill()
  log('the application passed')
}
