import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyBuildRun } from '../verify-build-run.mjs'

const repository = 'verbeux-ai/verboo-code-v2'
const source = 'a'.repeat(40)
const run = { head_sha: source, repository: { full_name: repository }, head_repository: { full_name: repository }, path: '.github/workflows/verboo-desktop-release.yml', event: 'workflow_dispatch' }
const success = name => ({ name, status: 'completed', conclusion: 'success' })
const jobs = { total_count: 3, jobs: [success('Build Windows-x64'), success('Build Linux-x64'), success('Build macOS-Apple-Silicon')] }
const options = { source, repository, omitIntel: true }

test('requires Apple Silicon even when Intel is explicitly omitted', () => {
  assert.equal(verifyBuildRun(run, jobs, options).length, 3)
  assert.throws(() => verifyBuildRun(run, jobs, { ...options, omitIntel: false }))
  assert.throws(() => verifyBuildRun(run, { total_count: 2, jobs: jobs.jobs.slice(0, 2) }, { ...options, omitArm: true }), /Build macOS-Apple-Silicon/)
})

test('rejects another source, fork, workflow or untrusted PR run', () => {
  for (const change of [{ head_sha: 'b'.repeat(40) }, { head_repository: { full_name: 'fork/repo' } }, { path: '.github/workflows/ci.yml' }, { event: 'pull_request' }]) {
    assert.throws(() => verifyBuildRun({ ...run, ...change }, jobs, options))
  }
})

test('rejects failed, unfinished, duplicate or incomplete selected jobs', () => {
  for (const selected of [
    [success('Build Windows-x64')],
    [...jobs.jobs.slice(0, 2), { ...success('Build macOS-Apple-Silicon'), conclusion: 'failure' }],
    [...jobs.jobs.slice(0, 2), { ...success('Build macOS-Apple-Silicon'), status: 'in_progress' }],
    [...jobs.jobs, success('Build Linux-x64')],
  ]) assert.throws(() => verifyBuildRun(run, { total_count: selected.length, jobs: selected }, options))
  assert.throws(() => verifyBuildRun(run, { ...jobs, total_count: 100 }, options))
})
