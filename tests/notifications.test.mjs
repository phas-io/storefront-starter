import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createCipheriv, createHmac, randomBytes } from 'node:crypto'

mock.module('server-only', () => ({}))
let scheduled = []
// Bun shares module mocks across files; auth-and-upload.test.mjs needs NextResponse named here.
mock.module('next/server', () => ({
  NextResponse: { json: (body, init) => Response.json(body, init) },
  after: task => { scheduled.push(task) }
}))

const { POST } = await import('../src/app/api/phasio/webhooks/[event]/route.ts')

// Phasio writes Base64 URL with padding; Node's base64url encoding has none.
const base64UrlPadded = bytes => bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_')
const newSecret = () => base64UrlPadded(randomBytes(32))

// Seals a payload the way the webhook docs describe: AES-256-GCM keyed with the decoded secret,
// IV | ciphertext | tag in Base64 URL, signed with HMAC-SHA256 keyed with the secret string.
function seal(payload, secret) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'base64url'), iv)
  const data = Buffer.concat([iv, cipher.update(JSON.stringify(payload)), cipher.final(), cipher.getAuthTag()])
  const sealed = base64UrlPadded(data)
  return { sealed, signature: createHmac('sha256', secret).update(sealed).digest('hex') }
}

const secrets = {}
let calls
let customers

const nowArray = () => {
  const d = new Date()
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]
}

const order = (fields = {}) => ({
  orderId: 41,
  quoteNumber: '17',
  orderNumber: '9',
  customerOrganisationId: 5,
  customerOrganisationName: 'Example Organisation',
  createdDate: nowArray(),
  kanbanColumnName: null,
  actorType: 'CUSTOMER',
  ...fields
})

const comment = (fields = {}) => ({
  id: 'a1b2',
  threadId: 3,
  orderId: 41,
  customerOrganisationId: 5,
  actorType: 'MANUFACTURER',
  message: 'Hello',
  manufacturerUser: { email: 'team@example.com', firstName: 'Sam', lastName: null },
  createdAt: nowArray(),
  ...fields
})

