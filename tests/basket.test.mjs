import { describe, expect, mock, test } from 'bun:test'

const cookieValues = new Map()
process.env.AUTH_SERVER = 'https://auth.example'

mock.module('server-only', () => ({}))
mock.module('next/headers', () => ({
  cookies: async () => ({ get: name => ({ value: cookieValues.get(name) }), set: (name, value) => cookieValues.set(name, value), delete: name => cookieValues.delete(name) })
}))
process.env.STORE_NAME = 'store'
process.env.API_BASE = 'https://api.example'
// The real Customer API client, with a stub for the network. `cart` is the answer of GET /cart/{id}.
let cart = null
globalThis.fetch = async url => {
  if (!String(url).includes('/cart/')) throw new Error(`Unexpected request: ${url}`)
  if (typeof cart === 'number') return new Response(cart === 404 ? '{"error":"CART_NOT_FOUND"}' : '', { status: cart })
  return Response.json(cart)
}
mock.module('jose', () => ({
  createRemoteJWKSet: () => ({}),
  jwtVerify: async token => {
    if (token === 'guest-expired') throw new Error('expired')
    if (token === 'guest-last-minute') return { payload: { scope: 'ANONYMOUS', sub: 'guest-1', exp: Date.now() / 1000 + 30 } }
    if (token === 'guest-other') return { payload: { scope: 'ANONYMOUS', sub: 'guest-2', exp: Date.now() / 1000 + 3600 } }
    throw new Error('invalid')
  }
}))

const { getGuestSession } = await import('../src/lib/session.ts')
const { availableProcesses, availableSelection, basketAccess, basketLines, browserLines, readBasket, writeBasket } = await import('../src/lib/basket.ts')
const { lineKey, parseLines } = await import('../src/lib/lines.ts')

const guest = { token: 'guest-last-minute', subject: 'guest-1', customer: null }
const customer = { token: 'customer', subject: 'customer-1', customer: { customerId: 1, organisationId: 8 } }
const guestBasket = { cartId: 'cart-1', claimed: false, owner: 'guest-1' }
const claimedBasket = { ...guestBasket, claimed: true, owner: '8' }
const processes = [
  { id: 'empty', isDefault: true, materials: [] },
  { id: 'available', isDefault: false, materials: [{ id: 3, isDefault: true }, { id: 4, isDefault: false }] }
]

describe('basket access', () => {
  test('a verified guest token remains usable in its final minute', async () => {
    cookieValues.set('sf_guest', 'guest-last-minute')
    expect(await getGuestSession()).toEqual({ token: 'guest-last-minute', subject: 'guest-1', customer: null })
    expect(basketAccess(guestBasket, guest)).toBe('ready')
  })

  test('an expired or replacement guest cannot use an old cart', async () => {
    cookieValues.set('sf_guest', 'guest-expired')
    expect(await getGuestSession()).toBeNull()
    expect(basketAccess(guestBasket, null)).toBe('guest-expired')
    expect(basketAccess(guestBasket, { ...guest, subject: 'guest-2' })).toBe('guest-expired')
    expect(basketAccess({ ...guestBasket, owner: null }, guest)).toBe('ready')
    expect(basketAccess({ ...guestBasket, owner: null, guestAccessInvalid: true }, guest)).toBe('guest-expired')
  })

  test('a claimed cart awaits sign-in and accepts the owning organisation', () => {
    expect(basketAccess(claimedBasket, guest)).toBe('customer-sign-in')
    expect(basketAccess(claimedBasket, null)).toBe('customer-sign-in')
    expect(basketAccess(claimedBasket, customer)).toBe('ready')
    expect(basketAccess(claimedBasket, { ...customer, customer: { customerId: 2, organisationId: 8 } })).toBe('ready')
    expect(basketAccess(claimedBasket, { ...customer, customer: { customerId: 3, organisationId: 9 } })).toBe('different-customer')
  })
})

