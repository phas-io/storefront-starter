'use server'

import { redirect } from 'next/navigation'
import * as authApi from '@/lib/auth-api'
import {
  availableSelection,
  basketAccess,
  basketLines,
  browserLines,
  clearBasket,
  readBasket,
  toCartItem,
  toCreateOrder,
  writeBasket,
  type BasketLine
} from '@/lib/basket'
import * as api from '@/lib/customer-api'
import { safeRedirectPath } from '@/lib/safe-redirect'
import {
  clearGuestSession,
  customerFromToken,
  endCustomerSession,
  getCustomerSession,
  getGuestSession,
  getSession,
  startCustomerSession
} from '@/lib/session'
import { toShipping } from '@/lib/shipping'

const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim()

const query = (values: Record<string, string>) => new URLSearchParams(values).toString()

// ---------------------------------------------------------------- Sign-in

/** Step 1: find the factors for this customer, and send a code if one is necessary. */
export async function startSignIn(form: FormData) {
  const email = text(form, 'email').toLowerCase()
  const next = safeRedirectPath(text(form, 'next'))

  const preAuth = await authApi.preAuthenticate(email)
  if (!preAuth.ok) {
    // 404: there is no account. Offer sign-up.
    if (preAuth.status === 404) redirect(`/sign-up?${query({ email, next })}`)
    redirect(`/login?${query({ error: preAuth.status === 429 ? 'rate' : 'failed', next })}`)
  }

  const factors = preAuth.data.result
  if (factors.includes('OTP')) {
    const sent = await authApi.sendSignInCode(email)
    if (!sent.ok) redirect(`/login?${query({ error: sent.status === 429 ? 'rate' : 'failed', next })}`)
  }
  redirect(`/login?${query({ email, factors: factors.join(','), next })}`)
}

/** Step 2: sign in with the password, the code, or the two together. */
export async function completeSignIn(form: FormData) {
  const email = text(form, 'email').toLowerCase()
  const factors = text(form, 'factors')
  const next = safeRedirectPath(text(form, 'next'))
  const password = String(form.get('password') ?? '') || undefined
  const otp = text(form, 'otp') || undefined

  const result = await authApi.signIn(email, { password, otp })
  if (!result.ok) {
    const error = result.status === 429 ? 'rate' : result.status === 401 ? 'credentials' : 'failed'
    redirect(`/login?${query({ email, factors, next, error })}`)
  }
  // The customer exists, but the manufacturer must approve the account first.
  if (!authApi.isToken(result.data)) redirect('/login?notice=approval')

  await claimGuestCart(result.data.access_token)
  await startCustomerSession(result.data)
  redirect(next)
}

// ---------------------------------------------------------------- Sign-up

/** Step 1: send a code to the email address. */
export async function startSignUp(form: FormData) {
  const email = text(form, 'email').toLowerCase()
  const next = safeRedirectPath(text(form, 'next'))

  const sent = await authApi.sendSignUpCode(email)
  if (!sent.ok) {
    // 409: the customer exists. Go to sign-in.
    if (sent.status === 409) redirect(`/login?${query({ notice: 'exists', next })}`)
    redirect(`/sign-up?${query({ email, next, error: sent.status === 429 ? 'rate' : 'failed' })}`)
  }
  redirect(`/sign-up?${query({ email, next, step: 'code' })}`)
}

/** Step 2: create the customer with the code. Sign-up does not accept a password. */
export async function completeSignUp(form: FormData) {
  const email = text(form, 'email').toLowerCase()
  const next = safeRedirectPath(text(form, 'next'))

  const result = await authApi.signUp({
    email,
    otp: text(form, 'otp'),
    firstName: text(form, 'firstName'),
    lastName: text(form, 'lastName'),
    companyName: text(form, 'companyName') || undefined
  })
  if (!result.ok) {
    let error = 'failed'
    if (result.status === 401) error = 'code'
    if (result.status === 429) error = 'rate'
    // The code is used up in this case. The customer must request a new one.
    if (result.code === 'CUSTOMER_ORGANISATION_DUPLICATE_NAME') error = 'company'
    redirect(`/sign-up?${query({ email, next, error, ...(error === 'code' ? { step: 'code' } : {}) })}`)
  }
  if (!authApi.isToken(result.data)) redirect('/login?notice=approval')

  await claimGuestCart(result.data.access_token)
  await startCustomerSession(result.data)
  redirect(next)
}

export async function signOut() {
  // There is no sign-out endpoint. Delete this storefront's copy of the token.
  await endCustomerSession()
  await clearBasket()
  redirect('/')
}

