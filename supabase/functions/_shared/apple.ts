// Checks that a signed message really comes from Apple's App Store.
//
// The App Store signs every purchase record and every server notice as a JWS
// whose header carries three certificates: Apple's signing certificate, the
// Apple intermediate that issued it, and Apple's root. A message is trusted
// only when the root is the pinned Apple Root CA - G3, each certificate is
// signed by the next, all were valid when the message was signed, the two
// lower ones carry Apple's App Store markers, and the message's own signature
// matches the signing certificate. Anything else is refused.
import * as x509 from 'npm:@peculiar/x509@1.12.3'

x509.cryptoProvider.set(crypto)

/** SHA-256 of Apple Root CA - G3, taken from apple.com/certificateauthority on 26 December 2026. */
export const APPLE_ROOT_G3 = '63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179'
/** Marks a certificate that signs App Store receipts. */
const LEAF_MARK = '1.2.840.113635.100.6.11.1'
/** Marks Apple's Worldwide Developer Relations intermediate. */
const INTERMEDIATE_MARK = '1.2.840.113635.100.6.2.1'

export class NotFromApple extends Error {}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=')
  const raw = atob(padded)
  const out = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

/**
 * Returns the contents of an App Store JWS, or throws NotFromApple.
 * `roots` is the list of trusted root fingerprints; only tests pass their own.
 */
export async function readAppleJWS<T = Record<string, unknown>>(
  jws: unknown, roots: string[] = [APPLE_ROOT_G3], now: Date = new Date(),
): Promise<T> {
  if (typeof jws !== 'string') throw new NotFromApple('not a string')
  const parts = jws.split('.')
  if (parts.length !== 3 || parts.some((p) => !p)) throw new NotFromApple('not a JWS')
  let header: { alg?: string; x5c?: unknown }
  let payload: T & { signedDate?: number }
  try {
    header = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0])))
    payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1])))
  } catch (_) {
    throw new NotFromApple('unreadable')
  }
  if (header.alg !== 'ES256') throw new NotFromApple('wrong algorithm')
  if (!Array.isArray(header.x5c) || header.x5c.length !== 3 || header.x5c.some((c) => typeof c !== 'string')) {
    throw new NotFromApple('wrong certificate chain')
  }
  let leaf: x509.X509Certificate, intermediate: x509.X509Certificate, root: x509.X509Certificate
  try {
    [leaf, intermediate, root] = (header.x5c as string[]).map((c) => new x509.X509Certificate(c))
  } catch (_) {
    throw new NotFromApple('unreadable certificate')
  }

  if (!roots.includes(hex(await root.getThumbprint('SHA-256')))) throw new NotFromApple('unknown root')
  // Certificates are judged at the moment Apple signed the message, as Apple's own libraries do,
  // but never at a moment in the future.
  const signed = typeof payload.signedDate === 'number' ? new Date(payload.signedDate) : now
  if (signed.getTime() > now.getTime() + 5 * 60 * 1000) throw new NotFromApple('signed in the future')
  for (const cert of [leaf, intermediate, root]) {
    if (signed < cert.notBefore || signed > cert.notAfter) throw new NotFromApple('certificate not valid then')
  }
  if (!leaf.getExtension(LEAF_MARK)) throw new NotFromApple('signer is not an App Store certificate')
  if (!intermediate.getExtension(INTERMEDIATE_MARK)) throw new NotFromApple('intermediate is not Apple WWDR')
  const chained = await root.verify({ publicKey: root.publicKey, signatureOnly: true })
    && await intermediate.verify({ publicKey: root.publicKey, signatureOnly: true })
    && await leaf.verify({ publicKey: intermediate.publicKey, signatureOnly: true })
  if (!chained) throw new NotFromApple('broken certificate chain')

  let key: CryptoKey
  try {
    key = await leaf.publicKey.export({ name: 'ECDSA', namedCurve: 'P-256' }, ['verify'])
  } catch (_) {
    throw new NotFromApple('wrong key type')
  }
  const good = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64Url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  )
  if (!good) throw new NotFromApple('bad signature')
  return payload
}

/** The parts of a purchase record that Subtotal uses. */
export type AppleTransaction = {
  bundleId?: string
  productId?: string
  originalTransactionId?: string
  type?: string
  environment?: string
  expiresDate?: number
  revocationDate?: number
  signedDate?: number
}

export const BUNDLE_ID = 'work.subtotal.app'
export const PRO_PRODUCTS = ['work.subtotal.app.pro.yearly', 'work.subtotal.app.pro.quarterly', 'work.subtotal.app.pro.monthly']
export const APPLE_GRACE_DAYS = 2 // Pro lasts this long past a period's end, so a renewal has time to arrive

/** True for a Subtotal Pro subscription bought in this app. */
export function isProPurchase(t: AppleTransaction): boolean {
  return t.bundleId === BUNDLE_ID && PRO_PRODUCTS.includes(t.productId ?? '') && !!t.originalTransactionId
    && t.type === 'Auto-Renewable Subscription'
}

/**
 * When the Pro this purchase gives should end, or null when it gives none now.
 * `graceEnds` is Apple's billing grace period, when the renewal notice carries one.
 */
export function proUntil(t: AppleTransaction, now: Date = new Date(), graceEnds?: number): Date | null {
  if (!isProPurchase(t) || t.revocationDate || !t.expiresDate) return null
  const paidUntil = Math.max(t.expiresDate, graceEnds ?? 0)
  if (paidUntil <= now.getTime()) return null
  return new Date(paidUntil + APPLE_GRACE_DAYS * 86400 * 1000)
}