async function post(event, payload, { secret = secrets[event], signature } = {}) {
  const sealed = seal(payload, secret ?? newSecret())
  const request = new Request(`http://localhost/api/phasio/webhooks/${event}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Phasio-Signature': signature ?? sealed.signature },
    body: JSON.stringify({ payload: sealed.sealed })
  })
  return POST(request, { params: Promise.resolve({ event }) })
}

async function runScheduled() {
  const tasks = scheduled
  scheduled = []
  for (const task of tasks) await task()
}

const sentEmails = () => calls.filter(c => c.url === 'https://api.resend.com/emails').map(c => ({ ...JSON.parse(c.init.body), key: c.init.headers['Idempotency-Key'] }))

beforeEach(() => {
  scheduled = []
  calls = []
  customers = [
    { customerId: 1, email: 'buyer@example.com', notificationPreference: 'EMAIL' },
    { customerId: 2, email: 'quiet@example.com', notificationPreference: 'NONE' },
    { customerId: 3, email: 'colleague@example.com', notificationPreference: 'EMAIL' }
  ]
  for (const event of ['order-created', 'quote-converted', 'order-updated', 'manufacturer-commented']) {
    secrets[event] = newSecret()
    process.env[`PHASIO_WEBHOOK_SECRET_${event.toUpperCase().replaceAll('-', '_')}`] = secrets[event]
  }
  Object.assign(process.env, {
    MANUFACTURER_API: 'https://m-api.example.test/',
    MANUFACTURER_API_KEY: 'phasio_test_key',
    RESEND_API_KEY: 're_test_key',
    NOTIFICATIONS_FROM: 'Your Store <orders@example.com>',
    STOREFRONT_URL: 'https://shop.example.test'
  })
  globalThis.fetch = mock(async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url).endsWith('/api/manufacturer/v1/order/41')) return Response.json({ id: 41, isSilent: false, subscribedCustomerIds: [1, 2] })
    if (String(url).endsWith('/api/manufacturer/v1/customer/organisation/5')) return Response.json(customers)
    if (String(url) === 'https://api.resend.com/emails') return Response.json({ id: 'email-id' })
    return new Response(null, { status: 404 })
  })
})

afterEach(() => {
  for (const key of Object.keys(process.env)) if (key.startsWith('PHASIO_WEBHOOK_SECRET_')) delete process.env[key]
})

describe('a delivery that Phasio did not sign for this URL', () => {
  test.each([
    ['a wrong signature', () => post('order-created', order(), { signature: 'ab'.repeat(32) })],
    ['another secret', () => post('order-created', order(), { secret: newSecret() })],
    ["another event's secret", () => post('quote-converted', order(), { secret: secrets['order-created'] })]
  ])('%s gives 401 and makes no outbound call', async (_name, send) => {
    const res = await send()
    expect(res.status).toBe(401)
    expect(scheduled).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })
})

describe('an event the storefront does not handle', () => {
  test('an unknown event gives 404', async () => {
    expect((await post('cart-created', order(), { secret: newSecret() })).status).toBe(404)
    expect(calls).toHaveLength(0)
  })

  test('an event without its secret gives 404', async () => {
    const secret = secrets['order-updated']
    delete process.env.PHASIO_WEBHOOK_SECRET_ORDER_UPDATED
    expect((await post('order-updated', order(), { secret })).status).toBe(404)
    expect(calls).toHaveLength(0)
  })

  test('a signed delivery while a setting is missing gives 503 and sends nothing', async () => {
    delete process.env.RESEND_API_KEY
    expect((await post('order-created', order())).status).toBe(503)
    expect(scheduled).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })
})

describe('a signed delivery', () => {
  test('a new order is decrypted and emailed to the subscribed contacts who chose email, with a storefront link', async () => {
    const res = await post('order-created', order())
    expect(res.status).toBe(202)
    expect(calls).toHaveLength(0)
    await runScheduled()

    const emails = sentEmails()
    expect(emails).toHaveLength(1)
    expect(emails[0]).toMatchObject({ from: 'Your Store <orders@example.com>', to: ['buyer@example.com'], subject: 'We received your order 9', key: 'order-created-41-buyer@example.com' })
    expect(emails[0].text).toContain('https://shop.example.test/orders/41')
    expect(calls.find(c => c.url.endsWith('/customer/organisation/5')).init.headers.Authorization).toBe('Bearer phasio_test_key')
  })

  test.each([
    ['a burst over the per-second limit is sent again with the same key', 'rate_limit_exceeded', 1, 2],
    ['a second rate limit is not retried', 'rate_limit_exceeded', 2, 2],
    ['a used-up quota is not retried', 'daily_quota_exceeded', 1, 1]
  ])('%s', async (_name, error, refusals, attempts) => {
    const fetchWithEmail = globalThis.fetch
    let refused = 0
    globalThis.fetch = mock(async (url, init) => {
      const response = await fetchWithEmail(url, init)
      if (String(url) !== 'https://api.resend.com/emails' || refused++ >= refusals) return response
      return Response.json({ name: error }, { status: 429, headers: { 'retry-after': '0.01' } })
    })
    await post('order-created', order())
    await runScheduled()
    expect(sentEmails().map(e => e.key)).toEqual(Array(attempts).fill('order-created-41-buyer@example.com'))
  })

  test('a quote request says so', async () => {
    await post('order-created', order({ orderNumber: null }))
    await runScheduled()
    expect(sentEmails()[0].subject).toBe('We received your quote request 17')
  })

  test('an Internal Only order sends nothing', async () => {
    const fetchWithCustomers = globalThis.fetch
    globalThis.fetch = mock(async (url, init) =>
      String(url).endsWith('/api/manufacturer/v1/order/41') ? Response.json({ id: 41, isSilent: true }) : fetchWithCustomers(url, init)
    )
    await post('quote-converted', order())
    await runScheduled()
    expect(sentEmails()).toHaveLength(0)
    expect(calls.some(c => c.url.endsWith('/customer/organisation/5'))).toBe(false)
  })

  test('a team message on an Internal Only order sends nothing', async () => {
    const fetchWithCustomers = globalThis.fetch
    globalThis.fetch = mock(async (url, init) =>
      String(url).endsWith('/api/manufacturer/v1/order/41') ? Response.json({ id: 41, isSilent: true }) : fetchWithCustomers(url, init)
    )
    await post('manufacturer-commented', comment())
    await runScheduled()
    expect(sentEmails()).toHaveLength(0)
  })

  test('a quote the team opens from an old draft still emails the customer', async () => {
    await post('order-created', order({ orderNumber: null, actorType: 'MANUFACTURER', createdDate: [2020, 1, 1, 0, 0] }))
    await runScheduled()
    expect(sentEmails()).toHaveLength(1)
  })

  test('a new order older than the replay window sends nothing', async () => {
    const res = await post('order-created', order({ createdDate: [2020, 1, 1, 0, 0] }))
    expect(await res.json()).toEqual({ email: false })
    expect(scheduled).toHaveLength(0)
  })

  test('an order update emails only for a column listed in STATUS_EMAILS, keyed by the column', async () => {
    expect(await (await post('order-updated', order({ kanbanColumnName: 'Quality check' }))).json()).toEqual({ email: false })
    await post('order-updated', order({ kanbanColumnName: 'Shipped' }))
    await runScheduled()
    expect(sentEmails()).toMatchObject([{ subject: 'Your order 9 has shipped', key: 'order-updated-41-Shipped-buyer@example.com' }])
  })

  test("a customer's own comment sends nothing", async () => {
    const res = await post('manufacturer-commented', comment({ actorType: 'CUSTOMER' }))
    expect(res.status).toBe(200)
    expect(scheduled).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })

  test("the team's message is escaped in the HTML and kept as written in the text", async () => {
    const message = '<img src=x onerror="alert(1)"> & "quotes"'
    await post('manufacturer-commented', comment({ message }))
    await runScheduled()
    const [email] = sentEmails()
    expect(email.subject).toBe('New message about your order')
    expect(email.html).toContain('Sam from Your Store sent you a message')
    expect(email.html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &quot;quotes&quot;')
    expect(email.html).not.toContain('<img')
    expect(email.text).toContain(message)
  })
})
