import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { signWindowsArtifact } from '../windows-sign-artifact.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'verboo-windows-artifact-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'Verboo Code_setup.exe')
  const metadata = join(root, 'profile.json')
  await writeFile(file, 'original')
  await writeFile(metadata, '{}')
  return { root, file, metadata, signTool: 'fixture-signtool', library: 'fixture-signing-client.dll' }
}

test('signs once and commits a verified timestamp after a transient failure', async t => {
  const input = await fixture(t)
  const commands = []
  const pauses = []
  const existing = await open(input.file)
  t.after(() => existing.close())
  let timestampAttempts = 0
  await signWindowsArtifact(input, (executable, args) => {
    const [mode] = args
    const path = args.at(-1)
    commands.push(mode)
    assert.equal(executable, input.signTool)
    assert.equal(readFileSync(input.file, 'utf8'), path === input.file ? 'signed and timestamped' : 'original')
    if (mode === 'sign') {
      assert.deepEqual(args.slice(1, -1), ['/fd', 'SHA256', '/dlib', input.library, '/dmdf', input.metadata])
      assert.equal(readFileSync(path, 'utf8'), 'original')
      writeFileSync(path, 'signed')
    } else if (mode === 'timestamp') {
      assert.deepEqual(args.slice(1, -1), ['/tr', 'http://timestamp.acs.microsoft.com/', '/td', 'SHA256'])
      assert.equal(readFileSync(path, 'utf8'), 'signed')
      if (++timestampAttempts === 1) {
        writeFileSync(path, 'partial attempt')
        return { ok: false, retryable: true }
      }
      writeFileSync(path, 'signed and timestamped')
    } else {
      assert.deepEqual(args.slice(1, -1), ['/pa', '/all', '/tw'])
      assert.equal(readFileSync(path, 'utf8'), 'signed and timestamped')
    }
    return { ok: true }
  }, async milliseconds => { pauses.push(milliseconds) })
  assert.deepEqual(commands, ['sign', 'timestamp', 'timestamp', 'verify', 'verify'])
  assert.deepEqual(pauses, [1000])
  assert.equal(readFileSync(input.file, 'utf8'), 'signed and timestamped')
  assert.equal(await existing.readFile('utf8'), 'signed and timestamped')
  assert.deepEqual((await readdir(input.root)).sort(), ['Verboo Code_setup.exe', 'profile.json'])
})

for (const [phase, retryable, expected, commands] of [
  ['sign', false, /Azure Artifact Signing failed/, ['sign']],
  ['timestamp', false, /RFC 3161 timestamp failed.*attempt 1/, ['sign', 'timestamp']],
  ['timestamp', true, /RFC 3161 timestamp failed.*attempt 3/, ['sign', 'timestamp', 'timestamp', 'timestamp']],
  ['verify', false, /Authenticode signature or timestamp verification failed/, ['sign', 'timestamp', 'verify']],
]) {
  test(`preserves the input after failure in ${phase} (retryable=${retryable})`, async t => {
    const input = await fixture(t)
    const completed = []
    await assert.rejects(signWindowsArtifact(input, (_executable, args) => {
      completed.push(args[0])
      writeFileSync(args.at(-1), 'unverified')
      return { ok: args[0] !== phase, retryable }
    }, async () => {}), expected)
    assert.deepEqual(completed, commands)
    assert.equal(readFileSync(input.file, 'utf8'), 'original')
    assert.deepEqual((await readdir(input.root)).sort(), ['Verboo Code_setup.exe', 'profile.json'])
  })
}

test('rejects the bundle if verification of the actual output fails', async t => {
  const input = await fixture(t)
  await assert.rejects(signWindowsArtifact(input, (_executable, args) => {
    const file = args.at(-1)
    if (args[0] === 'timestamp') writeFileSync(file, 'signed and timestamped')
    return { ok: file !== input.file }
  }), /Bundled Authenticode signature or timestamp verification failed/)
})

test('signs a runtime addon with the local certificate and timestamp service', async t => {
  const { root, signTool } = await fixture(t)
  const file = join(root, 'keyring.node')
  await writeFile(file, 'original')
  const thumbprint = 'a'.repeat(40)
  const calls = []
  await signWindowsArtifact({ file, signTool, thumbprint }, (executable, args) => {
    assert.equal(executable, signTool)
    calls.push(args.slice(0, -1))
    if (args[0] === 'timestamp') writeFileSync(args.at(-1), 'signed and timestamped')
    return { ok: true }
  })
  assert.deepEqual(calls, [
    ['sign', '/fd', 'SHA256', '/sha1', thumbprint],
    ['timestamp', '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256'],
    ['verify', '/pa', '/all', '/tw'],
    ['verify', '/pa', '/all', '/tw'],
  ])
  assert.equal(readFileSync(file, 'utf8'), 'signed and timestamped')
})
