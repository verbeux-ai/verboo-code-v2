/** The engine of a customer server offers exactly what this application asks of it. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { CLOUD_ENDPOINTS } from '../src/cloud-endpoints.ts'

it('matches the closed list of the server bundle', () => {
  const patch = readFileSync(new URL('../../../bundle/verboo-cloud/cordis.patch.yml', import.meta.url), 'utf8')
  const listed = /endpoints: \[([^\]]+)\]/.exec(patch)?.[1]?.split(',').map(one => one.trim().replaceAll("'", '')).filter(one => one !== '')
  expect(listed?.sort()).toEqual(CLOUD_ENDPOINTS)
})

it('asks for nothing that administers the engine', () => {
  const services = new Set(CLOUD_ENDPOINTS.map(endpoint => endpoint.split('/')[0]))
  for (const service of ['settings', 'credentials', 'pluginManager', 'pluginMarket', 'mcpManager', 'verbooMcp', 'dynamicCordisRunner', 'account']) {
    expect(services).not.toContain(service)
  }
})
