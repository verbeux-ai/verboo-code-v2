import { describe, expect, it } from 'vitest'
import { parseSpeedFrame } from '../src/live-speed.ts'

const at = '2026-11-26T12:00:00.000Z'
const base = { type: 'snapshot', generatedAt: at, points: [], generationRateContract: 2 }

describe('live speed frames', () => {
  it('keeps the server measurement, quality and partial flag', () => {
    expect(parseSpeedFrame({ ...base, generationTokensPerSecond: 123.4, generationRateQuality: 'estimated', generationRatePartial: true }))
      .toEqual({ at, stale: false, requests: null, measurement: { value: 123.4, quality: 'estimated', partial: true, at, previous: false } })
  })
  it('does not invent zero speed or expose stale readings', () => {
    expect(parseSpeedFrame({ ...base, generationTokensPerSecond: 0, generationRateQuality: 'measured' })?.measurement).toBeNull()
    expect(parseSpeedFrame({ ...base, stale: true, generationTokensPerSecond: 100, generationRateQuality: 'measured' })?.measurement).toBeNull()
  })
  it('does not treat legacy completion token counts as speed', () => {
    const row = { at, generationTokensPerSecond: 8279, generationRateQuality: 'measured', generationRateAtCompletion: true }
    expect(parseSpeedFrame({ ...base, generationRateContract: undefined, points: [row] })?.measurement).toBeNull()
    expect(parseSpeedFrame({ ...base, points: [row] })?.measurement?.value).toBe(8279)
  })
  it('chooses the newest available point by instant when the live frame lacks a reading', () => {
    const latest = '2026-11-26T10:59:58.000-01:00'
    const points = [
      { at: '2026-11-26T11:58:00.000Z', generationTokensPerSecond: 20, generationRateQuality: 'estimated' },
      { at: latest, generationTokensPerSecond: 40, generationRateQuality: 'measured' },
      { at: '2026-11-26T12:00:01.000Z', generationTokensPerSecond: 100, generationRateQuality: 'measured' },
    ]
    expect(parseSpeedFrame({ ...base, points })).toEqual({
      at, stale: false, requests: null, measurement: { at: latest, value: 40, quality: 'measured', partial: false, previous: true },
    })
  })
  it('reports requests in progress, reading older servers and dropping stale counts', () => {
    expect(parseSpeedFrame({ ...base, activeConcurrent: 3, concurrent: 1 })?.requests).toBe(3)
    expect(parseSpeedFrame({ ...base, activeConcurrent: 0, concurrent: 0 })?.requests).toBe(0)
    expect(parseSpeedFrame({ ...base, concurrent: 2 })?.requests).toBe(2)
    expect(parseSpeedFrame({ ...base, stale: true, activeConcurrent: 3 })?.requests).toBeNull()
    expect(parseSpeedFrame({ ...base, activeConcurrent: 1.5 })).toBeNull()
  })
  it('rejects malformed and unsupported frames', () => {
    expect(parseSpeedFrame({ ...base, generationRateContract: 3 })).toBeNull()
    expect(parseSpeedFrame({ ...base, generationTokensPerSecond: -1 })).toBeNull()
    expect(parseSpeedFrame({ ...base, points: Array(62).fill({ at }) })).toBeNull()
  })
})
