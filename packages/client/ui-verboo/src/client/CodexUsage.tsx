/** ChatGPT subscription usage beside the account: a ring around the provider mark, and a panel with every window. */
import type { SidebarProps } from './contracts.ts'
import {
  resetText, subscriptionUsageAddress, subscriptionUsageState, subscriptionWindows,
  type SubscriptionWindow,
} from './subscription-usage-resource.ts'
import { UsageBall, UsageLine, UsageNotice, UsageShare } from './UsageBall.tsx'
import { exactPercent, shortPercent } from './usage-percent.ts'

/** Sidebar observations and commands the ChatGPT reading needs. */
export interface CodexUsageProps extends Pick<SidebarProps,
  't' | 'useProduct' | 'usePreferences' | 'useResource' | 'useExternalStatus' | 'refreshSubscriptionUsage'> {
  /** Whether the sidebar is expanded around the ball. */
  wide: boolean
}

/**
 * Show the connected ChatGPT account's usage; a disconnected account shows nothing.
 * @param props - account observations, copy and the refresh command.
 * @returns the ball and its panel, or null while no ChatGPT account is connected.
 */
export function CodexUsage(props: CodexUsageProps) {
  const connected = props.useExternalStatus(state => state.signedIn)
  return connected ? <ConnectedUsage {...props} /> : null
}

/** The ball stays visible without a reading, so a failed read is never mistaken for a missing account. */
function ConnectedUsage(props: CodexUsageProps) {
  const { t, wide, useProduct, usePreferences, useResource, useExternalStatus, refreshSubscriptionUsage } = props
  const resource = useResource<'verboo-subscription-usage'>(useProduct(subscriptionUsageAddress))
  const locale = usePreferences(state => state.locale)
  const accountPlan = useExternalStatus(state => state.planType)
  const usage = resource.value
  const failed = resource.status === 'failed'
  const planType = usage?.planType ?? accountPlan
  const plan = planType === undefined ? t('subscription.plan') : t('subscription.planNamed', { plan: planType })
  const state = subscriptionUsageState(usage)
  const windows = usage === undefined ? [] : subscriptionWindows(usage)
  const longest = windows[0]
  // A reached limit refuses requests even while the longer window still has room.
  const remaining = longest === undefined ? undefined
    : state === 'unlimited' ? 100 : state === 'exhausted' ? 0 : longest.remaining
  const number = remaining === undefined ? '–' : state === 'unlimited' ? '∞' : shortPercent(remaining)
  const name = (window: SubscriptionWindow) => window.weekly ? t('subscription.weekly')
    : window.windowSeconds === undefined ? t('subscription.plan') : t('subscription.window', { window: spanText(window.windowSeconds, locale) })
  const left = (window: SubscriptionWindow) => t('staminaRemaining', { percent: exactPercent(window.remaining, locale) })
  const notice = failed ? t(usage === undefined ? 'subscription.unread' : 'subscription.stale') : usage === undefined ? t('loading') : undefined
  const summary = state === 'unlimited' ? t('subscription.unlimited', { plan })
    : state === 'exhausted' ? t('subscription.exhausted', { plan })
      : longest === undefined ? plan : `${plan} · ${name(longest)} · ${left(longest)}`
  return <UsageBall kind="codex" wide={wide} title={plan} label={notice === undefined ? summary : `${summary} · ${notice}`}
    mark={<OpenAiMark />} number={number} remaining={remaining} stale={failed}
    refreshLabel={t('refresh')} onRefresh={refreshSubscriptionUsage}>
    {state === 'unlimited' ? <UsageNotice>{summary}</UsageNotice> : windows.map((window) => {
      const reset = resetText(window.resetAfterSeconds, locale)
      return <UsageShare key={window.id} id={window.id} name={name(window)} detail={left(window)}
        remaining={window.remaining} timeLeft={window.timeLeft}>
        {reset !== undefined && <UsageLine muted label={t('subscription.resetsIn')} value={reset} />}
      </UsageShare>
    })}
    {notice !== undefined && <UsageNotice>{notice}</UsageNotice>}
  </UsageBall>
}

/** Name a window by its length, such as "5h". */
function spanText(seconds: number, locale: string): string {
  const hours = seconds / 3600
  const [value, unit] = hours >= 24 ? [hours / 24, 'day'] : hours >= 1 ? [hours, 'hour'] : [seconds / 60, 'minute']
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow', maximumFractionDigits: 0 }).format(value)
}

/** OpenAI mark, decorative beside the account's written name. */
export function OpenAiMark({ size }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" data-openai-mark>
    <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" />
  </svg>
}
