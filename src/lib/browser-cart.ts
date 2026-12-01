'use client'

import type { BasketLine } from './lines'

/**
 * This browser's copy of the quote lines (localStorage).
 *
 * A guest cannot read a Phasio cart back, so the browser keeps the guest's lines and sends them
 * to the server when it needs them. For a signed-in customer, the server reads the lines from the
 * Phasio cart, and this copy only gives the part sizes.
 * The copy is for one cart. When the server uses a different cart, the page replaces the copy.
 */

export type BrowserCart = { cartId: string | null; lines: BasketLine[] }

const KEY = 'phasio-storefront:cart'

export function readBrowserCart(): BrowserCart {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as BrowserCart | null
    if (value && Array.isArray(value.lines)) return { cartId: typeof value.cartId === 'string' ? value.cartId : null, lines: value.lines }
  } catch {}
  return { cartId: null, lines: [] }
}

export function writeBrowserCart(cart: BrowserCart) {
  try {
    localStorage.setItem(KEY, JSON.stringify(cart))
  } catch {}
}

/** Replaces one line (after a save), or removes it when `line` is null. */
export function patchBrowserLine(itemId: number, line: BasketLine | null) {
  const current = readBrowserCart()
  const lines = line ? current.lines.map(l => (l.itemId === itemId ? { ...line, size: line.size ?? l.size } : l)) : current.lines.filter(l => l.itemId !== itemId)
  writeBrowserCart({ ...current, lines })
}

/** Adds a new line. A line for a different cart starts a new copy. */
export function addBrowserLine(cartId: string, line: BasketLine) {
  const current = readBrowserCart()
  const lines = current.cartId === cartId ? current.lines.filter(l => l.itemId !== line.itemId) : []
  writeBrowserCart({ cartId, lines: [...lines, line] })
}

const CHANGED = 'phasio-storefront:quote-changed'

/** Tells the quote list to load again (for example, after an upload). */
export const notifyQuoteChanged = () => window.dispatchEvent(new Event(CHANGED))

/** Calls `listener` when the quote changed. Returns the function that stops it. */
export function onQuoteChanged(listener: () => void) {
  window.addEventListener(CHANGED, listener)
  return () => window.removeEventListener(CHANGED, listener)
}
