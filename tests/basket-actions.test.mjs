import { beforeEach, expect, mock, test } from 'bun:test'

let basket
let lines
let cleared
let claimed
let signedIn
let signedOut
let selection
let updated
let updateError
let removed
let removeError
let ordered

beforeEach(() => {
  basket = { cartId: 'legacy-cart', claimed: false, owner: null }
  lines = []
  cleared = 0
  claimed = 0
  signedIn = 0
  signedOut = 0
  selection = null
  updated = 0
  updateError = null
  removed = 0
  removeError = null
  ordered = null
})

mock.module('next/navigation', () => ({ redirect: path => { throw new Error(`redirect:${path}`) } }))
mock.module('@/lib/auth-api', () => ({
  signIn: async () => ({ ok: true, data: { access_token: 'customer-token', expires_in: 32400 } }),
  isToken: () => true
}))
mock.module('@/lib/basket', () => ({
  readBasket: async () => basket,
  clearBasket: async () => { cleared++ },
  writeBasket: async next => { basket = next },
  basketAccess: () => 'ready',
  // The real basketLines reads the Phasio cart for a customer, and takes the browser lines for a guest.
  basketLines: async (_basket, _session, known) => (lines === 'gone' ? 'gone' : known.length ? known : lines),
  browserLines: (_basket, _cartId, value) => value.filter(Boolean),
  availableSelection: () => selection,
  toCartItem: line => line,
  toCreateOrder: value => ({ lines: value })
}))
class ApiError extends Error {
  constructor(status, code = null) { super('Cart not found'); this.status = status; this.code = code }
}
mock.module('@/lib/customer-api', () => ({
  ApiError,
  claimCart: async () => { claimed++; throw new ApiError(404) },
  getProcesses: async () => [],
  getStore: async () => ({ currency: 'USD' }),
  getShippingMethods: async () => [],
  getPrice: async () => ({ purchasability: { canBePurchased: true } }),
  createOrder: async (_token, order) => { ordered = order; return { order: { id: 7 } } },
  updateCartItem: async () => { updated++; if (updateError) throw updateError },
  removeCartItem: async () => { removed++; if (removeError) throw removeError }
}))
mock.module('@/lib/session', () => ({
  getGuestSession: async () => ({ token: 'replacement-guest', subject: 'new-guest', customer: null }),
  customerFromToken: async () => ({ organisationId: 8 }),
  startCustomerSession: async () => { signedIn++ },
  endCustomerSession: async () => { signedOut++ },
  clearGuestSession: async () => {},
  getCustomerSession: async () => ({ token: 'customer-token', customer: { organisationId: 8, email: 'a@example.test' } }),
  getSession: async () => ({ token: 'guest-token', subject: 'guest-1', customer: null })
}))
mock.module('@/lib/shipping', () => ({ toShipping: () => ({ shippingMode: 'SELF_COLLECTION', shippingMethodId: 1 }) }))

const { completeSignIn, configureLine, placeOrder, removeLine, resetBasket, signOut } = await import('../src/app/actions.ts')

const redirectsToHome = async action => {
  await expect(action()).rejects.toThrow('redirect:/')
}

const guestLine = (values = {}) => ({ key: 'k-1', itemId: 1, processPricesId: 'empty', materialId: 99, ...values })

/** The form of the quote builder: the line goes with it, because a guest's lines are only in the browser. */
function lineForm(line, values = {}) {
  const form = new FormData()
  form.set('itemId', String(line.itemId))
  form.set('cartId', 'cart-1')
  form.set('line', JSON.stringify(line))
  for (const [name, value] of Object.entries(values)) form.set(name, value)
  return form
}

test('sign-in preserves an unowned legacy guest cart when the backend rejects its claim', async () => {
  const form = new FormData()
  form.set('email', 'shopper@example.test')
  await redirectsToHome(() => completeSignIn(form))
  expect(claimed).toBe(1)
  expect(cleared).toBe(0)
  expect(basket.guestAccessInvalid).toBe(true)
  expect(signedIn).toBe(1)
})

test('explicit sign-out clears the cart cookie', async () => {
  await redirectsToHome(signOut)
  expect(signedOut).toBe(1)
  expect(cleared).toBe(1)
})

test('start new basket clears the cart cookie even when it was claimed', async () => {
  basket = { ...basket, claimed: true, owner: '8' }
  await redirectsToHome(resetBasket)
  expect(cleared).toBe(1)
})

test('a submitted process that became unavailable cannot silently replace the line', async () => {
  basket = { cartId: 'cart-1', claimed: false, owner: 'guest-1' }
  selection = { process: { id: 'available' }, material: { id: 3 }, changed: true }
  const state = await configureLine({ error: null }, lineForm(guestLine(), { processPricesId: 'empty', materialId: '99' }))
  expect(state).toEqual({ error: 'selection-unavailable' })
  expect(updated).toBe(0)
})

