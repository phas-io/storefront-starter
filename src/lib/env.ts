import 'server-only'
import { EMAIL_PROVIDER_SETTINGS } from './notifications/send-email'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}. Refer to .env.example.`)
  return value
}

const withoutTrailingSlash = (url: string) => url.replace(/\/+$/, '')

/** Server-only configuration. The values are read when they are first used. */
export const env = {
  get storeName() {
    return required('STORE_NAME')
  },
  get authServer() {
    return withoutTrailingSlash(required('AUTH_SERVER'))
  },
  get apiBase() {
    return withoutTrailingSlash(required('API_BASE'))
  },
  get clientId() {
    return required('AUTH_CLIENT_ID')
  },
  get clientSecret() {
    return required('AUTH_CLIENT_SECRET')
  }
}

/** The secret of the Phasio webhook for this event, or null when the event is not set up. */
export function webhookSecret(event: string): string | null {
  return process.env[`PHASIO_WEBHOOK_SECRET_${event.toUpperCase().replaceAll('-', '_')}`] || null
}

const NOTIFICATION_SETTINGS = ['MANUFACTURER_API', 'MANUFACTURER_API_KEY', 'NOTIFICATIONS_FROM', 'STOREFRONT_URL', ...EMAIL_PROVIDER_SETTINGS]

export type NotificationSettings = {
  manufacturerApi: string
  manufacturerApiKey: string
  from: string
  /** The display name of NOTIFICATIONS_FROM, shown at the top of each email. */
  storeName: string
  storefrontUrl: string
}

/** The customer email settings, or the names of those that are missing. Optional until notifications are set up. */
export function notificationSettings(): NotificationSettings | { missing: string[] } {
  const missing = NOTIFICATION_SETTINGS.filter(name => !process.env[name])
  if (missing.length > 0) return { missing }
  const from = process.env.NOTIFICATIONS_FROM!
  return {
    manufacturerApi: withoutTrailingSlash(process.env.MANUFACTURER_API!),
    manufacturerApiKey: process.env.MANUFACTURER_API_KEY!,
    from,
    storeName: /^\s*"?([^"<]*?)"?\s*</.exec(from)?.[1] || from,
    storefrontUrl: withoutTrailingSlash(process.env.STOREFRONT_URL!)
  }
}
