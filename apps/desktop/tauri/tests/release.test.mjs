import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const configuration = JSON.parse(await readFile(join(desktop, 'src-tauri/tauri.conf.json'), 'utf8'))
const source = 'a'.repeat(40)
const run = promisify(execFile)
const platforms = {
  'macOS-Apple-Silicon': {
    target: 'aarch64-apple-darwin', extensions: ['dmg'],
    updaters: [{ target: 'darwin-aarch64-app', suffix: '-macOS-Apple-Silicon.app.tar.gz' }],
  },
  'macOS-Intel': {
    target: 'x86_64-apple-darwin', extensions: ['dmg'],
    updaters: [{ target: 'darwin-x86_64-app', suffix: '-macOS-Intel.app.tar.gz' }],
  },
  'Windows-x64': {
    target: 'x86_64-pc-windows-msvc', extensions: ['exe'],
    updaters: [{ target: 'windows-x86_64-nsis', suffix: '-Windows-x64-Setup.exe' }],
  },
  'Linux-x64': {
    target: 'x86_64-unknown-linux-gnu', extensions: ['AppImage', 'deb', 'rpm'],
    updaters: [
      { target: 'linux-x86_64-appimage', suffix: '-Linux-x64.AppImage' },
      { target: 'linux-x86_64-deb', suffix: '-Linux-x64.deb' },
      { target: 'linux-x86_64-rpm', suffix: '-Linux-x64.rpm' },
    ],
  },
}

