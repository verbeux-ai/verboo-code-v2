/** Reserve a source commit for a scheduled Beta without changing master. */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { betaWindow, nextBetaVersion } from './beta-cadence.mjs'
import { github } from './publish-release.mjs'

const { GITHUB_REF, GITHUB_SHA, GITHUB_RUN_ID, GITHUB_REPOSITORY, GITHUB_OUTPUT } = process.env
if (GITHUB_REF !== 'refs/heads/master' || GITHUB_REPOSITORY !== 'verbeux-ai/verboo-code-v2'
  || !/^[a-f0-9]{40}$/.test(GITHUB_SHA ?? '') || !/^[1-9]\d*$/.test(GITHUB_RUN_ID ?? '')) {
  throw new Error('Scheduled Desktop Beta requires an exact master revision in the release repository')
}
const versionFiles = [
  'apps/desktop/src-tauri/tauri.conf.json',
  'apps/desktop/src-tauri/Cargo.toml',
  'apps/desktop/src-tauri/Cargo.lock',
]
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
if (git('rev-parse', 'HEAD') !== GITHUB_SHA) throw new Error('Checkout differs from the scheduled master revision')
function fetchedTag(tag, depth) {
  git('fetch', '--no-tags', '--depth=' + depth, 'origin', 'refs/tags/' + tag)
  return git('rev-parse', 'FETCH_HEAD^{commit}')
}

const window = await betaWindow(github, GITHUB_REPOSITORY)
if (!window.ready) {
  console.log('Next Desktop Beta window opens at ' + window.next)
} else if (window.latest && !git('diff', '--name-only', fetchedTag(window.latest, 1), 'HEAD', '--', '.', ...versionFiles.map(file => ':(exclude)' + file))) {
  console.log('Master has no changes since ' + window.latest)
} else {
  const tags = git('ls-remote', '--tags', '--refs', 'origin', 'refs/tags/v*')
    .split('\n').map(line => line.split('\trefs/tags/')[1]).filter(Boolean)
  const suffix = '-scheduled.' + GITHUB_RUN_ID
  let tag = tags.find(name => name.endsWith(suffix))
  let source
  if (tag) {
    source = fetchedTag(tag, 2)
    if (git('rev-parse', source + '^') !== GITHUB_SHA) throw new Error('Scheduled Beta reservation belongs to a different master revision')
  } else {
    const current = JSON.parse(readFileSync(versionFiles[0], 'utf8')).version
    const version = nextBetaVersion(current, tags)
    tag = 'v' + version + suffix
    git('checkout', '--detach', GITHUB_SHA)
    const escape = RegExp.escape(current)
    const patterns = [
      new RegExp('("version": ")' + escape + '(")'),
      new RegExp('(^version = ")' + escape + '(")', 'm'),
      new RegExp('(name = "verboo-code-desktop"\\nversion = ")' + escape + '(")'),
    ]
    for (const [index, file] of versionFiles.entries()) {
      const previous = readFileSync(file, 'utf8')
      if (!patterns[index].test(previous)) throw new Error('Desktop version mismatch in ' + file)
      writeFileSync(file, previous.replace(patterns[index], (_, prefix, end) => prefix + version + end))
    }
    git('add', '--', ...versionFiles)
    git('-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
      'commit', '-m', 'Prepare Desktop Beta ' + version)
    source = git('rev-parse', 'HEAD')
    git('push', 'origin', source + ':refs/tags/' + tag)
  }
  appendFileSync(GITHUB_OUTPUT, 'source=' + source + '\nprevious_tag=' + (window.latest ?? '') + '\n')
  console.log('Scheduled Desktop build ' + tag + ' at ' + source)
}
