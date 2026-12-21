/** Verify all platform artifacts before creating any public release or tag. */
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const configuration = JSON.parse(await readFile(join(desktop, 'src-tauri/tauri.conf.json'), 'utf8'))
const source = process.env.VERBOO_RELEASE_SOURCE || process.env.GITHUB_SHA
if (!/^[a-f0-9]{40}$/.test(source ?? '')) throw new Error('exact source SHA is required')
const directory = resolve(process.argv[2])
const windowsInstallerName = 'VerbooCodeSetup.exe'
const downloadBase = `https://github.com/verbeux-ai/verboo-code-v2/releases/download/v${configuration.version}`
const platforms = {
  'macOS-Apple-Silicon': {
    target: 'aarch64-apple-darwin', extensions: ['dmg'],
    updaters: [{ target: 'darwin-aarch64-app', alias: 'darwin-aarch64', suffix: '-macOS-Apple-Silicon.app.tar.gz' }],
  },
  'macOS-Intel': {
    target: 'x86_64-apple-darwin', extensions: ['dmg'],
    updaters: [{ target: 'darwin-x86_64-app', alias: 'darwin-x86_64', suffix: '-macOS-Intel.app.tar.gz' }],
  },
  'Windows-x64': {
    target: 'x86_64-pc-windows-msvc', extensions: ['exe'],
    updaters: [{ target: 'windows-x86_64-nsis', alias: 'windows-x86_64', suffix: '-Windows-x64-Setup.exe' }],
  },
  'Linux-x64': {
    target: 'x86_64-unknown-linux-gnu', extensions: ['AppImage', 'deb', 'rpm'],
    updaters: [
      { target: 'linux-x86_64-appimage', alias: 'linux-x86_64', suffix: '-Linux-x64.AppImage' },
      { target: 'linux-x86_64-deb', suffix: '-Linux-x64.deb' },
      { target: 'linux-x86_64-rpm', suffix: '-Linux-x64.rpm' },
    ],
  },
}
const omitAppleSilicon = process.env.VERBOO_RELEASE_OMIT_MACOS_ARM64 === 'true'
if (process.env.VERBOO_RELEASE_OMIT_MACOS_ARM64 !== undefined && !['true', 'false'].includes(process.env.VERBOO_RELEASE_OMIT_MACOS_ARM64)) {
  throw new Error('invalid Apple Silicon release omission setting')
}
const omitIntel = process.env.VERBOO_RELEASE_OMIT_MACOS_INTEL === 'true'
if (process.env.VERBOO_RELEASE_OMIT_MACOS_INTEL !== undefined && !['true', 'false'].includes(process.env.VERBOO_RELEASE_OMIT_MACOS_INTEL)) {
  throw new Error('invalid macOS Intel release omission setting')
}
if (omitAppleSilicon) delete platforms['macOS-Apple-Silicon']
if (omitIntel) delete platforms['macOS-Intel']
const allowed = new Set(['SHA256SUMS', 'RELEASE.md'])
const checksums = []
let installerCount = 0
let windowsSigned = false
const feed = { version: configuration.version, pub_date: new Date().toISOString(), platforms: {} }

async function verifyArtifact(path, entry, name) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size === 0 || stat.size !== entry.bytes) throw new Error(`invalid installer file: ${name}`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if (hash.digest('hex') !== entry.sha256) throw new Error(`installer digest mismatch: ${name}`)
}

