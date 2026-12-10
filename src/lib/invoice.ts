import type { Order, Store } from './types'

export function canDownloadInvoice(order: Pick<Order, 'state' | 'invoiceNumber' | 'accountingSystemInvoiceId'>, store: Pick<Store, 'isInvoiceDownloadEnabled' | 'isAccountingEnabled'>): boolean {
  return order.state === 'ORDER' && store.isInvoiceDownloadEnabled && (Boolean(order.invoiceNumber) || (store.isAccountingEnabled && Boolean(order.accountingSystemInvoiceId)))
}