async function fixture(t, { includeAppleSilicon = true, includeIntel = true, omitIntel = false, appleSiliconOnly = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'verboo-release-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const [label, platform] of Object.entries(platforms)) {
    if (appleSiliconOnly && label !== 'macOS-Apple-Silicon') continue
    if (!includeAppleSilicon && label === 'macOS-Apple-Silicon') continue
    if (!includeIntel && label === 'macOS-Intel') continue
    const { target, extensions, updaters: updaterSpecs } = platform
    const installers = []
    for (const extension of extensions) {
      const name = `Verboo-Code-v2-${configuration.version}-${label}${extension === 'exe' ? '-Setup' : ''}.${extension}`
      const bytes = Buffer.from(`installer:${label}:${extension}`)
      await writeFile(join(directory, name), bytes)
      installers.push({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
    }
    const updaters = []
    for (const spec of updaterSpecs) {
      const name = `Verboo-Code-v2-${configuration.version}${spec.suffix}`
      const reused = installers.find(installer => installer.name === name)
      const installerExtension = name.endsWith('.AppImage') ? 'AppImage' : name.split('.').at(-1)
      const updaterBytes = reused ? Buffer.from(`installer:${label}:${installerExtension}`) : Buffer.from(`updater:${label}:${spec.target}`)
      if (!reused) await writeFile(join(directory, name), updaterBytes)
      updaters.push({
        target: spec.target,
        name,
        bytes: updaterBytes.length,
        sha256: createHash('sha256').update(updaterBytes).digest('hex'),
        signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=',
      })
    }
    await writeFile(join(directory, `manifest-${label}.json`), JSON.stringify({ version: 1, source, productVersion: configuration.version, label, target, installers, updaters }))
  }
  const feed = join(directory, '..', `feed-${randomUUID()}.json`)
  const args = [join(desktop, 'tauri/verify-release.mjs'), directory]
  if (appleSiliconOnly) args.push('--apple-silicon-only')
  return { directory, feed, verify: (env = {}) => run(process.execPath, args, { env: { ...process.env, GITHUB_SHA: source, VERBOO_UPDATE_FEED_PATH: feed, VERBOO_RELEASE_OMIT_MACOS_INTEL: omitIntel ? 'true' : 'false', ...env } }) }
}

test('requires Authenticode evidence for production publishing', async t => {
  const f = await fixture(t)
  const env = { VERBOO_REQUIRE_WINDOWS_AUTHENTICODE: 'true' }
  await assert.rejects(f.verify(env), /Windows Authenticode verification is required/)
  const path = join(f.directory, 'manifest-Windows-x64.json')
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({ ...manifest, authenticodeVerified: true }))
  await f.verify(env)
  assert.match(await readFile(join(f.directory, 'RELEASE.md'), 'utf8'), /assinatura Authenticode verificada/)
})

test('publishes checksums only for the complete exact-source installer set', async t => {
  const f = await fixture(t)
  const result = await f.verify()
  assert.equal(JSON.parse(result.stdout).installers, 6)
  const checksums = (await readFile(join(f.directory, 'SHA256SUMS'), 'utf8')).trim().split('\n')
  assert.equal(checksums.length, 19)
  const notes = await readFile(join(f.directory, 'RELEASE.md'), 'utf8')
  assert.match(notes, new RegExp(source))
  assert.match(notes, /O Desktop respeita os limites de imagem informados por cada modelo do trial/)
  assert.match(notes, /O app respeita o intervalo de retentativa informado pelo servidor/)
  assert.match(notes, /Respostas em andamento podem continuar quando o token de acesso expira/)
  const feed = JSON.parse(await readFile(f.feed, 'utf8'))
  assert.deepEqual(Object.keys(feed.platforms).sort(), [
    'darwin-aarch64', 'darwin-aarch64-app', 'darwin-x86_64', 'darwin-x86_64-app',
    'linux-x86_64', 'linux-x86_64-appimage', 'linux-x86_64-deb', 'linux-x86_64-rpm',
    'windows-x86_64', 'windows-x86_64-nsis',
  ])
  assert.match(feed.platforms['linux-x86_64-deb'].url, /Linux-x64\.deb$/)
  assert.match(feed.platforms['linux-x86_64-rpm'].url, /Linux-x64\.rpm$/)
  assert.match(feed.platforms['linux-x86_64'].url, /Linux-x64\.AppImage$/)
  const installer = `Verboo-Code-v2-${configuration.version}-Windows-x64-Setup`
  const canonical = await readFile(join(f.directory, `${installer}.exe`))
  for (const surface of ['site', 'dashboard']) {
    assert.deepEqual(await readFile(join(f.directory, `${installer}-${surface}.exe`)), canonical)
  }
  const publicInstaller = join(f.directory, 'VerbooCodeSetup.exe')
  assert.deepEqual(await readFile(publicInstaller), canonical)
  assert(checksums.includes(`${createHash('sha256').update(canonical).digest('hex')}  VerbooCodeSetup.exe`))
  assert.match(feed.platforms['windows-x86_64'].url, /\/VerbooCodeSetup\.exe$/)
  assert.deepEqual(feed.platforms['windows-x86_64-nsis'], feed.platforms['windows-x86_64'])
  assert.match(await readFile(join(f.directory, 'RELEASE.md'), 'utf8'), /VerbooCodeSetup\.exe/)
  await f.verify()
  await writeFile(publicInstaller, 'altered public installer')
  await assert.rejects(f.verify(), /invalid installer file|installer digest mismatch/)
  await writeFile(publicInstaller, canonical)
  await writeFile(join(f.directory, `${installer}-dashboard.exe`), 'altered alias')
  await assert.rejects(f.verify(), /invalid installer file|installer digest mismatch/)
})

test('requires Apple Silicon for a new release even with the old omission flag', async t => {
  const f = await fixture(t, { includeAppleSilicon: false })
  await assert.rejects(f.verify())
  await assert.rejects(f.verify({ VERBOO_RELEASE_OMIT_MACOS_ARM64: 'true' }), /Apple Silicon is required/)
})

test('verifies the standalone Apple Silicon installer without generating replacement metadata', async t => {
  const f = await fixture(t, { appleSiliconOnly: true })
  await f.verify()
  const name = `Verboo-Code-v2-${configuration.version}-macOS-Apple-Silicon`
  const canonical = await readFile(join(f.directory, name + '.dmg'))
  for (const suffix of ['-site', '-dashboard']) {
    assert.deepEqual(await readFile(join(f.directory, name + suffix + '.dmg')), canonical)
  }
  for (const path of [f.feed, join(f.directory, 'RELEASE.md'), join(f.directory, 'SHA256SUMS')]) {
    await assert.rejects(readFile(path), { code: 'ENOENT' })
  }
  await writeFile(join(f.directory, name + '.dmg'), 'corrupted')
  await assert.rejects(f.verify(), /invalid installer file|installer digest mismatch/)
})

for (const failure of ['missing platform', 'tampered installer', 'wrong source', 'unexpected artifact', 'missing updater', 'unsigned updater', 'tampered updater']) {
  test(`rejects ${failure} before publishing checksums`, async t => {
    const f = await fixture(t)
    const manifest = join(f.directory, 'manifest-macOS-Intel.json')
    const data = JSON.parse(await readFile(manifest, 'utf8'))
    if (failure === 'missing platform') await rm(manifest)
    if (failure === 'tampered installer') await writeFile(join(f.directory, data.installers[0].name), 'corrupted')
    if (failure === 'wrong source') { data.source = 'b'.repeat(40); await writeFile(manifest, JSON.stringify(data)) }
    if (failure === 'unexpected artifact') await writeFile(join(f.directory, 'unrelated.tgz'), 'unrelated')
    if (failure === 'missing updater') { data.updaters = []; await writeFile(manifest, JSON.stringify(data)) }
    if (failure === 'unsigned updater') { data.updaters[0].signature = ''; await writeFile(manifest, JSON.stringify(data)) }
    if (failure === 'tampered updater') await writeFile(join(f.directory, data.updaters[0].name), 'corrupted')
    await assert.rejects(f.verify())
    await assert.rejects(readFile(join(f.directory, 'SHA256SUMS')), { code: 'ENOENT' })
  })
}


test('retains Apple Silicon when Intel is explicitly omitted', async t => {
  const f = await fixture(t, { includeIntel: false, omitIntel: true })
  assert.equal(JSON.parse((await f.verify()).stdout).installers, 5)
  const feed = JSON.parse(await readFile(f.feed, 'utf8'))
  assert.deepEqual(Object.keys(feed.platforms).sort(), [
    'darwin-aarch64', 'darwin-aarch64-app',
    'linux-x86_64', 'linux-x86_64-appimage', 'linux-x86_64-deb', 'linux-x86_64-rpm',
    'windows-x86_64', 'windows-x86_64-nsis',
  ])
  const notes = await readFile(join(f.directory, 'RELEASE.md'), 'utf8')
  assert.match(notes, /não inclui macOS Intel/)
  assert.match(notes, /notarizados pela Apple/)
})

test('still requires Intel unless its omission is explicit', async t => {
  const f = await fixture(t, { includeIntel: false })
  await assert.rejects(f.verify())
})

test('rejects corrupted Linux bytes even when Intel is omitted', async t => {
  const f = await fixture(t, { includeIntel: false, omitIntel: true })
  await writeFile(join(f.directory, `Verboo-Code-v2-${configuration.version}-Linux-x64.AppImage`), 'corrupted')
  await assert.rejects(f.verify())
})

test('keeps release build dependencies unstripped for macOS proc-macro loading', async () => {
  const manifest = await readFile(join(desktop, 'src-tauri/Cargo.toml'), 'utf8')
  assert.match(manifest, /\[profile\.release\.build-override\]\s+strip = false/)
})