export async function resetBasket() {
  await clearBasket()
  redirect('/')
}

/** Moves the parts and the cart of the guest to the customer who signed in. */
async function claimGuestCart(customerToken: string) {
  const basket = await readBasket()
  if (basket.cartId && !basket.claimed) {
    const guest = await getGuestSession()
    if (guest && !basket.guestAccessInvalid && (!basket.owner || basket.owner === guest.subject)) {
      try {
        await api.claimCart(customerToken, basket.cartId, guest.token)
        const customer = await customerFromToken(customerToken)
        await writeBasket({ ...basket, claimed: true, owner: String(customer.organisationId) })
      } catch (error) {
        if (!(error instanceof api.ApiError) || (error.status !== 403 && error.status !== 404) || (error.code && error.code !== 'CART_NOT_FOUND')) throw error
        await writeBasket({ ...basket, guestAccessInvalid: true })
      }
    } else {
      await writeBasket({ ...basket, guestAccessInvalid: true })
    }
  }
  await clearGuestSession()
}

// ---------------------------------------------------------------- Basket

type LineUpdate = { result: 'ok'; line: BasketLine } | { result: 'reset' | 'selection-unavailable' | 'update' }

/** The JSON of one line from the browser, as a list for `browserLines`. */
const linesFrom = (form: FormData) => {
  try {
    return [JSON.parse(text(form, 'line'))]
  } catch {
    return []
  }
}

/**
 * Finds the line that the form is about: in the Phasio cart for a customer, in the browser's line
 * for a guest. Returns null when the basket cannot be used.
 */
async function findLine(form: FormData) {
  const basket = await readBasket()
  const session = await getSession()
  if (!basket.cartId || !session || basketAccess(basket, session) !== 'ready') return null
  const lines = await basketLines(basket, session, browserLines(basket, text(form, 'cartId'), linesFrom(form)))
  if (lines === 'gone') {
    await clearBasket()
    return null
  }
  const line = lines.find(l => l.itemId === Number(text(form, 'itemId')))
  return line ? { basket, session, cartId: basket.cartId, line } : null
}

/** Saves a new configuration for one line. Returns a result code; the caller decides how to show it. */
async function applyLineUpdate(form: FormData): Promise<LineUpdate> {
  const found = await findLine(form)
  if (!found) return { result: 'reset' }
  const { basket, session, cartId, line } = found

  const processes = await api.getProcesses()
  const submittedProcess = text(form, 'processPricesId')
  const renderedProcess = text(form, 'renderedProcessPricesId')
  const submittedMaterial = Number(text(form, 'materialId'))
  const selection = availableSelection(processes, submittedProcess, submittedMaterial)
  if (!selection) return { result: 'reset' }
  // A process switch keeps a shared material or takes the new default; any other fallback means the option vanished.
  if (selection.process.id !== submittedProcess || (selection.material.id !== submittedMaterial && submittedProcess === renderedProcess)) {
    return { result: 'selection-unavailable' }
  }

  const updated: BasketLine = {
    ...line,
    quantity: Math.min(10000, Math.max(1, Math.floor(Number(text(form, 'quantity')) || 1))),
    processPricesId: selection.process.id,
    materialId: selection.material.id,
    leadTimeId: text(form, 'leadTimeId') || line.leadTimeId
  }

  try {
    await api.updateCartItem(session.token, cartId, line.itemId, toCartItem(updated))
  } catch (error) {
    if (!basket.claimed && error instanceof api.ApiError && (error.status === 403 || error.code === 'CART_NOT_FOUND')) {
      await writeBasket({ ...basket, guestAccessInvalid: true })
      return { result: 'reset' }
    }
    return { result: 'update' }
  }
  return { result: 'ok', line: updated }
}

export type ConfigureState = { error: 'selection-unavailable' | 'update' | null; line?: BasketLine }

/**
 * Saves the configuration of one line. It returns the saved line, and the browser keeps it
 * (a guest's lines are only in the browser). Then the page gets a new price.
 */
export async function configureLine(_previous: ConfigureState, form: FormData): Promise<ConfigureState> {
  const update = await applyLineUpdate(form)
  if (update.result === 'reset') redirect('/')
  if (update.result === 'ok') return { error: null, line: update.line }
  return { error: update.result }
}

export type RemoveResult = { removed: true } | { removed: false; error: 'remove' }

/**
 * Removes a line from the Phasio cart. When the cart has no such item anymore (404), the line is
 * removed too: the browser then drops its copy, so the two lists agree again.
 */
