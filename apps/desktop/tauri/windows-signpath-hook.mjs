/** Exports the post-patch Tauri app and the NSIS uninstaller for external signing, then embeds the returned files. */
import { constants, copyFileSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const { SIGNPATH_QA_ROOT: root, SIGNPATH_QA_APP: app, SIGNPATH_QA_PHASE: phase } = process.env
if (!root || !app || !['export', 'embed'].includes(phase) || process.argv.length !== 3) {
  throw new Error('The SignPath QA hook requires a staging directory, app path, phase and one target')
}

const target = realpathSync(process.argv[2])
const samePath = (left, right) => process.platform === 'win32'
  ? left.toLowerCase() === right.toLowerCase()
  : left === right

// MakeNSIS 3.13 passes nst*.tmp in its process temp directory to !uninstfinalize.
// Tauri also invokes this hook for the installer and third-party files.
const isUninstaller = /^nst[0-9a-f]+\.tmp$/i.test(basename(target)) &&
  samePath(dirname(target), realpathSync(join(root, 'nsis-temp')))
const name = isUninstaller ? 'uninstall.exe' : samePath(target, realpathSync(app)) ? basename(app) : undefined
if (name) {
  const unsigned = join(root, 'unsigned-payload', name)
  if (phase === 'export') {
    copyFileSync(target, unsigned, constants.COPYFILE_EXCL)
  } else {
    if (!readFileSync(target).equals(readFileSync(unsigned))) {
      throw new Error(`The rebuilt ${name} differs from the file submitted to SignPath`)
    }
    copyFileSync(join(root, 'signed-payload', name), target)
    writeFileSync(join(root, 'embedded', name), '', { flag: 'wx' })
  }
}
