/** Uses the desktop application on Windows. */
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { scenario } from './desktop.mjs'
import { play } from './host.mjs'

const person = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'windows-user.ps1')], { stdio: ['pipe', 'pipe', 'inherit'] })
const answers = createInterface({ input: person.stdout })[Symbol.asyncIterator]()
let last = Promise.resolve()
/** One action of the person at the computer after another. */
function ask(...action) {
  last = last.then(async () => {
    person.stdin.write(`${action.join('\t')}\n`)
    return (await answers.next()).value
  })
  return last
}
const sizes = async () => (await ask('sizes')).split(' ')

play(() => scenario({
  app: /notepad/iu,
  // A screenshot of Windows leaves the balloon and the pointer of the agent out, so their windows are the evidence.
  purple: 'sum(n for n, (r, g, b) in image.getcolors(1 << 24) if abs(r - 173) < 30 and abs(g - 52) < 30 and abs(b - 254) < 30)',
  open: note => spawn('notepad.exe', [note], { stdio: 'ignore' }),
  user: {
    pointer: async () => (await ask('pointer')).split(' ').map(Number),
    front: () => ask('front'),
    key: keys => ask('key', keys),
    move: (x, y) => ask('move', x, y),
    type: text => ask('type', text),
  },
  sizes,
  balloon: async () => (await sizes()).some((size) => {
    const [width, height] = size.split('x').map(Number)
    return width <= 300 && height > 32 && height <= 120
  }),
}), () => {})
