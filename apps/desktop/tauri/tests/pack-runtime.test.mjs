import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { access, mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { packRuntime } from '../pack-runtime.mjs'
import { discardRuntimeBuildInputs, selectRuntimeTarget, stageWindowsCrt } from '../prepare-runtime.mjs'

const run = promisify(execFile)
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const manager = join(repositoryRoot, 'node_modules/pnpm/bin/pnpm.cjs')

test('Linux desktop keeps glibc and the sandbox launcher while excluding the incompatible musl addon', async t => {
  const application = await mkdtemp(join(tmpdir(), 'verboo-runtime-target-'))
  t.after(() => rm(application, { recursive: true, force: true }))
  const bin = join(application, 'node_modules/@deepseek-ai/node-addon-system-linux-x64/bin')
  for (const libc of ['glibc', 'musl']) {
    await mkdir(join(bin, libc), { recursive: true })
    await writeFile(join(bin, libc, 'system.node'), `${libc}-fixture`)
  }
  await writeFile(join(bin, 'landlock-run'), 'static-sandbox-fixture', { mode: 0o755 })
  for (const prefix of ['node_modules', 'node_modules/fixture/node_modules']) {
    const ffi = join(application, prefix, '@koromix/koffi-linux-x64')
    for (const variant of ['linux_x64', 'musl_x64']) {
      await mkdir(join(ffi, variant), { recursive: true })
      await writeFile(join(ffi, variant, 'koffi.node'), variant)
    }
  }
  const pty = join(application, 'node_modules/node-pty/prebuilds')
  for (const target of ['linux-x64', 'linux-arm64', 'darwin-x64', 'win32-x64']) {
    await mkdir(join(pty, target), { recursive: true })
    await writeFile(join(pty, target, 'pty.node'), target)
  }
  const launcherMode = (await stat(join(bin, 'landlock-run'))).mode
  await selectRuntimeTarget(application, { platform: 'darwin', arch: 'arm64' })
  await access(join(bin, 'musl/system.node'))
  await selectRuntimeTarget(application, { platform: 'linux', arch: 'x64' })
  assert.equal(await readFile(join(bin, 'glibc/system.node'), 'utf8'), 'glibc-fixture')
  assert.equal(await readFile(join(bin, 'landlock-run'), 'utf8'), 'static-sandbox-fixture')
  assert.equal((await stat(join(bin, 'landlock-run'))).mode, launcherMode)
  await assert.rejects(access(join(bin, 'musl')), { code: 'ENOENT' })
  for (const prefix of ['node_modules', 'node_modules/fixture/node_modules']) {
    const ffi = join(application, prefix, '@koromix/koffi-linux-x64')
    assert.equal(await readFile(join(ffi, 'linux_x64/koffi.node'), 'utf8'), 'linux_x64')
    await assert.rejects(access(join(ffi, 'musl_x64')), { code: 'ENOENT' })
  }
  assert.deepEqual(await readdir(pty), ['linux-x64'])
  assert.equal(await readFile(join(pty, 'linux-x64/pty.node'), 'utf8'), 'linux-x64')
  await selectRuntimeTarget(application, { platform: 'linux', arch: 'x64' })
  await rm(join(pty, 'linux-x64/pty.node'))
  await assert.rejects(selectRuntimeTarget(application, { platform: 'linux', arch: 'x64' }), { code: 'ENOENT' })
  await writeFile(join(pty, 'linux-x64/pty.node'), 'linux-x64')
  await rm(join(bin, 'glibc/system.node'))
  await assert.rejects(selectRuntimeTarget(application, { platform: 'linux', arch: 'x64' }), { code: 'ENOENT' })
  await assert.rejects(selectRuntimeTarget(application, { platform: 'linux', arch: 'unknown' }), /unsupported/)
})

test('Windows desktop stages only the target Visual C++ redistributable DLLs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-windows-crt-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const redist = join(root, 'redist')
  const crt = join(redist, process.arch, 'Microsoft.VC143.CRT')
  const staging = join(root, 'runtime')
  await mkdir(crt, { recursive: true })
  await mkdir(staging)
  await writeFile(join(crt, 'msvcp140.dll'), 'standard library')
  await writeFile(join(crt, 'notes.txt'), 'not a runtime DLL')
  await assert.rejects(stageWindowsCrt(staging, redist), /vcruntime140.dll is missing/)
  await writeFile(join(crt, 'vcruntime140.dll'), 'CRT')
  await stageWindowsCrt(staging, redist)
  assert.deepEqual((await readdir(staging)).sort(), ['msvcp140.dll', 'vcruntime140.dll'])
  assert.equal(await readFile(join(staging, 'vcruntime140.dll'), 'utf8'), 'CRT')
})

