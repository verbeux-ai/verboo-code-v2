import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { selectChromeProfile } from '../src/chrome-profile-selection.ts'

const config = vi.hoisted(() => ({ path: '' }))
vi.mock('../src/native-bridge.ts', () => ({ bootstrapFilePath: () => config.path }))

vi.mock(import('node:fs/promises'), async (original) => {
  const actual = await original()
  return { ...actual, readFile: vi.fn(actual.readFile) as typeof actual.readFile }
})

const personal = { instanceId: 'personal-profile-instance', name: 'Personal' }
const work = { instanceId: 'work-profile-instance', name: 'Work' }
const agent = { id: 'chrome-chooser-agent' } as Agent
const signal = new AbortController().signal
let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'verboo-profile-choice-'))
  config.path = join(directory, 'bridge.json')
})
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

function fixture(initialProfile = 'project-1' as WorkspaceId | undefined) {
  let workspaceId = initialProfile
  const ask = vi.fn<Context['userQuestions']['ask']>()
  const profiles = vi.fn().mockResolvedValue([personal, work])
  const get = vi.fn((key: string) => {
    if (key === 'workspaceRegistry') return { ownerOf: () => workspaceId }
    if (key === 'userQuestions') return { ask }
  })
  const context = { get } as unknown as Context
  return {
    ask, profiles, get,
    moveTo(id: string) { workspaceId = id as WorkspaceId },
    choose: (caller: Agent | null = agent) => selectChromeProfile(context, { profiles }, caller ?? undefined, signal),
  }
}

const selected = (option: string, remember = false) => ({
  answers: [
    { id: 'chrome-profile', selected: [option] },
    ...(remember ? [{ id: 'remember-chrome-profile', selected: ['remember-chrome-profile'] }] : []),
  ],
})

it('starts directly when only one Chrome profile is available and reports a disconnected browser', async () => {
  const f = fixture()
  f.profiles.mockResolvedValueOnce([work]).mockResolvedValueOnce([])
  await expect(f.choose()).resolves.toBe(work.instanceId)
  await expect(f.choose()).rejects.toThrow('No Chrome profile is connected')
  expect(f.ask).not.toHaveBeenCalled()
})

it('asks with distinctive labels and only remembers the choice for the project that opted in', async () => {
  const f = fixture()
  f.ask.mockResolvedValueOnce(selected('2')).mockResolvedValueOnce(selected('2', true)).mockResolvedValueOnce(selected('1'))
  await expect(f.choose()).resolves.toBe(work.instanceId)
  expect(f.ask.mock.calls[0]?.[0].questions[0]).toMatchObject({
    choiceOnly: true,
    checkbox: { label: { pt: 'Lembrar escolha para esse projeto' } },
    options: [{ label: '1', display: { label: { en: expect.stringContaining('Personal') } } },
      { label: '2', display: { label: { en: expect.stringContaining('Work') } } }],
  })
  await expect(f.choose()).resolves.toBe(work.instanceId)
  const anotherConversation = { id: 'another-conversation' } as Agent
  await expect(f.choose(anotherConversation)).resolves.toBe(work.instanceId)
  expect(f.ask).toHaveBeenCalledTimes(2)
  f.moveTo('project-2')
  await expect(f.choose()).resolves.toBe(personal.instanceId)
  expect(f.ask).toHaveBeenCalledTimes(3)
})

it('asks again when the remembered profile is unavailable', async () => {
  const f = fixture()
  f.ask.mockResolvedValueOnce(selected('2', true)).mockResolvedValueOnce(selected('1'))
  await expect(f.choose()).resolves.toBe(work.instanceId)
  f.profiles.mockResolvedValue([personal, { instanceId: 'another-connected-profile' }])
  await expect(f.choose()).resolves.toBe(personal.instanceId)
  expect(f.ask).toHaveBeenCalledTimes(2)
})

it('keeps the checkbox out of conversations without a project and rejects an arbitrary choice', async () => {
  const f = fixture()
  f.get.mockImplementation(key => key === 'userQuestions' ? { ask: f.ask } : { ownerOf: () => undefined })
  f.ask.mockResolvedValueOnce(selected('invalid'))
  await expect(f.choose()).rejects.toThrow('Select one connected Chrome profile')
  expect(f.ask.mock.calls[0]?.[0].questions[0]?.checkbox).toBeUndefined()
})

it('stops a multi-profile task when nobody can answer the choice', async () => {
  const f = fixture()
  f.get.mockReturnValue(undefined)
  await expect(f.choose()).rejects.toThrow('Several Chrome profiles')
  expect(f.ask).not.toHaveBeenCalled()
})

it('asks again when the saved preference does not contain a valid Chrome profile ID', async () => {
  const f = fixture()
  const preferences = join(directory, 'project-profiles')
  await mkdir(preferences)
  await writeFile(join(preferences, createHash('sha256').update('project-1').digest('hex')), 'invalid')
  f.ask.mockResolvedValueOnce(selected('1'))
  await expect(f.choose()).resolves.toBe(personal.instanceId)
  expect(f.ask).toHaveBeenCalledOnce()
})

it('reports a preference storage error before using any Chrome profile', async () => {
  const f = fixture()
  const denied = Object.assign(new Error('Unable to read the saved Chrome profile'), { code: 'EACCES' })
  vi.mocked(readFile).mockRejectedValueOnce(denied)
  await expect(f.choose()).rejects.toBe(denied)
  expect(f.ask).not.toHaveBeenCalled()
})

it('requires an owning conversation for the multi-profile choice', async () => {
  const f = fixture()
  await expect(f.choose(null)).rejects.toThrow('Several Chrome profiles')
  expect(f.ask).not.toHaveBeenCalled()
})