test('a fallback material removed after rendering requires another confirmation', async () => {
  basket = { cartId: 'cart-1', claimed: false, owner: 'guest-1' }
  selection = { process: { id: 'available' }, material: { id: 4 }, changed: true }
  const state = await configureLine({ error: null }, lineForm(guestLine(), { renderedProcessPricesId: 'available', processPricesId: 'available', materialId: '3' }))
  expect(state.error).toBe('selection-unavailable')
  expect(updated).toBe(0)
})

test('a missing item does not invalidate the guest basket', async () => {
  basket = { cartId: 'cart-1', claimed: false, owner: 'guest-1' }
  selection = { process: { id: 'available' }, material: { id: 3 }, changed: false }
  updateError = new ApiError(404, 'CART_ITEM_NOT_FOUND')
  const state = await configureLine({ error: null }, lineForm(guestLine({ processPricesId: 'available', materialId: 3 }), { renderedProcessPricesId: 'available', processPricesId: 'available', materialId: '3' }))
  expect(state).toEqual({ error: 'update' })
  expect(updated).toBe(1)
  expect(basket.guestAccessInvalid).toBeUndefined()
})

test('a deliberate process switch saves the new default material and returns the saved line', async () => {
  basket = { cartId: 'cart-1', claimed: false, owner: 'guest-1' }
  selection = { process: { id: 'other' }, material: { id: 7 }, changed: true }
  const state = await configureLine({ error: null }, lineForm(guestLine({ processPricesId: 'available', materialId: 3 }), { renderedProcessPricesId: 'available', processPricesId: 'other', materialId: '3' }))
  expect(updated).toBe(1)
  expect(state.error).toBeNull()
  expect(state.line).toMatchObject({ itemId: 1, processPricesId: 'other', materialId: 7 })
})

test('an update with no available process returns home without an error notice', async () => {
  basket = { cartId: 'cart-1', claimed: false, owner: 'guest-1' }
  await expect(configureLine({ error: null }, lineForm(guestLine(), { renderedProcessPricesId: 'other', processPricesId: 'other', materialId: '7' }))).rejects.toThrow(/^redirect:\/$/)
  expect(updated).toBe(0)
})

test('an update for an item that is not in the basket returns home', async () => {
  basket = { cartId: 'cart-1', claimed: true, owner: '8' }
  const form = lineForm(guestLine())
  form.set('line', 'not json')
  await expect(configureLine({ error: null }, form)).rejects.toThrow(/^redirect:\/$/)
  expect(updated).toBe(0)
})

test('an ordered or deleted cart clears the cookie on update', async () => {
  basket = { cartId: 'cart-1', claimed: true, owner: '8' }
  lines = 'gone'
  const form = lineForm(guestLine())
  form.set('line', 'not json')
  await expect(configureLine({ error: null }, form)).rejects.toThrow(/^redirect:\/$/)
  expect(cleared).toBe(1)
})

test('remove succeeds when Phasio no longer has the item, so the two lists agree again', async () => {
  basket = { cartId: 'cart-1', claimed: false, owner: 'guest-1' }
  removeError = new ApiError(404, null)
  const form = new FormData()
  form.set('itemId', '1')
  expect(await removeLine(form)).toEqual({ removed: true })
  expect(removed).toBe(1)
  expect(basket.guestAccessInvalid).toBeUndefined()
})

test('remove reports other failures and keeps the line', async () => {
  basket = { cartId: 'cart-1', claimed: false, owner: 'guest-1' }
  removeError = new ApiError(500, null)
  const form = new FormData()
  form.set('itemId', '1')
  expect(await removeLine(form)).toEqual({ removed: false, error: 'remove' })
})

test('remove marks a refused guest cart as not usable', async () => {
  basket = { cartId: 'cart-1', claimed: false, owner: 'guest-1' }
  removeError = new ApiError(403, null)
  const form = new FormData()
  form.set('itemId', '1')
  await expect(removeLine(form)).rejects.toThrow(/^redirect:\/$/)
  expect(basket.guestAccessInvalid).toBe(true)
})

test('the order uses the lines of the Phasio cart, not lines from the browser', async () => {
  basket = { cartId: 'cart-1', claimed: true, owner: '8' }
  lines = [{ key: 'k-2', itemId: 2, processPricesId: 'p', materialId: 1 }]
  selection = { changed: false }
  const form = new FormData()
  form.set('address', '5')
  form.set('shipping', 'collect:1')
  form.set('line', JSON.stringify(guestLine()))
  await expect(placeOrder(form)).rejects.toThrow('redirect:/orders/7')
  expect(ordered.lines).toEqual(lines)
  expect(ordered.cartId).toBe('cart-1')
  expect(cleared).toBe(1)
})
