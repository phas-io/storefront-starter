import 'server-only'
import { type NotificationSettings, webhookSecret } from '@/lib/env'
import { sendEmail } from './send-email'
import {
  type EmailContent,
  manufacturerMessage,
  orderCreated,
  quoteConverted,
  renderHtml,
  renderText,
  STATUS_EMAILS
} from './templates'

/**
 * Customer emails for Phasio webhook events, with links to this storefront. Phasio's own customer emails link to
 * the Phasio customer portal, so a store with this storefront turns them off and sends these instead.
 * Each event has its own webhook URL, because the delivery body does not name the event.
 */

export const NOTIFICATION_EVENTS = ['order-created', 'quote-converted', 'order-updated', 'manufacturer-commented'] as const
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number]

export const isNotificationEvent = (value: string): value is NotificationEvent =>
  (NOTIFICATION_EVENTS as readonly string[]).includes(value)

/** The fields read from Phasio's order webhook object (Order Created, Quote Converted, Order Updated). */
type OrderObject = {
  orderId: number
  quoteNumber: string
  orderNumber: string | null
  customerOrganisationId: number
  createdDate: unknown
  kanbanColumnName: string | null
  actorType: string | null
}

/** The fields read from Phasio's conversation webhook object (Manufacturer Commented). */
type ConversationObject = {
  id: string
  createdAt: unknown
  orderId: number | null
  customerOrganisationId: number
  actorType: string
  message: string
  manufacturerUser: { firstName: string | null } | null
}

export type Notification = {
  orderId: number
  customerOrganisationId: number
  /** Phasio sends no customer email for an Internal Only order, but still sends its order webhooks. */
  checkInternalOnly: boolean
  /** Names this email: the email provider sends one key once. */
  key: string
  content: EmailContent
}

/**
 * A delivery older than this is a replay, not news: the email provider keeps an idempotency key for 24 hours only,
 * so an older delivery posted again would send the email twice. Phasio delivers within seconds of the event.
 */
const MAX_AGE_MS = 20 * 60 * 60 * 1000

/** Phasio writes a date-time as [year, month, day, hour, minute, second?, nanos?] in UTC. */
function isFresh(at: unknown, now: number): boolean {
  let time: number
  if (Array.isArray(at) && at.length >= 5 && at.every(n => Number.isInteger(n))) {
    const [y, mo, d, h, mi, sec = 0] = at as number[]
    time = Date.UTC(y, mo - 1, d, h, mi, sec)
  } else if (typeof at === 'string') {
    time = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(at) ? at : `${at}Z`)
  } else return false
  return Number.isFinite(time) && now - time <= MAX_AGE_MS
}

function isOrder(o: unknown): o is OrderObject {
  const v = o as OrderObject
  return !!v && Number.isInteger(v.orderId) && Number.isInteger(v.customerOrganisationId) && typeof v.quoteNumber === 'string'
}

