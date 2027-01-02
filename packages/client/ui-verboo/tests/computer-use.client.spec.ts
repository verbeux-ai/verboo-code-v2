import { expect, it, vi } from 'vitest'
import type { ComputerBarView, ComputerUseEvent, ComputerUseState, NativeComputerUse } from '@deepseek-ai/dsh-client-external-links/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { brief, ComputerUse, type ComputerConversation, type ComputerUseHost } from '../src/client/computer-use.ts'

const alpha = 'alpha' as SessionId
const beta = 'beta' as SessionId
const off: ComputerUseState = {
  supported: true, on: false, shortcut: 'ctrl+space', shortcuts: ['ctrl+space', 'alt+space'], stop: 'escape', shortcutTaken: false,
  captureAllowed: false, inputAllowed: false, balloons: true,
}
const idle: ComputerConversation = { running: false, waits: false, turn: 1, text: 'Before' }
const working: ComputerConversation = { running: true, waits: false, turn: 2, text: 'Opening Notes' }
const ended: ComputerConversation = { ...working, running: false }
const appearance = {
  language: 'en', dark: true,
  labels: { placeholder: 'Ask', send: 'Send', stop: 'Stop', hide: 'Close', hideKey: 'esc' },
}

function fixture() {
  const conversations = new Map<SessionId, ComputerConversation>([[alpha, idle], [beta, idle]])
  const looking: { at: SessionId | null } = { at: alpha }
  let tell: (event: ComputerUseEvent) => void = () => {}
  const unsubscribe = vi.fn()
  const views: ComputerBarView[] = []
  const bridge = {
    read: vi.fn<NativeComputerUse['read']>().mockResolvedValue(off),
    set: vi.fn<NativeComputerUse['set']>(on => Promise.resolve({ ...off, on })),
    setShortcut: vi.fn<NativeComputerUse['setShortcut']>(shortcut => Promise.resolve({ ...off, shortcut })),
    requestPermission: vi.fn<NativeComputerUse['requestPermission']>().mockResolvedValue(),
    finished: vi.fn<NativeComputerUse['finished']>().mockResolvedValue(),
    answered: vi.fn<NativeComputerUse['answered']>().mockResolvedValue(),
    say: vi.fn<NativeComputerUse['say']>().mockResolvedValue(),
    toggleBar: vi.fn<NativeComputerUse['toggleBar']>().mockResolvedValue(),
    present: vi.fn<NativeComputerUse['present']>((view) => { views.push(view); return Promise.resolve() }),
    subscribe: (listener: typeof tell) => { tell = listener; return unsubscribe },
  }
  const calls = {
    watch: vi.fn<ComputerUseHost['watch']>(),
    send: vi.fn<ComputerUseHost['send']>(id => Promise.resolve({ sent: id ?? beta })),
    stop: vi.fn<ComputerUseHost['stop']>().mockResolvedValue(),
  }
  const computer = new ComputerUse(bridge, {
    focused: () => looking.at, read: id => conversations.get(id), appearance: () => appearance, ...calls,
  })
  return { computer, bridge, calls, conversations, looking, views, unsubscribe, tell: (event: ComputerUseEvent) => { tell(event) } }
}
const settled = () => new Promise(resolve => setTimeout(resolve))

