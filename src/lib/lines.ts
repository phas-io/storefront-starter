import type { Process } from './types'

/**
 * A part in the quote. The server and the browser both use this type.
 *
 * The Phasio cart keeps the lines. A signed-in customer reads them back from the cart. A guest
 * cannot read a cart, so the browser keeps the guest's lines (src/lib/browser-cart.ts).
 * Do not keep the lines in a cookie: a cookie holds only about 4 KB, and the browser drops a
 * larger cookie without an error.
 */
export type BasketLine = {
  /** The key for the line in pre-order and order calls. Made from the cart item ID, see `lineKey`. */
  key: string
  /** The ID of the cart item in the Customer API. */
  itemId: number
  partRevisionId: string
  name: string
  /** The size of the part in millimetres. The cart does not keep it, so it is null when this browser does not know it. */
  size: [number, number, number] | null
  quantity: number
  processPricesId: string
  materialId: number
  leadTimeId: string | null
}

/**
 * The key of a line: a UUID made from the cart item ID.
 * The pre-order and order calls need UUID keys, and the same item always gets the same key.
 */
export const lineKey = (itemId: number) => `00000000-0000-4000-8000-${itemId.toString(16).padStart(12, '0')}`

/** The most parts in one quote. The limit is for the page layout, not for the storage. */
export const MAX_QUOTE_PARTS = 20

/** The most lines that the server accepts from the browser. */
const MAX_BROWSER_LINES = 50

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max
const isSize = (value: unknown): value is [number, number, number] =>
  Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 1e6)

/**
 * Reads lines from the browser. The browser can send anything, so each line must have the correct
 * shape. Phasio checks the prices and that the parts belong to the session. Lines that are not
 * valid are dropped.
 */
export function parseLines(value: unknown): BasketLine[] {
  if (!Array.isArray(value)) return []
  const lines: BasketLine[] = []
  for (const raw of value.slice(0, MAX_BROWSER_LINES)) {
    if (!raw || typeof raw !== 'object') continue
    const l = raw as Record<string, unknown>
    if (!isId(l.itemId) || !isText(l.partRevisionId, 64) || !isText(l.processPricesId, 64) || !isId(l.materialId)) continue
    if (lines.some(line => line.itemId === l.itemId)) continue
    const quantity = Number(l.quantity)
    lines.push({
      key: lineKey(l.itemId),
      itemId: l.itemId,
      partRevisionId: l.partRevisionId,
      name: isText(l.name, 255) ? l.name : 'Part',
      size: isSize(l.size) ? l.size : null,
      quantity: Number.isSafeInteger(quantity) ? Math.min(10000, Math.max(1, quantity)) : 1,
      processPricesId: l.processPricesId,
      materialId: l.materialId,
      leadTimeId: isText(l.leadTimeId, 64) ? l.leadTimeId : null
    })
  }
  return lines
}

export function availableProcesses(processes: Process[]): Process[] {
  return processes.filter(process => process.materials.length > 0)
}

export function availableSelection(processes: Process[], processId: string, materialId: number) {
  const selectable = availableProcesses(processes)
  const process = selectable.find(candidate => candidate.id === processId) ?? selectable.find(candidate => candidate.isDefault) ?? selectable[0]
  if (!process) return null
  const material = process.materials.find(candidate => candidate.id === materialId) ?? process.materials.find(candidate => candidate.isDefault) ?? process.materials[0]
  return { process, material, changed: process.id !== processId || material.id !== materialId }
}