/** The email for an event, or null when the event needs none (such as a customer's own message). */
export function notificationFor(event: NotificationEvent, payload: unknown, storeName: string, now = Date.now()): Notification | null {
  if (event === 'manufacturer-commented') {
    const m = payload as ConversationObject
    if (
      !m ||
      m.actorType === 'CUSTOMER' ||
      typeof m.id !== 'string' ||
      typeof m.message !== 'string' ||
      !Number.isInteger(m.orderId) ||
      !Number.isInteger(m.customerOrganisationId) ||
      !isFresh(m.createdAt, now)
    )
      return null
    return {
      orderId: m.orderId!,
      customerOrganisationId: m.customerOrganisationId,
      checkInternalOnly: true,
      key: `manufacturer-commented-${m.id}`,
      content: manufacturerMessage(m.message, m.manufacturerUser?.firstName ?? null, storeName)
    }
  }

  if (!isOrder(payload)) return null
  const o = payload
  const number = o.orderNumber ?? o.quoteNumber
  const base = { orderId: o.orderId, customerOrganisationId: o.customerOrganisationId, checkInternalOnly: true }

  if (event === 'order-created') {
    // Quote Converted and Order Updated carry no time of the change (createdDate is the order's), so only a
    // customer's new order is checked for age. A quote the team opens from a draft keeps the draft's createdDate,
    // which can be days old.
    if (o.actorType === 'CUSTOMER' && !isFresh(o.createdDate, now)) return null
    // An order that the team creates directly also fires Quote Converted, and that email confirms it.
    if (o.orderNumber !== null && o.actorType !== 'CUSTOMER' && webhookSecret('quote-converted')) return null
    return { ...base, key: `order-created-${o.orderId}`, content: orderCreated(number, o.orderNumber === null, o.actorType === 'CUSTOMER') }
  }
  if (event === 'quote-converted') return { ...base, key: `quote-converted-${o.orderId}`, content: quoteConverted(number) }

  // Order Updated fires on many changes and carries only the order's current column, not the previous one. The
  // key names the column, so each order is emailed once per column within the provider's 24-hour key window.
  const column = o.kanbanColumnName
  const statusEmail = column !== null && Object.hasOwn(STATUS_EMAILS, column) ? STATUS_EMAILS[column] : undefined
  if (!statusEmail || column === null) return null
  return { ...base, key: `order-updated-${o.orderId}-${encodeURIComponent(column)}`, content: statusEmail(number) }
}

async function manufacturerApi(s: NotificationSettings, path: string): Promise<unknown> {
  const res = await fetch(`${s.manufacturerApi}/api/manufacturer/v1${path}`, {
    headers: { Authorization: `Bearer ${s.manufacturerApiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000)
  })
  if (!res.ok) throw new Error(`Manufacturer API ${path.split('/')[1]} lookup failed: ${res.status}`)
  return res.json()
}

/** The email addresses of the order's subscribed contacts who chose email: the people Phasio's own emails go to. */
async function customerEmails(s: NotificationSettings, organisationId: number, subscribedCustomerIds: number[]): Promise<string[]> {
  const customers = (await manufacturerApi(s, `/customer/organisation/${organisationId}`)) as {
    email: string | null
    notificationPreference: string
    customerId: number
  }[]
  const emails = customers.filter(c => subscribedCustomerIds.includes(c.customerId) && c.notificationPreference === 'EMAIL').map(c => c.email?.trim())
  return [...new Set(emails.filter((e): e is string => !!e))]
}

/**
 * Looks up the recipients and sends the email. Phasio does not retry a delivery, so a failure is logged for the
 * store to follow up. Logs carry the event key only, never addresses or message text.
 */
export async function deliver(n: Notification, s: NotificationSettings): Promise<void> {
  try {
    const order = (await manufacturerApi(s, `/order/${n.orderId}`)) as { isSilent?: boolean; state?: string; subscribedCustomerIds?: number[] }
    // The customer cannot open a draft quote yet.
    if ((n.checkInternalOnly && order.isSilent === true) || order.state === 'DRAFT') return
    const to = await customerEmails(s, n.customerOrganisationId, order.subscribedCustomerIds ?? [])
    if (to.length === 0) {
      console.error('customer email not sent: the order has no subscribed email contact', { key: n.key })
      return
    }
    const { content } = n
    const link = `${s.storefrontUrl}/orders/${n.orderId}`
    const html = renderHtml(content, link, s.storeName)
    const text = renderText(content, link, s.storeName)
    // One at a time: Resend allows 10 requests a second for each team.
    const failures: string[] = []
    for (const address of to) {
      try {
        await sendEmail({ from: s.from, to: address, subject: content.subject, html, text, idempotencyKey: `${n.key}-${address}` })
      } catch (e) {
        failures.push(String(e))
      }
    }
    if (failures.length > 0) console.error('customer email not sent', { key: n.key, failed: failures.length, of: to.length, reason: failures[0] })
  } catch (e) {
    console.error('customer email not sent', { key: n.key, reason: e instanceof Error ? e.message : 'unknown' })
  }
}
