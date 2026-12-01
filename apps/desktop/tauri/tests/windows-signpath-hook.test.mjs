import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../windows-signpath-hook.mjs', import.meta.url))

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'verboo-signpath-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const path of ['nsis-temp', 'unsigned-payload', 'signed-payload', 'embedded']) mkdirSync(join(root, path))
  const app = join(root, 'verboo-code-desktop.exe')
  const temp = join(root, 'nsis-temp', 'nst7C4.tmp')
  writeFileSync(app, 'unsigned app')
  writeFileSync(temp, 'unsigned uninstall')
  return {
    root, app, temp,
    run(phase, target) {
      return spawnSync(process.execPath, [script, target], {
        encoding: 'utf8',
        env: { ...process.env, SIGNPATH_QA_ROOT: root, SIGNPATH_QA_APP: app, SIGNPATH_QA_PHASE: phase },
      })
    },
  }
}

test('exports and embeds the app and uninstaller while preserving third-party bytes', t => {
  const { root, app, temp, run } = fixture(t)
  const dependency = join(root, 'nst7C4.tmp')
  writeFileSync(dependency, 'upstream binary')
  const exportDependency = run('export', dependency)
  assert.equal(exportDependency.status, 0, exportDependency.stderr)
  assert.equal(existsSync(join(root, 'unsigned-payload', 'uninstall.exe')), false)

  for (const [target, name] of [[app, 'verboo-code-desktop.exe'], [temp, 'uninstall.exe']]) {
    const capture = run('export', target)
    assert.equal(capture.status, 0, capture.stderr)
    assert.deepEqual(readFileSync(join(root, 'unsigned-payload', name)), readFileSync(target))
    const signed = Buffer.from(`Authenticode signed ${name}`)
    writeFileSync(join(root, 'signed-payload', name), signed)
    const embed = run('embed', target)
    assert.equal(embed.status, 0, embed.stderr)
    assert.deepEqual(readFileSync(target), signed)
    assert.equal(existsSync(join(root, 'embedded', name)), true)
  }
  const embedDependency = run('embed', dependency)
  assert.equal(embedDependency.status, 0, embedDependency.stderr)
  assert.equal(readFileSync(dependency, 'utf8'), 'upstream binary')
})

test('refuses to embed a signature over different or missing unsigned inputs', t => {
  const { root, app, temp, run } = fixture(t)
  const first = run('export', app)
  assert.equal(first.status, 0, first.stderr)
  writeFileSync(app, 'different app')
  writeFileSync(join(root, 'signed-payload', 'verboo-code-desktop.exe'), 'signed original app')

  const changed = run('embed', app)
  assert.notEqual(changed.status, 0)
  assert.match(changed.stderr, /differs from the file submitted to SignPath/)
  assert.equal(readFileSync(app, 'utf8'), 'different app')
  assert.equal(existsSync(join(root, 'embedded', 'verboo-code-desktop.exe')), false)

  const missing = run('embed', temp)
  assert.notEqual(missing.status, 0)
  assert.equal(readFileSync(temp, 'utf8'), 'unsigned uninstall')
  assert.equal(existsSync(join(root, 'embedded', 'uninstall.exe')), false)
})
