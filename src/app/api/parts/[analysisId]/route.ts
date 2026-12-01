import { NextResponse } from 'next/server'
import { basketAccess, defaultConfiguration, readBasket, toCartItem, writeBasket } from '@/lib/basket'
import {
  ApiError,
  addCartItem,
  createCart,
  getAnalysisResult,
  getAnalysisStatus,
  getLeadTimes,
  getProcesses
} from '@/lib/customer-api'
import { lineKey, type BasketLine } from '@/lib/lines'
import { getSession } from '@/lib/session'

/**
 * The browser polls this route after an upload.
 * When the analysis is complete, the route adds the part to the Phasio cart. Then it answers
 * { status: 'ready', cartId, line }. The browser keeps the line (src/lib/browser-cart.ts), because
 * a guest cannot read the cart back. The server keeps no copy.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ analysisId: string }> }) {
  const { analysisId } = await params
  const session = await getSession()
  if (!session) return NextResponse.json({ status: 'failed' }, { status: 401 })
  const basket = await readBasket()
  if (basketAccess(basket, session) !== 'ready') {
    return NextResponse.json({ status: 'failed', message: 'This part could not be added to your basket. Refresh the page to continue.' }, { status: 409 })
  }

  const status = await getAnalysisStatus(session.token, analysisId)
  if (status === 'ANALYSIS_FAILED' || status === 'DESIGN_DOES_NOT_EXIST') return NextResponse.json({ status: 'failed' })
  // ANALYSIS_COMPLETED is not the end: wait for RESULT_READY.
  if (status !== 'RESULT_READY') return NextResponse.json({ status: 'pending' })

  const [processes, leadTimes] = await Promise.all([getProcesses(), getLeadTimes()])
  const configuration = defaultConfiguration(processes, leadTimes)
  if (!configuration) return NextResponse.json({ status: 'failed', message: 'No processes are available right now. Please try again later.' })

  // Read the result only after finding a usable configuration; it can be fetched once.
  const part = await getAnalysisResult(session.token, analysisId)

  const cartId = basket.cartId ?? (await createCart(session.token)).cartId

  const fields = {
    partRevisionId: part.partRevisionId,
    name: part.fileName,
    quantity: 1,
    ...configuration
  }
  let item
  try {
    item = await addCartItem(session.token, cartId, toCartItem(fields))
  } catch (error) {
    if (!basket.claimed && basket.cartId && error instanceof ApiError && (error.status === 403 || error.code === 'CART_NOT_FOUND')) {
      await writeBasket({ ...basket, guestAccessInvalid: true })
      return NextResponse.json({ status: 'failed', message: 'This guest basket can no longer be used. Start a new basket and upload your parts again.' }, { status: 409 })
    }
    throw error
  }
  const owner = session.customer ? String(session.customer.organisationId) : session.subject

  // The cookie keeps only the cart facts. It changes only for a new cart or an unknown owner.
  if (!basket.cartId) {
    await writeBasket({
      cartId,
      // A cart that a customer creates belongs to the customer from the start.
      claimed: Boolean(session.customer),
      owner
    })
  } else if (!basket.owner) {
    await writeBasket({ ...basket, owner })
  }

  const line: BasketLine = {
    ...fields,
    key: lineKey(item.id),
    itemId: item.id,
    size: [part.width, part.height, part.length]
  }
  return NextResponse.json({ status: 'ready', cartId, line })
}
