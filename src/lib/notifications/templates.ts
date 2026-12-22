/**
 * The text of every customer email. Edit the subjects, headings and lines here.
 * Values from Phasio (a message, a number) are escaped when the HTML is built, so they cannot add markup.
 */

export type EmailContent = {
  subject: string
  heading: string
  lines: string[]
  /** A message shown as a quote, such as a comment from your team. */
  quote?: string
  linkLabel: string
}

/**
 * The Kanban columns whose customers get an email when an order moves into them, with the text to send.
 * Use the column names exactly as on your Phasio board. Phasio's Order Updated webhook carries the order's
 * current column but not the previous one, so an order is emailed once per column (see the notify module).
 */
export const STATUS_EMAILS: Record<string, (orderNumber: string) => EmailContent> = {
  'In production': n => ({
    subject: `Your order ${n} is in production`,
    heading: `Order ${n} is in production`,
    lines: ['We have started making your parts.', 'We will email you again when there is news.'],
    linkLabel: 'View your order'
  }),
  Shipped: n => ({
    subject: `Your order ${n} has shipped`,
    heading: `Order ${n} has shipped`,
    lines: ['Your parts are on their way.'],
    linkLabel: 'View your order'
  })
}

/**
 * Order Created. `isQuote`: there is no order number yet. A customer who is about to pay at checkout also starts with
 * a quote, and the webhook does not tell the two apart, so the text must be true for both.
 */
export function orderCreated(number: string, isQuote: boolean, createdByCustomer: boolean): EmailContent {
  if (!createdByCustomer)
    return isQuote
      ? {
          subject: `Your quote ${number} is ready`,
          heading: `We prepared quote ${number} for you`,
          lines: ['Open the quote to review it and place your order.'],
          linkLabel: 'View your quote'
        }
      : {
          subject: `Your order ${number}`,
          heading: `We created order ${number} for you`,
          lines: ['We will email you again when there is news.'],
          linkLabel: 'View your order'
        }
  return isQuote
    ? {
        subject: `We received your quote request ${number}`,
        heading: `Thank you for your quote request ${number}`,
        lines: ['We have received your quote request.', 'We will email you again when there is news.'],
        linkLabel: 'View your quote'
      }
    : {
        subject: `We received your order ${number}`,
        heading: `Thank you for your order ${number}`,
        lines: ['We have received your order and will check it shortly.', 'We will email you again when there is news.'],
        linkLabel: 'View your order'
      }
}

/** Quote Converted: a quote became an order, or your team created an order directly. */
export function quoteConverted(orderNumber: string): EmailContent {
  return {
    subject: `Your order ${orderNumber} is confirmed`,
    heading: `Order ${orderNumber} is confirmed`,
    lines: [`We have confirmed order ${orderNumber} and will start on it.`, 'We will email you again when there is news.'],
    linkLabel: 'View your order'
  }
}

/** Manufacturer Commented: a message from your team on the customer's order. */
export function manufacturerMessage(message: string, senderFirstName: string | null, storeName: string): EmailContent {
  const from = senderFirstName ? `${senderFirstName} from ${storeName}` : storeName
  return {
    subject: 'New message about your order',
    heading: `${from} sent you a message`,
    lines: ['You have a new message about your order.'],
    quote: message,
    linkLabel: 'View your order'
  }
}

const escapeHtml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export function renderHtml(e: EmailContent, link: string, storeName: string): string {
  const quote = e.quote
    ? `<blockquote style="margin:16px 0;padding:12px 16px;border-left:3px solid #d0d5dd;color:#344054">${escapeHtml(e.quote).replaceAll('\n', '<br>')}</blockquote>`
    : ''
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;color:#101828">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:8px;padding:32px">
<p style="margin:0 0 24px;font-weight:bold;font-size:18px">${escapeHtml(storeName)}</p>
<h1 style="margin:0 0 16px;font-size:20px">${escapeHtml(e.heading)}</h1>
${e.lines.map(l => `<p style="margin:0 0 12px;line-height:1.5">${escapeHtml(l)}</p>`).join('\n')}
${quote}
<p style="margin:24px 0 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#101828;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px">${escapeHtml(e.linkLabel)}</a></p>
</div></body></html>`
}

export function renderText(e: EmailContent, link: string, storeName: string): string {
  return [storeName, '', e.heading, '', ...e.lines, ...(e.quote ? ['', e.quote] : []), '', `${e.linkLabel}: ${link}`].join('\n')
}