test('builds from an empty registry cache and freezes the resulting runtime', { timeout: 120000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'verboo-runtime-cache-'))
  const packages = new Map()
  const archives = new Map()
  const requests = []
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname.slice(1)
    requests.push(path)
    if (archives.has(path)) { response.end(archives.get(path)); return }
    const releases = packages.get(path)
    if (!releases) { response.writeHead(404); response.end(); return }
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ name: path, 'dist-tags': { latest: releases.at(-1).version },
      time: Object.fromEntries(releases.map(item => [item.version, '2020-01-01T00:00:00.000Z'])),
      versions: Object.fromEntries(releases.map(item => [item.version, item])) }))
  })
  t.after(async () => {
    server.closeAllConnections()
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await rm(root, { recursive: true, force: true })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const registry = `http://127.0.0.1:${server.address().port}`
  for (const [name, version, dependencies] of [
    ['pnpm', '11.28.5'], ['fixture-runtime-dependency', '1.0.0', { zod: '^4.4.3' }],
    ['fixture-legacy-dependency', '1.0.0', { zod: '^3.0.0' }],
    ['zod', '3.25.0'], ['zod', '4.4.3'], ['zod', '4.6.7'],
  ]) {
    const directory = join(root, 'registry', `${name}-${version}`)
    await mkdir(join(directory, 'package'), { recursive: true })
    const manifest = { name, version, main: 'index.js', dependencies }
    await writeFile(join(directory, 'package/package.json'), JSON.stringify(manifest))
    await writeFile(join(directory, 'package/index.js'), 'module.exports = "locked-runtime-fixture"\n')
    const archive = join(directory, 'package.tgz')
    await run('tar', ['-czf', 'package.tgz', 'package'], { cwd: directory })
    const bytes = await readFile(archive)
    const filename = `${name}-${version}.tgz`
    archives.set(filename, bytes)
    if (!packages.has(name)) packages.set(name, [])
    packages.get(name).push({ ...manifest, dist: { tarball: `${registry}/${filename}`, integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` } })
  }
  const userconfig = join(root, 'npmrc')
  await writeFile(userconfig, '')
  const cold = join(root, 'cold')
  await mkdir(cold)
  await writeFile(join(cold, 'package.json'), JSON.stringify({ private: true, dependencies: { 'fixture-runtime-dependency': '^1.0.0' } }))
  const configuration = [`--config.registry=${registry}`, `--config.store-dir=${join(root, 'store')}`,
    `--config.cache-dir=${join(root, 'staging/registry-cache')}`, `--config.userconfig=${userconfig}`]
  await run(process.execPath, [manager, ...configuration, 'install', '--offline'], { cwd: cold, env: process.env }).then(
    result => assert.fail(`offline resolution unexpectedly succeeded: ${result.stdout} ${result.stderr}`),
    error => assert.match(error.stdout + error.stderr, /NO_OFFLINE_(META|TARBALL)/),
  )
  assert.equal(requests.length, 0)

  const repository = join(root, 'source')
  await mkdir(join(repository, 'apps/cli/lib'), { recursive: true })
  await mkdir(join(repository, 'apps/desktop-cua/lib'), { recursive: true })
  await mkdir(join(repository, 'node_modules'), { recursive: true })
  await symlink(join(repositoryRoot, 'node_modules/js-yaml'), join(repository, 'node_modules/js-yaml'), 'junction')
  await symlink(join(repositoryRoot, 'node_modules/semver'), join(repository, 'node_modules/semver'), 'junction')
  await writeFile(join(repository, 'package.json'), JSON.stringify({ name: 'fixture-root', private: true, devDependencies: { pnpm: '11.28.5' } }))
  await writeFile(join(repository, 'pnpm-workspace.yaml'), 'packages: [apps/*]\nallowBuilds: {}\n')
  await writeFile(join(repository, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\nimporters:\n  .:\n    devDependencies:\n      zod:\n        specifier: ^4.4.3\n        version: 4.4.3\n")
  await writeFile(join(repository, 'apps/cli/package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '1.0.0', files: ['lib'], dependencies: { 'fixture-runtime-dependency': '^1.0.0', 'fixture-legacy-dependency': '^1.0.0' } }))
  await writeFile(join(repository, 'apps/cli/lib/profile-boot.js'), 'export const fixture = true\n')
  const desktopProvider = '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native'
  await writeFile(join(repository, 'apps/desktop-cua/package.json'), JSON.stringify({ name: desktopProvider, version: '1.0.0', files: ['lib'] }))
  await writeFile(join(repository, 'apps/desktop-cua/lib/index.js'), 'export const fixture = true\n')
  const staging = join(root, 'staging')
  const application = await packRuntime({ repository, staging, packageManager: manager, registry, storeDir: join(root, 'store'), platform: 'win32' })
  assert.match(await readFile(join(application, 'node_modules', desktopProvider, 'lib/index.js'), 'utf8'), /fixture = true/)
  const manifest = JSON.parse(await readFile(join(application, 'node_modules/fixture-runtime-dependency/package.json'), 'utf8'))
  assert.equal(manifest.version, '1.0.0')
  const cliRequire = createRequire(join(application, 'node_modules/@deepseek-ai/dsh/package.json'))
  const runtimeRequire = createRequire(cliRequire.resolve('fixture-runtime-dependency/package.json'))
  const legacyRequire = createRequire(cliRequire.resolve('fixture-legacy-dependency/package.json'))
  assert.equal(runtimeRequire('zod/package.json').version, '4.4.3')
  assert.equal(legacyRequire('zod/package.json').version, '3.25.0')
  assert.ok(!requests.includes('zod-4.6.7.tgz'))
  assert.ok(requests.includes('pnpm') && requests.includes('fixture-runtime-dependency'))
  const lock = await readFile(join(application, 'pnpm-lock.yaml'), 'utf8')
  assert.match(lock, /sha512-/)
  await rm(join(application, 'node_modules'), { recursive: true, force: true })
  await run(process.execPath, [manager, ...configuration, 'install', '--prod', '--frozen-lockfile', '--offline'], { cwd: application, env: process.env })
  assert.equal(await readFile(join(application, 'pnpm-lock.yaml'), 'utf8'), lock)
  assert.ok((await readdir(join(application, 'packages'))).some(name => name.endsWith('.tgz')))
  await discardRuntimeBuildInputs(application)
  await assert.rejects(access(join(application, 'packages')), { code: 'ENOENT' })
  await assert.rejects(access(join(application, '.pnpmfile.cjs')), { code: 'ENOENT' })
  const loaded = await run(process.execPath, ['-e', 'process.stdout.write(require(process.argv[1]))', join(application, 'node_modules/fixture-runtime-dependency')])
  assert.equal(loaded.stdout, 'locked-runtime-fixture')
  assert.equal(await readFile(join(application, 'pnpm-lock.yaml'), 'utf8'), lock)
})