it('reads and changes the native switch, and is absent where the system has none', async () => {
  const { computer, bridge, tell, unsubscribe } = fixture()
  await settled()
  expect(computer.state.getSnapshot()).toEqual({ native: off, failed: false })
  computer.set(true)
  await settled()
  expect(computer.state.getSnapshot().native?.on).toBe(true)
  computer.setShortcut('alt+space')
  await settled()
  expect(computer.state.getSnapshot().native?.shortcut).toBe('alt+space')
  bridge.read.mockResolvedValue({ ...off, captureAllowed: true })
  computer.requestPermission('capture')
  await settled()
  expect(bridge.requestPermission).toHaveBeenCalledExactlyOnceWith('capture')
  expect(computer.state.getSnapshot().native?.captureAllowed).toBe(true)
  bridge.read.mockResolvedValue({ ...off, captureAllowed: true, inputAllowed: true })
  tell({ type: 'access' })
  await settled()
  expect(computer.state.getSnapshot().native?.inputAllowed).toBe(true)
  bridge.read.mockResolvedValue({ ...off, supported: false })
  computer.refresh()
  await settled()
  expect(computer.state.getSnapshot().native).toBeNull()
  computer.dispose()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('tells that the native side failed and keeps the last known state', async () => {
  const { computer, bridge } = fixture()
  await settled()
  bridge.set.mockRejectedValue(new Error('gone'))
  computer.set(true)
  await settled()
  expect(computer.state.getSnapshot()).toEqual({ native: off, failed: true })
  computer.refresh()
  await settled()
  expect(computer.state.getSnapshot().failed).toBe(false)
  bridge.toggleBar.mockRejectedValue(new Error('gone'))
  computer.toggleBar()
  await settled()
  expect(computer.state.getSnapshot().failed).toBe(true)
})

it('stays silent until the bar opens, then shows each change once', () => {
  const { computer, conversations, views, calls, tell } = fixture()
  computer.sync()
  expect(views).toEqual([])
  tell({ type: 'opened' })
  // An answer from before the bar was opened stays in the conversation.
  expect(views).toEqual([{ ...appearance, status: 'idle', text: '' }])
  expect(calls.watch).toHaveBeenLastCalledWith(alpha)
  computer.sync()
  expect(views).toHaveLength(1)
  conversations.set(alpha, { ...working, text: `${'word '.repeat(40)}.` })
  computer.sync()
  expect(views[1]).toEqual({ ...appearance, status: 'working', text: `${'word '.repeat(27).trim()}…` })
  tell({ type: 'opened' })
  expect(views).toHaveLength(3)
})

it('opens without any conversation and starts one with the first message', async () => {
  const { bridge, looking, calls, conversations, views, tell } = fixture()
  looking.at = null
  tell({ type: 'opened' })
  tell({ type: 'stop' })
  expect(calls.stop).not.toHaveBeenCalled()
  tell({ type: 'submit', text: 'Write a note' })
  conversations.set(beta, working)
  await settled()
  expect(calls.send).toHaveBeenCalledExactlyOnceWith(null, 'Write a note')
  // The first message starts the work, and the next one answers it.
  expect(bridge.answered).not.toHaveBeenCalled()
  tell({ type: 'submit', text: 'In blue' })
  await settled()
  expect(bridge.answered).toHaveBeenCalledOnce()
  expect(views.at(-1)).toEqual({ ...appearance, status: 'working', text: 'Opening Notes' })
})

it('keeps the conversation of the last message until the bar is opened again after it ended', async () => {
  const { computer, looking, conversations, calls, views, tell } = fixture()
  tell({ type: 'opened' })
  tell({ type: 'submit', text: 'Write a note' })
  await settled()
  looking.at = beta
  conversations.set(alpha, working)
  tell({ type: 'opened' })
  expect(calls.watch).toHaveBeenLastCalledWith(alpha)
  conversations.set(alpha, { ...ended, text: 'Done' })
  computer.sync()
  expect(views.at(-1)?.text).toBe('Done')
  tell({ type: 'opened' })
  expect(calls.watch).toHaveBeenLastCalledWith(beta)
  tell({ type: 'submit', text: 'Another' })
  await settled()
  conversations.delete(beta)
  looking.at = alpha
  computer.sync()
  expect(calls.watch).toHaveBeenLastCalledWith(alpha)
})

it('takes the answer before a message away at once, until the next turn answers', async () => {
  const { computer, conversations, calls, views, tell } = fixture()
  tell({ type: 'opened' })
  tell({ type: 'submit', text: 'Write a note' })
  await settled()
  conversations.set(alpha, { ...ended, text: 'In which color?' })
  computer.sync()
  expect(views.at(-1)?.text).toBe('In which color?')
  const shown = views.length
  let arrive: (outcome: { sent: SessionId }) => void = () => {}
  calls.send.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve }))
  tell({ type: 'submit', text: 'In blue' })
  expect(views.at(-1)?.text).toBe('')
  // The conversation runs before its new turn is recorded, and still ends in the old answer.
  conversations.set(alpha, { ...working, text: 'In which color?' })
  computer.sync()
  arrive({ sent: alpha })
  await settled()
  expect(views.slice(shown).map(view => view.text).join('')).toBe('')
  conversations.set(alpha, { ...working, turn: 3, text: 'Writing it in blue' })
  computer.sync()
  expect(views.at(-1)?.text).toBe('Writing it in blue')
})

it('returns a message that was not sent with the reason', async () => {
  const { calls, views, tell } = fixture()
  calls.send.mockResolvedValueOnce({ refused: 'Choose a plan' })
  tell({ type: 'opened' })
  tell({ type: 'submit', text: 'Write a note' })
  await settled()
  expect(views.at(-1)).toEqual({ ...appearance, status: 'idle', text: 'Choose a plan', unsent: 'Write a note' })
  tell({ type: 'opened' })
  expect(views.at(-1)).not.toHaveProperty('unsent')
})

it('follows the conversation that uses the computer and gives Esc back when its turn ends', () => {
  const { computer, bridge, conversations, calls, tell } = fixture()
  conversations.set(beta, working)
  tell({ type: 'active', sessionId: beta })
  tell({ type: 'stop' })
  expect(calls.stop).toHaveBeenCalledExactlyOnceWith(beta)
  expect(bridge.finished).not.toHaveBeenCalled()
  conversations.set(beta, idle)
  computer.sync()
  computer.sync()
  expect(bridge.finished).toHaveBeenCalledOnce()
  tell({ type: 'stop' })
  expect(calls.stop).toHaveBeenCalledOnce()
})

