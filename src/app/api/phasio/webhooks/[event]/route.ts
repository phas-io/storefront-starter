import { after } from 'next/server'
import { notificationSettings, webhookSecret } from '@/lib/env'
import { deliver, isNotificationEvent, notificationFor } from '@/lib/notifications/notify'
import { openDelivery } from '@/lib/phasio-webhook'

/**
 * Receives a Phasio webhook and emails the customer. One URL per event:
 *   ORDER                   /api/phasio/webhooks/order-created
 *   QUOTE_CONVERTED         /api/phasio/webhooks/quote-converted
 *   ORDER_UPDATED           /api/phasio/webhooks/order-updated
 *   MANUFACTURER_COMMENTED  /api/phasio/webhooks/manufacturer-commented
 * Phasio waits 5 seconds and does not retry, so the route answers once the delivery is verified and sends the
 * email after the response.
 */
export async function POST(request: Request, { params }: { params: Promise<{ event: string }> }) {
  const { event } = await params
  if (!isNotificationEvent(event)) return Response.json({ message: 'Unknown event.' }, { status: 404 })
  const secret = webhookSecret(event)
  if (!secret) return Response.json({ message: 'This event is not set up.' }, { status: 404 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ message: 'Not JSON.' }, { status: 400 })
  }
  const payload = await openDelivery(body, request.headers.get('X-Phasio-Signature'), secret).catch(() => null)
  if (payload === null) return Response.json({ message: 'Signature not valid.' }, { status: 401 })

  const settings = notificationSettings()
  if ('missing' in settings) {
    console.error('customer email not sent: missing environment variables', { missing: settings.missing })
    return Response.json({ message: 'Notifications are not configured.' }, { status: 503 })
  }
  const notification = notificationFor(event, payload, settings.storeName)
  if (!notification) return Response.json({ email: false })
  after(() => deliver(notification, settings))
  return Response.json({ email: true }, { status: 202 })
}
