import 'server-only'
import { cookies } from 'next/headers'
import { ApiError, getCart } from './customer-api'
import { availableProcesses, availableSelection, lineKey, parseLines, type BasketLine } from './lines'
import type { CartItem, CreateOrder, CreateShipping, LeadTime, Process } from './types'
import type { Session } from './session'

export { availableProcesses, availableSelection, type BasketLine }

/**
 * The basket: which Phasio cart this browser uses, and who owns it.
 *
 * The cookie keeps only the cart ID and the owner facts, so its size does not change with the
 * number of parts. The lines are in the Phasio cart:
 * - A signed-in customer: the server reads them from the cart (`GET /cart/{cartId}`).
 * - A guest cannot read a cart. The browser keeps the guest's lines (src/lib/browser-cart.ts) and
 *   sends them with each request that needs them. Phasio checks the prices and the part owner.
 * Do not put the lines in a cookie. A cookie holds only about 4 KB, and the browser drops a larger
 * cookie without an error. Then the basket and the Phasio cart no longer agree.
 */

const CART_COOKIE = 'sf_cart'
/** The cookie of the earlier version, which also kept the lines. It is deleted on the next write. */
const OLD_BASKET_COOKIE = 'sf_basket'

export type Basket = {
  cartId: string | null
  /** True when the cart belongs to a customer. False when it belongs to a guest. */
  claimed: boolean
  /** The organisation ID once claimed, the guest token subject before. */
  owner: string | null
  /** The API refused this guest's cart, or a claim found no usable guest. */
  guestAccessInvalid?: boolean
}

const emptyBasket: Basket = { cartId: null, claimed: false, owner: null }

export async function readBasket(): Promise<Basket> {
  const raw = (await cookies()).get(CART_COOKIE)?.value
  if (!raw) return emptyBasket
  try {
    const value = JSON.parse(raw) as Partial<Basket>
    if (typeof value.cartId !== 'string') return emptyBasket
    return {
      cartId: value.cartId,
      claimed: value.claimed === true,
      owner: typeof value.owner === 'string' ? value.owner : null,
      ...(value.guestAccessInvalid ? { guestAccessInvalid: true } : {})
    }
  } catch {
    return emptyBasket
  }
}

/** Call only from a Server Action or a Route Handler. */
export async function writeBasket(basket: Basket): Promise<void> {
  const jar = await cookies()
  const value: Basket = { cartId: basket.cartId, claimed: basket.claimed, owner: basket.owner, ...(basket.guestAccessInvalid ? { guestAccessInvalid: true } : {}) }
  jar.set(CART_COOKIE, JSON.stringify(value), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 7
  })
  if (jar.get(OLD_BASKET_COOKIE)) jar.delete(OLD_BASKET_COOKIE)
}

export async function clearBasket(): Promise<void> {
  const jar = await cookies()
  jar.delete(CART_COOKIE)
  if (jar.get(OLD_BASKET_COOKIE)) jar.delete(OLD_BASKET_COOKIE)
}

export type BasketAccess = 'ready' | 'guest-expired' | 'customer-sign-in' | 'different-customer'

export function basketAccess(basket: Basket, session: Session | null): BasketAccess {
  if (!basket.cartId) return 'ready'
  if (basket.claimed) {
    if (!session?.customer) return 'customer-sign-in'
    return basket.owner && basket.owner !== String(session.customer.organisationId) ? 'different-customer' : 'ready'
  }
  if (!session || session.customer || basket.guestAccessInvalid || (basket.owner && basket.owner !== session.subject)) return 'guest-expired'
  return 'ready'
}

/** The lines that the browser sent. They count only when they are for the cart of this basket. */
export function browserLines(basket: Basket, cartId: unknown, lines: unknown): BasketLine[] {
  return basket.cartId && cartId === basket.cartId ? parseLines(lines) : []
}

/** A cart item as a line. The size comes from the browser's copy of the line, when there is one. */
function fromCartItem(item: CartItem & { id?: number }, known: BasketLine[]): BasketLine | null {
  if (!item.id) return null
  const copy = known.find(l => l.itemId === item.id)
  return {
    key: lineKey(item.id),
    itemId: item.id,
    partRevisionId: item.partRevisionId,
    name: item.name ?? copy?.name ?? 'Part',
    size: copy?.size ?? null,
    quantity: item.quantity,
    processPricesId: item.processPricesId,
    materialId: item.materialId,
    leadTimeId: item.leadTimeId
  }
}

/**
 * The lines of the basket.
 * - A customer: the items of the Phasio cart. `known` (lines from the browser) only gives the sizes.
 * - A guest: the lines from the browser (`known`).
 * Returns 'gone' when the cart does not exist anymore or is not open (for example, after an order).
 */
export async function basketLines(basket: Basket, session: Session | null, known: BasketLine[]): Promise<BasketLine[] | 'gone'> {
  if (!basket.cartId) return []
  if (!session?.customer || !basket.claimed) return known
  try {
    const cart = await getCart(session.token, basket.cartId)
    if (cart.status !== 'OPEN') return 'gone'
    return cart.items.map(item => fromCartItem(item, known)).filter((l): l is BasketLine => l !== null)
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.code === 'CART_NOT_FOUND')) return 'gone'
    throw error
  }
}

/** The configuration that a new part gets: the defaults of the store. */
export function defaultConfiguration(processes: Process[], leadTimes: LeadTime[]) {
  const selection = availableSelection(processes, '', -1)
  if (!selection) return null
  const leadTime = leadTimes.find(l => l.isDefault) ?? leadTimes[0]
  return { processPricesId: selection.process.id, materialId: selection.material.id, leadTimeId: leadTime?.id ?? null }
}

/** The cart item for a line. This example uses millimetres and no optional options. */
export const toCartItem = (line: Omit<BasketLine, 'key' | 'itemId' | 'size'>): CartItem => ({
  partRevisionId: line.partRevisionId,
  name: line.name,
  quantity: line.quantity,
  units: 'MILLIMETERS',
  processPricesId: line.processPricesId,
  materialId: line.materialId,
  colorId: null,
  infillId: null,
  precisionPricesId: null,
  leadTimeId: line.leadTimeId,
  postProcessingIds: []
})

/** The body for `POST /pre-order` and `POST /order`. */
export function toCreateOrder(
  lines: BasketLine[],
  currency: string,
  checkout: { shipping: CreateShipping | null; billingAddressId: number | null } = { shipping: null, billingAddressId: null }
): CreateOrder {
  return {
    currency,
    requisitions: Object.fromEntries(
      lines.map((line, sequence) => [
        line.key,
        {
          sequence,
          partRevisionId: line.partRevisionId,
          units: 'MILLIMETERS' as const,
          quantity: line.quantity,
          processPricesId: line.processPricesId,
          materialId: line.materialId,
          infillId: null,
          // Note: this field is `precisionPricesId` in a cart item.
          precisionId: null,
          colorId: null,
          leadTimeId: line.leadTimeId,
          postProcessingIds: [],
          comments: [],
          name: line.name
        }
      ])
    ),
    shipping: checkout.shipping,
    shippingId: null,
    billingAddressId: checkout.billingAddressId,
    discountId: null,
    operatorNote: null,
    affiliate: null,
    cartId: null
  }
}
