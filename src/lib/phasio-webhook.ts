import 'server-only'

/**
 * Opens a Phasio webhook delivery.
 *
 * Phasio posts `{"payload": "<sealed>"}` with the header X-Phasio-Signature. Each webhook has its own secret:
 *   sealed     Base64 URL (with padding) of IV (12 bytes) | AES-256-GCM ciphertext | tag (16 bytes);
 *              the AES key is the Base64-URL-decoded secret.
 *   signature  lower-case hex HMAC-SHA256 of the sealed string, keyed with the secret string itself.
 */

const enc = new TextEncoder()

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(s)) throw new Error('not Base64 URL')
  const t = s.replace(/=+$/, '').replaceAll('-', '+').replaceAll('_', '/')
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4))
  const out = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function hmacHex(data: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)))
  return [...mac].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** Compares in time that does not depend on where the strings differ. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

async function decrypt(sealed: string, secret: string): Promise<string> {
  const bytes = fromBase64Url(sealed)
  const key = await crypto.subtle.importKey('raw', fromBase64Url(secret), 'AES-GCM', false, ['decrypt'])
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), tagLength: 128 }, key, bytes.slice(12))
  return new TextDecoder().decode(plain)
}

/**
 * The delivery's JSON, or null when `secret` did not sign it. The signature is checked before anything is
 * decrypted. Each URL has its own secret, so a genuine delivery of one event posted to another event's URL fails.
 */
export async function openDelivery(body: unknown, signature: string | null, secret: string): Promise<unknown | null> {
  if (!signature || !secret || typeof body !== 'object' || body === null) return null
  const sealed = (body as { payload?: unknown }).payload
  if (typeof sealed !== 'string' || sealed.length === 0) return null
  if (!sameText(await hmacHex(sealed, secret), signature.toLowerCase())) return null
  return JSON.parse(await decrypt(sealed, secret))
}
