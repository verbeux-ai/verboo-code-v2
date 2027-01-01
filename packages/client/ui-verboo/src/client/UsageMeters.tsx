/** One usage ball per pinned server and per provider beside the account, with its number on hover and its details on click. */
import mascot from './assets/verboo-mascot.png'
import { CodexUsage, type CodexUsageProps } from './CodexUsage.tsx'
import type { ServerPins, SidebarProps } from './contracts.ts'
import { CreditsMeter, type CreditsProps } from './Credits.tsx'
import { ServerBalls } from './ServerUsage.tsx'
import { speedHint, speedText, useLiveSpeed } from './live-speed.ts'
import { staminaAddress } from './stamina-resource.ts'
import { recentStamina, selectStaminaForModel } from './stamina-selection.ts'
import { UsageBall, UsageLine, UsageNotice, UsageShare } from './UsageBall.tsx'
import { exactPercent, shortPercent } from './usage-percent.ts'
import css from './UsageMeters.module.css'

/** Sidebar observations the two readings need, plus the sidebar layout. */
export type UsageMetersProps = CodexUsageProps & CreditsProps & Pick<SidebarProps, 'useSessions' | 'useStaminaModel' | 'refreshStamina' | 'refreshServerUsage' | 'usageSpeed'> & ServerPins

/**
 * Place the servers that the user keeps here first, then the external subscription's reading, the Verboo credits and the group's stamina.
 * @param props - account observations and the sidebar layout.
 * @returns the readings that exist; an empty group occupies no space.
 */
export function UsageMeters(props: UsageMetersProps) {
  return (
    <div className={css.meters} data-usage-meters data-wide={props.wide}>
      <ServerBalls {...props} />
      <CodexUsage {...props} />
      <CreditsMeter {...props} />
      <StaminaMeter {...props} />
    </div>
  )
}

/** The focused conversation's group; without stamina there, the last used group that has it, or the account's only reading. */
function StaminaMeter(props: UsageMetersProps) {
  const { t, wide, useProduct, usePreferences, useResource, useSessions, useStaminaModel, refreshStamina, usageSpeed } = props
  const address = useProduct(staminaAddress)
  const plans = useProduct(state => state.plans)
  const locale = usePreferences(state => state.locale)
  const model = useStaminaModel(state => state.current)
  const resource = useResource<'verboo-stamina'>(address)
  const rows = resource.value
  const focused = selectStaminaForModel(plans, model, rows).reading
  const recent = useSessions(list => focused ?? recentStamina(plans, list, rows))
  const reading = recent ?? (rows?.length === 1 ? rows[0] : undefined)
  if (reading === undefined) return null
  const stale = resource.status === 'failed'
  const remaining = t('staminaRemaining', { percent: exactPercent(reading.remainingPercent, locale) })
  const notice = stale ? t('staminaStale') : reading.accountingPending ? t('staminaPending') : undefined
  const summary = `${t('staminaTitle')} (${reading.groupName}) · ${remaining}`
  return <UsageBall kind="stamina" wide={wide} title={t('staminaTitle')} label={notice === undefined ? summary : `${summary} · ${notice}`}
    number={shortPercent(reading.remainingPercent)} remaining={reading.remainingPercent} stale={stale}
    mark={<span className={css.mascot} data-verboo-mark style={{ maskImage: `url(${mascot})` }} />} refreshLabel={t('refresh')} onRefresh={refreshStamina}>
    <UsageShare id={reading.groupId} name={reading.groupName} detail={remaining} remaining={reading.remainingPercent} />
    {notice !== undefined && <UsageNotice>{notice}</UsageNotice>}
    <LiveUsage t={t} locale={locale} owner={address} usageSpeed={usageSpeed} />
  </UsageBall>
}

/** The account's activity right now, read only while the panel is open. */
function LiveUsage({ t, locale, owner, usageSpeed }: Pick<UsageMetersProps, 't' | 'usageSpeed'> & { locale: string; owner: string }) {
  const live = useLiveSpeed(owner, usageSpeed)
  const requests = live?.requests ?? null
  return <div className={css.live} data-usage-live>
    <UsageLine label={t('analyticsSpeed')} value={`${speedText(live, locale)} ${t('analyticsSpeedUnit')}`} />
    <UsageLine label={t('usageParallel')} value={requests === null ? '—' : new Intl.NumberFormat(locale).format(requests)} />
    <UsageNotice>{speedHint(live, locale, t)}</UsageNotice>
  </div>
}