for (const [label, platform] of Object.entries(platforms)) {
  const { target, extensions, updaters: expectedUpdaters } = platform
  const manifest = `manifest-${label}.json`
  allowed.add(manifest)
  const data = JSON.parse(await readFile(join(directory, manifest), 'utf8'))
  if (data.version !== 1 || data.source !== source || data.productVersion !== configuration.version || data.label !== label || data.target !== target || !Array.isArray(data.installers) || data.installers.length !== extensions.length) {
    throw new Error(`release identity mismatch: ${label}`)
  }
  if (label === 'Windows-x64') {
    windowsSigned = data.authenticodeVerified === true
    if (process.env.VERBOO_REQUIRE_WINDOWS_AUTHENTICODE === 'true' && !windowsSigned) {
      throw new Error('Windows Authenticode verification is required for publication')
    }
  }
  for (const extension of extensions) {
    const name = `Verboo-Code-v2-${configuration.version}-${label}${extension === 'exe' ? '-Setup' : ''}.${extension}`
    allowed.add(name)
    const entry = data.installers.find(installer => installer.name === name)
    if (!entry || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error(`missing installer digest: ${label}`)
    const path = join(directory, name)
    await verifyArtifact(path, entry, name)
    installerCount++
    checksums.push(`${entry.sha256}  ${name}`)
    const aliases = ['site', 'dashboard'].map(surface => name.replace(/\.([^.]+)$/, `-${surface}.$1`))
    if (label === 'Windows-x64') aliases.push(windowsInstallerName)
    for (const alias of aliases) {
      const destination = join(directory, alias)
      allowed.add(alias)
      // A re-run verifies existing copies rather than overwriting unexpected bytes.
      try { await lstat(destination) } catch (error) {
        if (error.code !== 'ENOENT') throw error
        await copyFile(path, destination, constants.COPYFILE_EXCL)
      }
      await verifyArtifact(destination, entry, alias)
      checksums.push(`${entry.sha256}  ${alias}`)
    }
  }
  if (!Array.isArray(data.updaters) || data.updaters.length !== expectedUpdaters.length) throw new Error(`missing updater bundle: ${label}`)
  for (const expected of expectedUpdaters) {
    const updater = data.updaters.find(entry => entry.target === expected.target)
    if (!updater || updater.name !== `Verboo-Code-v2-${configuration.version}${expected.suffix}`) throw new Error(`unexpected updater bundle: ${label} (${expected.target})`)
    if (!/^[A-Za-z0-9+/=\s]+$/.test(updater.signature ?? '')) throw new Error(`missing updater signature: ${label} (${expected.target})`)
    allowed.add(updater.name)
    const updaterPath = join(directory, updater.name)
    const updaterStat = await lstat(updaterPath)
    if (!updaterStat.isFile() || updaterStat.size === 0 || updaterStat.size !== updater.bytes) throw new Error(`invalid updater file: ${label} (${expected.target})`)
    const updaterHash = createHash('sha256')
    for await (const chunk of createReadStream(updaterPath)) updaterHash.update(chunk)
    if (updaterHash.digest('hex') !== updater.sha256) throw new Error(`updater digest mismatch: ${label} (${expected.target})`)
    const platform = {
      signature: updater.signature,
      url: `${downloadBase}/${label === 'Windows-x64' ? windowsInstallerName : updater.name}`,
    }
    feed.platforms[expected.target] = platform
    if (expected.alias) feed.platforms[expected.alias] = platform
  }
}
if (Object.keys(feed.platforms).length !== (10 - (omitAppleSilicon ? 2 : 0) - (omitIntel ? 2 : 0))) throw new Error('incomplete update feed')
for (const name of await readdir(directory)) if (!allowed.has(name)) throw new Error('unexpected release artifact')
await writeFile(join(directory, 'SHA256SUMS'), checksums.sort().join('\n') + '\n')
const availablePlatforms = Object.keys(platforms).join(', ')
const omitted = [omitAppleSilicon ? 'Apple Silicon' : null, omitIntel ? 'macOS Intel' : null].filter(Boolean)
const platformNote = omitted.length
  ? `\n\nEsta versão não inclui ${omitted.join(' e ')}; esses sistemas não receberão a atualização nesta versão.`
  : ''
const appleSigningNote = omitAppleSilicon && omitIntel ? '' : 'O aplicativo e o instalador macOS são assinados com Developer ID e notarizados pela Apple. '
const highlights = [
  'O Desktop respeita os limites de imagem informados por cada modelo do trial. '
    + 'Quando uma imagem excede a dimensão permitida, o app ajusta o tamanho e preserva a proporção.',
  'Uma tentativa de recuperação do trial com confirmação de consumo zero volta a liberar o orçamento de recuperação. '
    + 'O app respeita o intervalo de retentativa informado pelo servidor.',
  'Respostas em andamento podem continuar quando o token de acesso expira, desde que a sessão e o plano permaneçam válidos.',
  'Nos planos ativos elegíveis, o app tenta retomar uma vez em silêncio quando o modelo esgota a saída durante o raciocínio.',
  'Uma mensagem acima do orçamento do trial deixa o modelo disponível para a próxima mensagem.',
  'A interface do trial mostra o saldo disponível e as reservas pendentes separadamente.',
  'O Desktop registra tempos de resposta, falhas técnicas e avisos exibidos quando a coleta está habilitada.',
  'A transição entre a atividade compacta e os detalhes no chat ficou mais fluida.',
]
const previousTag = process.env.VERBOO_BETA_PREVIOUS_TAG
const scheduledNotes = /^v[0-9][0-9A-Za-z.-]*$/.test(previousTag ?? '')
  ? ['Alterações acumuladas na master. [Comparar com a versão anterior](https://github.com/verbeux-ai/verboo-code-v2/compare/' + previousTag + '...' + source + ').']
  : ['Beta programada a partir da master.']
const releaseNotes = [
  'Verboo Code v2 ' + configuration.version,
  '',
  ...(process.env.GITHUB_EVENT_NAME === 'schedule' ? scheduledNotes : highlights.map(highlight => '- ' + highlight)),
  '',
  'Instaladores para ' + availablePlatforms + '.' + platformNote,
  '',
  `[Baixar Windows x64 (${windowsInstallerName})](${downloadBase}/${windowsInstallerName})`,
  '',
  appleSigningNote + (windowsSigned ? 'O instalador Windows tem assinatura Authenticode verificada. ' : 'O instalador Windows de teste está sem assinatura. ') + 'Confira a integridade em SHA256SUMS.',
  '',
  'Source: ' + source,
  '',
].join('\n')
await writeFile(join(directory, 'RELEASE.md'), releaseNotes)
// Generate the update manifest from the verified platform manifests. The
// publisher attaches it alongside the installers after verification.
const feedPath = process.env.VERBOO_UPDATE_FEED_PATH ?? join(dirname(directory), 'update-feed', 'latest.json')
await mkdir(dirname(feedPath), { recursive: true })
await writeFile(feedPath, JSON.stringify(feed, null, 2) + '\n')
console.log(JSON.stringify({ verified: true, source, installers: installerCount, feed: feedPath }))
