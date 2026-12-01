import { NextResponse } from 'next/server'
import { availableSelection, basketAccess, basketLines, browserLines, clearBasket, readBasket, toCreateOrder, type BasketLine } from '@/lib/basket'
import { getPrice, getProcesses, getStore } from '@/lib/customer-api'
import { getSession } from '@/lib/session'
import type { PreOrder } from '@/lib/types'

export type QuoteAnswer = {
  /** The cart that the lines belong to. The browser keeps its copy for this cart only. */
  cartId: string | null
  lines: BasketLine[]
  price: PreOrder | null
  /** True when the lines could have a price, but the API did not answer. */
  priceFailed: boolean
}

/**
 * The lines and the prices of the quote page.
 * The browser sends its copy of the lines: `{ cartId, lines }`.
 * - A customer: the lines come from the Phasio cart. The browser's copy only gives the part sizes.
 * - A guest: the lines come from the browser. Phasio checks the prices and that the parts belong to the guest.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { cartId?: unknown; lines?: unknown } | null
  const [store, processes, basket, session] = await Promise.all([getStore(), getProcesses(), readBasket(), getSession()])
  const access = basketAccess(basket, session)
  const known = browserLines(basket, body?.cartId, body?.lines)

  const empty = (cartId: string | null, lines: BasketLine[] = []): QuoteAnswer => ({ cartId, lines, price: null, priceFailed: false })
  if (access === 'different-customer') return NextResponse.json(empty(basket.cartId))
  // The page shows the saved lines with no price until the customer signs in again or starts a new basket.
  if (access !== 'ready' || !session) return NextResponse.json(empty(basket.cartId, known))

  const lines = await basketLines(basket, session, known)
  if (lines === 'gone') {
    // The cart is ordered or deleted. The next upload starts a new cart.
    await clearBasket()
    return NextResponse.json(empty(null))
  }

  const requiresSignIn = store.loginStage === 'BEFORE_PRICE' && !session.customer
  const stale = lines.some(l => availableSelection(processes, l.processPricesId, l.materialId)?.changed ?? true)
  if (requiresSignIn || stale || lines.length === 0) return NextResponse.json(empty(basket.cartId, lines))

  const price = await getPrice(session.token, toCreateOrder(lines, store.currency)).catch(() => null)
  return NextResponse.json({ cartId: basket.cartId, lines, price, priceFailed: !price } satisfies QuoteAnswer)
}