it('asks beside the pointer and keeps the bar empty while the computer is used', async () => {
  const { computer, bridge, conversations, views, tell } = fixture()
  await settled()
  tell({ type: 'opened' })
  tell({ type: 'submit', text: 'Write a note' })
  await settled()
  conversations.set(alpha, working)
  tell({ type: 'active', sessionId: alpha })
  expect(views.at(-1)).toMatchObject({ status: 'working', text: '' })
  tell({ type: 'asked', sessionId: alpha, text: 'Type your password' })
  expect(views.at(-1)).toMatchObject({ status: 'waiting', text: '' })
  conversations.set(alpha, { running: true, waits: true, text: 'Answer in the conversation' })
  computer.sync()
  expect(bridge.say).toHaveBeenLastCalledWith('Answer in the conversation', false)
  conversations.set(alpha, working)
  computer.sync()
  expect(bridge.say).toHaveBeenLastCalledWith('', false)
  conversations.set(alpha, { ...ended, text: 'The message is ready. **May I send it?**' })
  computer.sync()
  expect(bridge.say).toHaveBeenLastCalledWith('The message is ready. May I send it?', true)
  // The question comes before the end, which keeps the pointer that it appears beside.
  expect(bridge.say.mock.invocationCallOrder.at(-1)!).toBeLessThan(bridge.finished.mock.invocationCallOrder.at(-1)!)
  // The user answers it in the bar.
  expect(views.at(-1)).toMatchObject({ status: 'idle', text: 'The message is ready. May I send it?' })
  // A later turn without the computer answers in the bar again.
  conversations.set(alpha, { ...working, text: 'It is sunny' })
  computer.sync()
  expect(views.at(-1)?.text).toBe('It is sunny')
  expect(bridge.say).toHaveBeenCalledTimes(3)
})

it('ends without a balloon when nothing is asked, and answers a request of the bar there', async () => {
  const { computer, bridge, conversations, views, tell } = fixture()
  await settled()
  const finish = () => {
    conversations.set(alpha, working)
    tell({ type: 'active', sessionId: alpha })
    conversations.set(alpha, { ...ended, text: '**Done.** The note is saved.' })
    computer.sync()
    expect(bridge.say).toHaveBeenLastCalledWith('', true)
  }
  tell({ type: 'opened' })
  finish()
  expect(views.at(-1)).toMatchObject({ status: 'idle', text: '' })
  conversations.set(alpha, idle)
  tell({ type: 'submit', text: 'Write a note' })
  await settled()
  finish()
  expect(views.at(-1)).toMatchObject({ status: 'idle', text: 'Done. The note is saved.' })
})

it('removes the balloon when the user stopped the turn or its conversation is gone', async () => {
  const { computer, bridge, conversations, tell } = fixture()
  await settled()
  conversations.set(alpha, working)
  tell({ type: 'active', sessionId: alpha })
  tell({ type: 'stop' })
  conversations.set(alpha, { ...idle, text: 'I was about to' })
  computer.sync()
  expect(bridge.say).toHaveBeenLastCalledWith('', true)
  conversations.set(beta, working)
  tell({ type: 'active', sessionId: beta })
  conversations.delete(beta)
  computer.sync()
  expect(bridge.say).toHaveBeenLastCalledWith('', true)
})

it('says everything in the bar where the system has no balloons', async () => {
  const { computer, bridge, conversations, views, tell } = fixture()
  bridge.read.mockResolvedValue({ ...off, balloons: false })
  computer.refresh()
  await settled()
  conversations.set(alpha, working)
  tell({ type: 'asked', sessionId: alpha, text: 'Type your password' })
  tell({ type: 'opened' })
  expect(views.at(-1)).toMatchObject({ status: 'waiting', text: 'Type your password' })
  conversations.set(alpha, { running: true, waits: true, text: 'Answer in the conversation' })
  computer.sync()
  expect(views.at(-1)).toMatchObject({ status: 'waiting', text: 'Answer in the conversation' })
  conversations.set(alpha, idle)
  computer.sync()
  expect(bridge.finished).toHaveBeenCalledOnce()
  expect(bridge.say).not.toHaveBeenCalled()
})

it.each([
  ['Done.', 'Done.'],
  ['## Result\n\n- **Saved** `note_one.txt` in [Notes](https://example.com)\n- _Closed_ it', 'Result Saved note_one.txt in Notes Closed it'],
  ['```sh\nls\n```\nListed.', 'Listed.'],
  [`The note is saved. ${'It has many lines and '.repeat(10)}ends.`, 'The note is saved.'],
  [`${'I wrote the message. '.repeat(12)}May I send it?`, 'May I send it?'],
  [`${'x'.repeat(200)}?`, `${'x'.repeat(139)}…`],
  ['\u{1f600}'.repeat(141), `${'\u{1f600}'.repeat(69)}…`],
])('shortens %j', (markdown, text) => {
  expect(brief(markdown)).toBe(text)
})
