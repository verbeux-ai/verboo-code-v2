/** Live generation speed and requests in progress, shared by Analytics and the sidebar usage panel. */
import { useEffect, useRef, useState } from 'react'
import type { SpeedFrame, SpeedMeasurement } from '@deepseek-ai/dsh-api-verboo-product/types'
import type { PageProps } from './contracts.ts'

/** Longest wait between two connection attempts, in milliseconds. */
const MAX_RETRY_MS = 30_000

/** Latest account reading; every value is absent while the stream is offline. */
export interface LiveSpeed {
  online: boolean
  measurement: SpeedMeasurement | null
  requests: number | null
}

/**
 * Follow the account's live usage while the calling view is mounted, reconnecting after an interruption.
 * @param owner - account address; an empty address opens no stream.
 * @param read - authenticated Host stream.
 * @returns the reading of this account, or null before its first frame.
 */
export function useLiveSpeed(owner: string, read: (signal: AbortSignal) => AsyncIterable<SpeedFrame>): LiveSpeed | null {
  const [speed, setSpeed] = useState<LiveSpeed & { owner: string } | null>(null)
  const reader = useRef(read)
  reader.current = read
  useEffect(() => {
    if (!owner) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let wake: (() => void) | undefined
    const stopped = () => controller.signal.aborted
    const run = async () => {
      let retry = 0
      while (!stopped()) {
        try {
          for await (const frame of reader.current(controller.signal)) {
            if (stopped()) return
            retry = 0
            setSpeed((previous) => {
              const last = previous?.owner === owner && previous.online && previous.measurement
                ? { ...previous.measurement, previous: true } : null
              return { owner, online: !frame.stale, requests: frame.requests, measurement: frame.stale ? null : frame.measurement ?? last }
            })
          }
        } catch { /* A disconnected stream is retried without exposing transport details. */ }
        if (stopped()) return
        setSpeed({ owner, online: false, measurement: null, requests: null })
        await new Promise<void>((resolve) => { wake = resolve; timer = setTimeout(resolve, Math.min(1000 * 2 ** retry++, MAX_RETRY_MS)) })
      }
    }
    void run()
    return () => { controller.abort(); clearTimeout(timer); wake?.() }
  }, [owner])
  return speed?.owner === owner ? speed : null
}

/**
 * Explain where the shown speed comes from.
 * @param value - latest reading, or null before the first frame.
 * @param locale - BCP-47 tag of the interface language.
 * @param t - product copy.
 * @returns one localized status line.
 */
export function speedHint(value: LiveSpeed | null, locale: string, t: PageProps['t']): string {
  if (value === null) return t('loading')
  if (!value.online) return t('analyticsSpeedOffline')
  const { measurement } = value
  if (!measurement) return t('analyticsSpeedWaiting')
  if (measurement.previous) {
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(measurement.at))
    return t('analyticsSpeedPrevious', { time })
  }
  return measurement.partial ? t('analyticsSpeedPartial')
    : measurement.quality === 'estimated' ? t('analyticsSpeedEstimated') : t('analyticsSpeedLive')
}

/**
 * Format the measured speed without its unit.
 * @param value - latest reading, or null before the first frame.
 * @param locale - BCP-47 tag of the interface language.
 * @returns the localized number, or a dash without a measurement.
 */
export function speedText(value: LiveSpeed | null, locale: string): string {
  return value?.measurement ? new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value.measurement.value) : '—'
}