describe('selection fallback', () => {
  test('excludes processes with no materials and chooses a valid default', () => {
    expect(availableProcesses(processes).map(process => process.id)).toEqual(['available'])
    expect(availableSelection(processes, 'empty', 0)).toMatchObject({ process: { id: 'available' }, material: { id: 3 }, changed: true })
  })

  test('repairs a stale material and leaves a valid selection alone', () => {
    expect(availableSelection(processes, 'available', 99)).toMatchObject({ material: { id: 3 }, changed: true })
    expect(availableSelection(processes, 'available', 4)).toMatchObject({ material: { id: 4 }, changed: false })
    expect(availableSelection(processes.slice(0, 1), 'empty', 0)).toBeNull()
  })
})

const browserLine = { itemId: 12, partRevisionId: 'rev-1', name: 'bracket.stl', size: [10, 20, 30], quantity: 2, processPricesId: 'sls', materialId: 3, leadTimeId: 'std' }

describe('cart cookie', () => {
  test('keeps only the cart facts, never the lines, and deletes the old basket cookie', async () => {
    cookieValues.set('sf_basket', 'x'.repeat(5000))
    await writeBasket({ ...guestBasket, lines: [browserLine] })
    expect(cookieValues.has('sf_basket')).toBe(false)
    const value = cookieValues.get('sf_cart')
    expect(JSON.parse(value)).toEqual({ cartId: 'cart-1', claimed: false, owner: 'guest-1' })
    expect(await readBasket()).toEqual(guestBasket)
  })

  test('a cookie that is not valid gives an empty basket', async () => {
    cookieValues.set('sf_cart', '{"lines":[]}')
    expect(await readBasket()).toEqual({ cartId: null, claimed: false, owner: null })
  })
})

describe('basket lines', () => {
  test('the browser lines count only for the cart of the basket, and only in a valid shape', () => {
    expect(browserLines(guestBasket, 'other-cart', [browserLine])).toEqual([])
    const [line] = browserLines(guestBasket, 'cart-1', [browserLine, { ...browserLine, itemId: 'x' }, null, { ...browserLine }])
    expect(browserLines(guestBasket, 'cart-1', [browserLine])).toHaveLength(1)
    expect(line).toEqual({ ...browserLine, key: lineKey(12) })
    expect(parseLines([{ ...browserLine, quantity: 1e9, size: [1, 2], name: '' }])[0]).toMatchObject({ quantity: 10000, size: null, name: 'Part' })
    expect(parseLines('not a list')).toEqual([])
  })

  test('the line key is a stable UUID made from the item ID', () => {
    expect(lineKey(255)).toBe('00000000-0000-4000-8000-0000000000ff')
    expect(lineKey(255)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  })

  test('a guest uses the lines from the browser', async () => {
    const known = parseLines([browserLine])
    expect(await basketLines(guestBasket, guest, known)).toBe(known)
  })

  test('a customer uses the Phasio cart; the browser only gives the sizes', async () => {
    cart = {
      cartId: 'cart-1',
      status: 'OPEN',
      items: [
        { id: 12, partRevisionId: 'rev-1', name: 'bracket.stl', quantity: 4, processPricesId: 'sls', materialId: 3, leadTimeId: 'std' },
        { id: 13, partRevisionId: 'rev-2', name: null, quantity: 1, processPricesId: 'sls', materialId: 3, leadTimeId: null }
      ]
    }
    const result = await basketLines(claimedBasket, customer, parseLines([{ ...browserLine, quantity: 1 }]))
    expect(result).toEqual([
      { key: lineKey(12), itemId: 12, partRevisionId: 'rev-1', name: 'bracket.stl', size: [10, 20, 30], quantity: 4, processPricesId: 'sls', materialId: 3, leadTimeId: 'std' },
      { key: lineKey(13), itemId: 13, partRevisionId: 'rev-2', name: 'Part', size: null, quantity: 1, processPricesId: 'sls', materialId: 3, leadTimeId: null }
    ])
  })

  test('an ordered or missing cart is gone', async () => {
    cart = { cartId: 'cart-1', status: 'CONVERTED', items: [] }
    expect(await basketLines(claimedBasket, customer, [])).toBe('gone')
    cart = 404
    expect(await basketLines(claimedBasket, customer, [])).toBe('gone')
    cart = 500
    await expect(basketLines(claimedBasket, customer, [])).rejects.toThrow()
  })
})
