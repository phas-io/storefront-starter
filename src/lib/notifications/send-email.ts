import 'server-only'

/**
 * Sends one email through Resend (https://resend.com). To use another email provider, change this file only:
 * keep the `sendEmail` signature and list the environment variables the provider needs in
 * EMAIL_PROVIDER_SETTINGS, so the webhook route answers 503 while one of them is missing.
 */

export const EMAIL_PROVIDER_SETTINGS = ['RESEND_API_KEY'] as const

export type OutgoingEmail = {
  from: string
  to: string
  subject: string
  html: string
  text: string
  /** The same key is sent once: Resend drops a repeat within 24 hours. */
  idempotencyKey: string
}

export async function sendEmail(email: OutgoingEmail): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': email.idempotencyKey.slice(0, 256)
      },
      body: JSON.stringify({ from: email.from, to: [email.to], subject: email.subject, html: email.html, text: email.text }),
      signal: AbortSignal.timeout(10_000)
    })
    if (res.ok) return
    // Only a burst over the per-second limit is worth another try; a used-up quota also answers 429.
    const limited = res.status === 429 && (await res.json().catch(() => null))?.name === 'rate_limit_exceeded'
    if (!limited || attempt > 0) throw new Error(`the email provider refused the email: ${res.status}`)
    // Wait as long as Resend asks, two seconds at most.
    await new Promise(resolve => setTimeout(resolve, 1000 * Math.min(Number(res.headers.get('retry-after')) || 1, 2)))
  }
}
