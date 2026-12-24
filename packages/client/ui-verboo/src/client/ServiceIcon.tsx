/** Catalog and conversation marks for connected services. */
import { useState } from 'react'
import { LinkIconMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { Glyph } from './Glyph.tsx'
import css from './Product.module.css'

type GlyphName = Parameters<typeof Glyph>[0]['name']

/** Service marks reuse one glyph family; unknown toolkits fall back to a cable. */
const serviceGlyphs: Record<string, GlyphName> = {
  github: 'git-branch',
  gitlab: 'git-branch',
  bitbucket: 'git-branch',
  googledrive: 'folder',
  dropbox: 'folder',
  box: 'folder',
  onedrive: 'folder',
  notion: 'file-code-2',
  confluence: 'file-code-2',
  slack: 'workflow',
  teams: 'users-round',
  discord: 'workflow',
  gmail: 'mail',
  outlook: 'mail',
  googlecalendar: 'calendar-days',
  calendly: 'calendar-days',
  linear: 'kanban',
  jira: 'kanban',
  trello: 'kanban',
  asana: 'list-checks',
  clickup: 'list-checks',
  figma: 'figma',
  canva: 'figma',
  miro: 'layout-grid',
  airtable: 'database',
  postgres: 'database',
  mysql: 'database',
  mongodb: 'database',
  snowflake: 'database',
  bigquery: 'database',
  datadog: 'gauge',
  grafana: 'chart-no-axes-combined',
  hubspot: 'users-round',
  salesforce: 'users-round',
  stripe: 'credit-card',
  paypal: 'credit-card',
  quickbooks: 'credit-card',
  zendesk: 'circle-help',
  intercom: 'circle-help',
  vercel: 'globe',
  netlify: 'globe',
  aws: 'globe',
  sentry: 'circle-alert',
}

const brandedHosts = new Map([
  ['github', 'https://github.com'],
  ['gitlab', 'https://gitlab.com'],
])

/**
 * Render the catalog mark, with a local brand or category glyph when it is unavailable.
 * @param props - Service slug, catalog logo, and optional tile class.
 * @returns A decorative mark. The surrounding UI names the service.
 */
export function ServiceIcon({ slug, logo, className }: {
  slug: string
  logo?: string | undefined
  className?: string | undefined
}) {
  const [failedLogo, setFailedLogo] = useState<string>()
  const host = brandedHosts.get(slug)
  const fallback = Object.hasOwn(serviceGlyphs, slug) ? serviceGlyphs[slug] : undefined
  return (
    <span className={className === undefined ? css.serviceIcon : css.serviceIcon + ' ' + className} aria-hidden="true">
      {logo && logo !== failedLogo
        ? <img
          className={css.serviceLogo}
          src={logo}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => { setFailedLogo(logo) }}
        />
        : host === undefined
          ? <Glyph name={fallback ?? 'cable'} size={19} />
          : <LinkIconMedium kind="url" href={host} size={19} />}
    </span>
  )
}
