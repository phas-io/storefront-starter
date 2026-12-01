'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { configureLine, removeLine, resetBasket } from '@/app/actions'
import type { QuoteAnswer } from '@/app/api/quote/route'
import { Uploader } from '@/components/uploader'
import { onQuoteChanged, patchBrowserLine, readBrowserCart, writeBrowserCart } from '@/lib/browser-cart'
import { money } from '@/lib/format'
import { availableProcesses, availableSelection, MAX_QUOTE_PARTS, type BasketLine } from '@/lib/lines'
import type { LeadTime, Process } from '@/lib/types'

const errors = {
  'selection-unavailable': 'That process or material is no longer available. Check the selection below and update the part again.',
  update: 'The part could not be updated. Your previous selection is still saved. Please try again.',
  remove: 'The part could not be removed. Please try again.'
}

type Props = {
  processes: Process[]
  leadTimes: LeadTime[]
  currency: string
  /** False when the visitor cannot change the basket (see basketAccess), or must sign in first. */
  canEdit: boolean
  /** True when the basket belongs to another organisation: show no lines. */
  hideLines: boolean
  /** True when the cart belongs to a guest (the "Start a new basket" link shows after a failed update). */
  guestCart: boolean
  maximumMegabytes: number
  termsOfServiceLink: string | null
}

/**
 * The parts of the quote and their prices. The list loads in the browser: a guest's lines are only
 * in this browser (src/lib/browser-cart.ts), so the page sends them to /api/quote. For a signed-in
 * customer, the server reads the lines from the Phasio cart.
 */
export function QuoteView({ processes, leadTimes, currency, canEdit, hideLines, guestCart, maximumMegabytes, termsOfServiceLink }: Props) {
  const [answer, setAnswer] = useState<QuoteAnswer | null>(null)
  const [error, setError] = useState<{ code: keyof typeof errors; itemId: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)

  const load = useCallback(async () => {
    const copy = readBrowserCart()
    const response = await fetch('/api/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(copy) }).catch(() => null)
    setLoadFailed(!response?.ok)
    if (!response?.ok) return
    const next = (await response.json()) as QuoteAnswer
    // The server's answer is the current quote. The copy follows it (a new cart, an ordered cart, or a removed part).
    writeBrowserCart({ cartId: next.cartId, lines: next.lines })
    setAnswer(next)
  }, [])

  useEffect(() => {
    load()
    return onQuoteChanged(load)
  }, [load])

  /** The fields that every line form sends: the line itself, because a guest's line is only in the browser. */
  function lineForm(form: FormData, line: BasketLine) {
    form.set('itemId', String(line.itemId))
    form.set('cartId', answer?.cartId ?? '')
    form.set('line', JSON.stringify(line))
    return form
  }

  async function save(event: FormEvent<HTMLFormElement>, line: BasketLine) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const state = await configureLine({ error: null }, lineForm(new FormData(event.currentTarget), line))
      if (state.line) patchBrowserLine(line.itemId, state.line)
      if (state.error) setError({ code: state.error, itemId: line.itemId })
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function remove(line: BasketLine) {
    setBusy(true)
    setError(null)
    try {
      const result = await removeLine(lineForm(new FormData(), line))
      if (result.removed) patchBrowserLine(line.itemId, null)
      else setError({ code: result.error, itemId: line.itemId })
      await load()
    } finally {
      setBusy(false)
    }
  }

  const lines = answer && !hideLines ? answer.lines : []
  const price = answer?.price ?? null
  const selectable = availableProcesses(processes)
  const errorLine = lines.find(line => line.itemId === error?.itemId)
  const errorLineShowsStale = errorLine && availableSelection(processes, errorLine.processPricesId, errorLine.materialId)?.changed

  return (
    <>
      {error && !(error.code === 'selection-unavailable' && errorLineShowsStale) && <p className="error">{errors[error.code]}</p>}
      {error?.code === 'update' && guestCart && <form action={resetBasket}><button className="link">Start a new basket</button></form>}
      {canEdit && answer?.priceFailed && <p className="error">Prices are unavailable right now. Please try again.</p>}

      {canEdit && selectable.length > 0 && answer && (
        <Uploader maximumMegabytes={maximumMegabytes} remaining={Math.max(0, MAX_QUOTE_PARTS - lines.length)} />
      )}
      {canEdit && termsOfServiceLink && <p className="muted">When you upload a file, you accept the <a href={termsOfServiceLink}>terms of service</a>.</p>}
      {!answer && !loadFailed && <p className="muted">Loading your quote…</p>}
      {loadFailed && (
        <p className="error">
          Your quote could not be loaded.{' '}
          <button type="button" className="link" onClick={() => load()}>
            Try again
          </button>
        </p>
      )}

      {lines.map(line => {
        const selection = availableSelection(processes, line.processPricesId, line.materialId)
        const linePrice = price?.quote.requisitions[line.key]
        return (
          <div className="card" key={line.key} data-el="basket-line">
            <div className="spread">
              <strong>{line.name}</strong>
              <span>{linePrice ? money(linePrice.price, currency) : price ? 'Price after review' : 'Price unavailable'}</span>
            </div>
            {line.size && <p className="muted">{line.size.map(value => value.toFixed(1)).join(' × ')} mm</p>}
            {canEdit && selection?.changed && <p className="notice">The process or material for this part is no longer available. Check the selection below and update the part.</p>}
            {canEdit && selection && (
              <form onSubmit={event => save(event, line)} className="row" key={`${line.processPricesId}-${line.materialId}-${line.quantity}`}>
                <input type="hidden" name="renderedProcessPricesId" value={selection.process.id} />
                <label>Process<select name="processPricesId" defaultValue={selection.process.id}>
                  {selectable.map(process => <option key={process.id} value={process.id}>{process.description || process.technology}</option>)}
                </select></label>
                <label>Material<select name="materialId" defaultValue={selection.material.id}>
                  {selection.process.materials.map(material => <option key={material.id} value={material.id}>{material.name}{material.quoteOnly ? ' (quote only)' : ''}</option>)}
                </select></label>
                {leadTimes.length > 0 && <label>Lead time<select name="leadTimeId" defaultValue={line.leadTimeId ?? undefined}>
                  {leadTimes.map(leadTime => <option key={leadTime.id} value={leadTime.id}>{leadTime.name}</option>)}
                </select></label>}
                <label>Quantity<input type="number" name="quantity" min={1} defaultValue={line.quantity} /></label>
                <button className="secondary" disabled={busy}>Update</button>
                <button type="button" className="link" disabled={busy} onClick={() => remove(line)}>Remove</button>
              </form>
            )}
          </div>
        )
      })}
      {price && lines.length > 0 && <>
        <h2>Summary</h2>
        <table><tbody>
          <tr><td>Parts</td><td className="amount">{money(price.quote.subtotal, currency)}</td></tr>
          {price.quote.topUp ? <tr><td>Minimum order surcharge</td><td className="amount">{money(price.quote.topUp, currency)}</td></tr> : null}
          <tr className="total"><td>Shipping and tax</td><td className="amount">Calculated at checkout</td></tr>
        </tbody></table>
        {!price.purchasability.canBePurchased && <p className="muted">The manufacturer must review these parts. You can request a quote.</p>}
        <p><Link className="button" href="/checkout">{price.purchasability.canBePurchased ? 'Continue to checkout' : 'Request a quote'}</Link></p>
      </>}
    </>
  )
}
