import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  hasAuthenticodeSignature,
  isWindowsPe,
  listUnsignedRuntimeBinaries,
  readCertificateTable,
  signWindowsRuntime,
} from '../windows-runtime-signing.mjs'

/**
 * Build a minimal PE image with the requested optional-header magic and
 * certificate table, so the scanner can be exercised without Windows.
 * @param options - PE32 or PE32+ layout and whether a certificate table is present.
 * @returns The image bytes.
 */
function peImage({ plus = true, signed = false } = {}) {
  const magic = plus ? 0x20b : 0x10b
  const directories = plus ? 112 : 96
  const peOffset = 0x80
  const header = Buffer.alloc(24 + directories + 16 * 8)
  header.write('PE\0\0', 0, 'latin1')
  header.writeUInt16LE(0x8664, 4)
  header.writeUInt16LE(magic, 24)
  const entry = 24 + directories + 4 * 8
  header.writeUInt32LE(signed ? 0x400 : 0, entry)
  header.writeUInt32LE(signed ? 0x100 : 0, entry + 4)
  const dos = Buffer.alloc(peOffset)
  dos.write('MZ', 0, 'latin1')
  dos.writeUInt32LE(peOffset, 0x3c)
  return Buffer.concat([dos, header, Buffer.alloc(0x200)])
}

test('reads the certificate table of PE32 and PE32+ images', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-pe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const plus = join(root, 'plus.node')
  const plain = join(root, 'plain.dll')
  const signed = join(root, 'signed.exe')
  await writeFile(plus, peImage({ plus: true }))
  await writeFile(plain, peImage({ plus: false }))
  await writeFile(signed, peImage({ plus: true, signed: true }))
  assert.deepEqual(readCertificateTable(plus), { offset: 0, size: 0 })
  assert.deepEqual(readCertificateTable(plain), { offset: 0, size: 0 })
  assert.deepEqual(readCertificateTable(signed), { offset: 0x400, size: 0x100 })
  assert.equal(isWindowsPe(plus), true)
  assert.equal(hasAuthenticodeSignature(plus), false)
  assert.equal(hasAuthenticodeSignature(signed), true)
})

test('ignores files that are not Windows PE images', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-pe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const macho = join(root, 'pty.node')
  const elf = join(root, 'koffi.node')
  const text = join(root, 'notes.dll')
  await writeFile(macho, Buffer.from('cffaedfe00000000', 'hex'))
  await writeFile(elf, Buffer.from('7f454c4602010100', 'hex'))
  await writeFile(text, 'not a binary')
  assert.equal(isWindowsPe(macho), false)
  assert.equal(isWindowsPe(elf), false)
  assert.equal(isWindowsPe(text), false)
  assert.deepEqual(listUnsignedRuntimeBinaries(root), [])
})

test('lists only unsigned Windows PE images under the runtime', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-pe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const nested = join(root, 'application/node_modules/@napi-rs/keyring-win32-x64-msvc')
  await mkdir(nested, { recursive: true })
  await writeFile(join(nested, 'keyring.win32-x64-msvc.node'), peImage())
  await writeFile(join(nested, 'vcruntime140.dll'), peImage({ signed: true }))
  await writeFile(join(nested, 'pty.node'), Buffer.from('cffaedfe00000000', 'hex'))
  await writeFile(join(root, 'node.exe'), peImage({ signed: true }))
  assert.deepEqual(listUnsignedRuntimeBinaries(root), [join(nested, 'keyring.win32-x64-msvc.node')])
})

test('signs every unsigned runtime binary with the configured command', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-pe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const nested = join(root, 'application/node_modules/@koromix/koffi-win32-x64/win32_x64')
  await mkdir(nested, { recursive: true })
  const unsigned = join(nested, 'koffi.node')
  await writeFile(unsigned, peImage())
  await writeFile(join(root, 'node.exe'), peImage({ signed: true }))
  const config = join(root, 'tauri.json')
  await writeFile(config, JSON.stringify({
    bundle: { windows: { signCommand: { cmd: 'signer', args: ['--file', '%1'] } } },
  }))
  const calls = []
  const signed = await signWindowsRuntime(root, {
    platform: 'win32',
    configPath: config,
    run: async (command, file) => { calls.push({ command, file }) },
  })
  assert.deepEqual(signed, [unsigned])
  assert.deepEqual(calls, [{ command: { cmd: 'signer', args: ['--file', '%1'] }, file: unsigned }])
})

test('does nothing outside Windows and refuses a required signing run without configuration', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-pe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'keyring.node'), peImage())
  assert.deepEqual(await signWindowsRuntime(root, { platform: 'darwin', configPath: '/missing.json' }), [])
  assert.deepEqual(await signWindowsRuntime(root, { platform: 'linux', configPath: '/missing.json' }), [])
  assert.deepEqual(await signWindowsRuntime(root, { platform: 'win32', configPath: undefined }), [])
  await assert.rejects(
    signWindowsRuntime(root, { platform: 'win32', configPath: undefined, required: true }),
    /signing is required/,
  )
})

test('rejects a signing configuration without a file placeholder', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-pe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'keyring.node'), peImage())
  const config = join(root, 'tauri.json')
  await writeFile(config, JSON.stringify({ bundle: { windows: { signCommand: { cmd: 'signer', args: ['--file'] } } } }))
  await assert.rejects(
    signWindowsRuntime(root, { platform: 'win32', configPath: config, run: async () => {} }),
    /file placeholder/,
  )
})

test('fails the build when the signing command exits nonzero', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-pe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'keyring.node'), peImage())
  const config = join(root, 'tauri.json')
  await writeFile(config, JSON.stringify({ bundle: { windows: { signCommand: { cmd: 'signer', args: ['%1'] } } } }))
  await assert.rejects(
    signWindowsRuntime(root, {
      platform: 'win32',
      configPath: config,
      run: async () => { throw new Error('Authenticode signing failed for keyring.node') },
    }),
    /Authenticode signing failed/,
  )
})
