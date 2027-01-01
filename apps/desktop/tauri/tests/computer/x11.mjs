/** Uses the desktop application on an X11 desktop. */
import { execFileSync, spawn } from 'node:child_process'
import { join } from 'node:path'
import { scenario } from './desktop.mjs'
import { look, play, proof } from './host.mjs'

const run = (...action) => execFileSync('xdotool', action, { encoding: 'utf8' }).trim()
const grab = name => execFileSync('python3', ['-c', 'import sys; from PIL import ImageGrab; ImageGrab.grab(xdisplay="").save(sys.argv[1])', join(proof, `${name}.png`)])

/** Pixels in the purple of the balloon, which nothing else on this desktop has. */
const purple = 'sum(n for n, (r, g, b) in image.getcolors(1 << 24) if abs(r - 173) < 30 and abs(g - 52) < 30 and abs(b - 254) < 30)'
const pointer = () => run('getmouselocation', '--shell').match(/\d+/gu).slice(0, 2).map(Number)

play(() => scenario({
  app: /mousepad/iu,
  purple,
  open: note => spawn('mousepad', [note], { stdio: 'ignore' }),
  user: {
    pointer,
    front: () => run('getactivewindow', 'getwindowname'),
    key: keys => run('key', keys),
    move: (x, y) => run('mousemove', String(x), String(y)),
    type: text => run('type', '--delay', '60', text),
  },
  sizes: () => run('search', '--onlyvisible', '--name', '^Verboo Code$').split('\n')
    .map(id => run('getwindowgeometry', id).match(/\d+x\d+/u)[0]),
  balloon(name) {
    const [x, y] = pointer()
    grab(name)
    return look(`${name}.png`, purple.replace('image', `image.crop((${x - 310}, ${y - 150}, ${x + 310}, ${y + 150}))`)) > 20
  },
}), () => { grab('failure') })
