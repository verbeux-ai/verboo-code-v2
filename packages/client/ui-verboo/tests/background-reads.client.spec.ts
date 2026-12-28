/** Reads that nobody waits for leave connections free. */
import { expect, it } from 'vitest'
import { BackgroundReads } from '../src/client/background-reads.ts'

function reader(limit: number) {
  const reads = new BackgroundReads(limit)
  const running = new Map<string, PromiseWithResolvers<string>>()
  return {
    running: () => [...running.keys()],
    start: (name: string, signal?: AbortSignal) => reads.run(() => {
      const read = Promise.withResolvers<string>()
      running.set(name, read)
      return read.promise.finally(() => { running.delete(name) })
    }, signal),
    end: async (name: string, failure?: Error) => {
      const read = running.get(name) as PromiseWithResolvers<string>
      if (failure === undefined) read.resolve(name)
      else read.reject(failure)
      await new Promise((resolve) => { setTimeout(resolve) })
    },
    settle: () => new Promise((resolve) => { setTimeout(resolve) }),
  }
}

it('runs a few reads together, in the order they were asked for, whatever became of the others', async () => {
  const { start, end, settle, running } = reader(2)
  const [first, second, third, fourth] = [start('first'), start('second'), start('third'), start('fourth')]
  await settle()
  expect(running()).toEqual(['first', 'second'])
  const refused = expect(second).rejects.toThrow('offline')
  await end('second', new Error('offline'))
  await refused
  expect(running()).toEqual(['first', 'third'])
  await end('first')
  await end('third')
  await end('fourth')
  await expect(Promise.all([first, third, fourth])).resolves.toEqual(['first', 'third', 'fourth'])
})

it('settles a read that was given up without its turn, and does not start another one for it', async () => {
  const { start, end, settle, running } = reader(1)
  const control = new AbortController()
  void start('first')
  const given = start('given up', control.signal)
  void start('last')
  await settle()
  expect(running()).toEqual(['first'])
  control.abort()
  await settle()
  expect(running()).toEqual(['first', 'given up'])
  await end('given up')
  await expect(given).resolves.toBe('given up')
  expect(running()).toEqual(['first'])
  void start('aborted before', control.signal)
  await settle()
  expect(running()).toEqual(['first', 'aborted before'])
  await end('aborted before')
  await end('first')
  expect(running()).toEqual(['last'])
})
