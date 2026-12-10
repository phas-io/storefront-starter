import { describe, expect, test } from 'bun:test'

const { canDownloadInvoice } = await import('../src/lib/invoice.ts')

const order = { state: 'ORDER', invoiceNumber: null, accountingSystemInvoiceId: null }
const store = { isInvoiceDownloadEnabled: true, isAccountingEnabled: false }

describe('invoice download', () => {
  test('allows an order with an invoice number', () => {
    expect(canDownloadInvoice({ ...order, invoiceNumber: 'invoice-1' }, store)).toBe(true)
  })

  test('denies an order without an invoice', () => {
    expect(canDownloadInvoice(order, store)).toBe(false)
  })

  test('denies a quote with an invoice number', () => {
    expect(canDownloadInvoice({ ...order, state: 'QUOTE', invoiceNumber: 'invoice-1' }, store)).toBe(false)
  })

  test('denies downloads when disabled', () => {
    expect(canDownloadInvoice({ ...order, invoiceNumber: 'invoice-1' }, { ...store, isInvoiceDownloadEnabled: false })).toBe(false)
  })

  test('allows an accounting invoice when accounting is enabled', () => {
    expect(canDownloadInvoice({ ...order, accountingSystemInvoiceId: 'invoice-1' }, { ...store, isAccountingEnabled: true })).toBe(true)
  })

  test('denies an accounting invoice when accounting is disabled', () => {
    expect(canDownloadInvoice({ ...order, accountingSystemInvoiceId: 'invoice-1' }, store)).toBe(false)
  })

  test('treats empty invoice identifiers as absent', () => {
    expect(canDownloadInvoice({ ...order, invoiceNumber: '' }, store)).toBe(false)
    expect(canDownloadInvoice({ ...order, accountingSystemInvoiceId: '' }, { ...store, isAccountingEnabled: true })).toBe(false)
  })
})