export async function removeLine(form: FormData): Promise<RemoveResult> {
  const basket = await readBasket()
  const session = await getSession()
  const itemId = Number(text(form, 'itemId'))
  if (!basket.cartId || !Number.isSafeInteger(itemId) || itemId <= 0) return { removed: true }
  if (basketAccess(basket, session) !== 'ready' || !session) redirect('/')
  try {
    await api.removeCartItem(session.token, basket.cartId, itemId)
  } catch (error) {
    if (error instanceof api.ApiError && error.code === 'CART_ITEM_NOT_FOUND') return { removed: true }
    if (!basket.claimed && error instanceof api.ApiError && (error.status === 403 || error.code === 'CART_NOT_FOUND')) {
      await writeBasket({ ...basket, guestAccessInvalid: true })
      redirect('/')
    }
    if (error instanceof api.ApiError && error.status === 404) return { removed: true }
    return { removed: false, error: 'remove' }
  }
  return { removed: true }
}

// ---------------------------------------------------------------- Checkout

async function requireCustomer(next: string) {
  const session = await getCustomerSession()
  if (!session) redirect(`/login?${query({ next })}`)
  return session
}

export async function saveAddress(form: FormData) {
  const session = await requireCustomer('/checkout')
  const address = await api.createAddress(session.token, {
    name: text(form, 'name'),
    company: text(form, 'company'),
    street1: text(form, 'street1'),
    street2: text(form, 'street2'),
    city: text(form, 'city'),
    state: text(form, 'state'),
    zip: text(form, 'zip'),
    country: text(form, 'country'),
    jurisdictionIsoCode: text(form, 'jurisdictionIsoCode'),
    phone: text(form, 'phone'),
    email: text(form, 'email') || session.customer.email,
    residential: form.get('residential') === 'on',
    taxId: text(form, 'taxId') || null,
    isBillingAddress: true,
    isShippingAddress: true
  })
  redirect(`/checkout?${query({ address: String(address.addressId) })}`)
}

export async function placeOrder(form: FormData) {
  const session = await requireCustomer('/checkout')
  const basket = await readBasket()
  if (!basket.cartId || basketAccess(basket, session) !== 'ready') redirect('/')
  // The order is made from the Phasio cart, never from lines that the browser sends.
  const lines = await basketLines(basket, session, [])
  if (lines === 'gone') {
    await clearBasket()
    redirect('/')
  }
  if (lines.length === 0) redirect('/')

  const processes = await api.getProcesses()
  if (lines.some(line => availableSelection(processes, line.processPricesId, line.materialId)?.changed ?? true)) redirect('/')

  const addressId = Number(text(form, 'address'))
  const [store, methods] = await Promise.all([api.getStore(), api.getShippingMethods(session.token)])
  const shipping = toShipping(text(form, 'shipping'), methods, addressId)
  if (!addressId || !shipping) redirect('/checkout')

  const order = toCreateOrder(lines, store.currency, { shipping, billingAddressId: addressId })

  // The API calculates the price again when it creates the order. This call only
  // tells the storefront if the customer can pay now, or if a review is necessary.
  const { purchasability } = await api.getPrice(session.token, order)

  const created = await api.createOrder(session.token, {
    ...order,
    cartId: basket.cartId,
    // "CHECKOUT": the customer continues to payment now, so no "quote ready" notification is necessary.
    ...(purchasability.canBePurchased ? { intent: 'CHECKOUT' as const } : {})
  })

  await clearBasket()
  redirect(`/orders/${created.order.id}`)
}

// ---------------------------------------------------------------- Payment

export async function payByInvoice(form: FormData) {
  const orderId = Number(text(form, 'orderId'))
  const session = await requireCustomer(`/orders/${orderId}`)
  let failed = false
  try {
    await api.payByInvoice(session.token, orderId)
  } catch (error) {
    // A 400 status with an empty body: this method is not permitted for this order.
    if (!(error instanceof api.ApiError)) throw error
    failed = true
  }
  redirect(`/orders/${orderId}${failed ? '?error=payment' : ''}`)
}

export async function payByPurchaseOrder(form: FormData) {
  const orderId = Number(text(form, 'orderId'))
  const session = await requireCustomer(`/orders/${orderId}`)
  const file = form.get('file')
  let failed = false
  try {
    await api.payByPurchaseOrder(session.token, orderId, text(form, 'purchaseOrderNumber'), file instanceof File ? file : null)
  } catch (error) {
    if (!(error instanceof api.ApiError)) throw error
    failed = true
  }
  redirect(`/orders/${orderId}${failed ? '?error=payment' : ''}`)
}
