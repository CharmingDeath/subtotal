// Run with: deno test supabase/functions/_shared/apple_test.ts
// Builds its own three-certificate chain shaped like Apple's, because real App Store
// messages cannot be made here, and checks what readAppleJWS accepts and refuses.
import * as x509 from 'npm:@peculiar/x509@1.12.3'
import { APPLE_ROOT_G3, isProPurchase, NotFromApple, proUntil, readAppleJWS } from './apple.ts'

x509.cryptoProvider.set(crypto)

const P384 = { name: 'ECDSA', namedCurve: 'P-384', hash: 'SHA-384' }
const P256 = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }
const LEAF_MARK = '1.2.840.113635.100.6.11.1'
const INTERMEDIATE_MARK = '1.2.840.113635.100.6.2.1'
const mark = (oid: string) => new x509.Extension(oid, false, new Uint8Array([5, 0]))
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const text = (s: string) => new TextEncoder().encode(s)
const day = 86400 * 1000

function assert(ok: unknown, what: string) { if (!ok) throw new Error('expected: ' + what) }
async function refused(what: string, run: () => Promise<unknown>, because: string) {
  try { await run() } catch (e) {
    assert(e instanceof NotFromApple, `${what} to be refused as not from Apple, got ${e}`)
    assert((e as Error).message === because, `${what} to be refused because "${because}", got "${(e as Error).message}"`)
    return
  }
  throw new Error(`expected ${what} to be refused, but it was accepted`)
}

type Chain = { leaf: x509.X509Certificate; inter: x509.X509Certificate; root: x509.X509Certificate; leafKey: CryptoKey; rootPrint: string }

async function chain(opts: { leafMark?: boolean; interMark?: boolean; strangerSignsLeaf?: boolean; from?: Date; to?: Date } = {}): Promise<Chain> {
  const from = opts.from ?? new Date(Date.now() - 30 * day), to = opts.to ?? new Date(Date.now() + 30 * day)
  const rootKeys = await crypto.subtle.generateKey(P384, true, ['sign', 'verify']) as CryptoKeyPair
  const interKeys = await crypto.subtle.generateKey(P384, true, ['sign', 'verify']) as CryptoKeyPair
  const strangerKeys = await crypto.subtle.generateKey(P384, true, ['sign', 'verify']) as CryptoKeyPair
  const leafKeys = await crypto.subtle.generateKey(P256, true, ['sign', 'verify']) as CryptoKeyPair
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01', name: 'CN=Test Root', notBefore: from, notAfter: to, signingAlgorithm: P384, keys: rootKeys,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
  })
  const inter = await x509.X509CertificateGenerator.create({
    serialNumber: '02', subject: 'CN=Test Intermediate', issuer: root.subject, notBefore: from, notAfter: to,
    signingAlgorithm: P384, publicKey: interKeys.publicKey, signingKey: rootKeys.privateKey,
    extensions: opts.interMark === false ? [] : [mark(INTERMEDIATE_MARK)],
  })
  const leaf = await x509.X509CertificateGenerator.create({
    serialNumber: '03', subject: 'CN=Test Signer', issuer: inter.subject, notBefore: from, notAfter: to,
    signingAlgorithm: P384, publicKey: leafKeys.publicKey,
    signingKey: opts.strangerSignsLeaf ? strangerKeys.privateKey : interKeys.privateKey,
    extensions: opts.leafMark === false ? [] : [mark(LEAF_MARK)],
  })
  return { leaf, inter, root, leafKey: leafKeys.privateKey, rootPrint: hex(await root.getThumbprint('SHA-256')) }
}

async function sign(c: Chain, payload: unknown, header: Record<string, unknown> = {}) {
  const head = { alg: 'ES256', x5c: [c.leaf, c.inter, c.root].map((x) => x.toString('base64')), ...header }
  const first = `${b64url(text(JSON.stringify(head)))}.${b64url(text(JSON.stringify(payload)))}`
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, c.leafKey, text(first)))
  return `${first}.${b64url(signature)}`
}

const purchase = (more: Record<string, unknown> = {}) => ({
  bundleId: 'work.subtotal.app', productId: 'work.subtotal.app.pro.yearly', originalTransactionId: '2000000123456789',
  type: 'Auto-Renewable Subscription', environment: 'Production', expiresDate: Date.now() + 20 * day, signedDate: Date.now(), ...more,
})

Deno.test('a correctly signed message is read', async () => {
  const c = await chain()
  const got = await readAppleJWS<{ productId: string }>(await sign(c, purchase()), [c.rootPrint])
  assert(got.productId === 'work.subtotal.app.pro.yearly', 'the payload to come back')
})

Deno.test('the same message is refused when only Apple\'s real root is trusted', async () => {
  const c = await chain()
  await refused('a chain under a made-up root', async () => readAppleJWS(await sign(c, purchase())), 'unknown root')
})

Deno.test('a changed payload is refused', async () => {
  const c = await chain()
  const [h, , s] = (await sign(c, purchase())).split('.')
  const forged = `${h}.${b64url(text(JSON.stringify(purchase({ expiresDate: Date.now() + 9000 * day }))))}.${s}`
  await refused('a payload altered after signing', () => readAppleJWS(forged, [c.rootPrint]), 'bad signature')
})

Deno.test('a signer without the App Store marker is refused', async () => {
  const c = await chain({ leafMark: false })
  await refused('an unmarked signer', async () => readAppleJWS(await sign(c, purchase()), [c.rootPrint]), 'signer is not an App Store certificate')
})

Deno.test('an intermediate without Apple\'s marker is refused', async () => {
  const c = await chain({ interMark: false })
  await refused('an unmarked intermediate', async () => readAppleJWS(await sign(c, purchase()), [c.rootPrint]), 'intermediate is not Apple WWDR')
})

Deno.test('a signer not issued by the intermediate is refused', async () => {
  const c = await chain({ strangerSignsLeaf: true })
  await refused('a broken chain', async () => readAppleJWS(await sign(c, purchase()), [c.rootPrint]), 'broken certificate chain')
})

Deno.test('other algorithms and short chains are refused', async () => {
  const c = await chain()
  await refused('alg none', async () => readAppleJWS(await sign(c, purchase(), { alg: 'none' }), [c.rootPrint]), 'wrong algorithm')
  await refused('alg HS256', async () => readAppleJWS(await sign(c, purchase(), { alg: 'HS256' }), [c.rootPrint]), 'wrong algorithm')
  const two = [c.leaf, c.inter].map((x) => x.toString('base64'))
  await refused('two certificates', async () => readAppleJWS(await sign(c, purchase(), { x5c: two }), [c.rootPrint]), 'wrong certificate chain')
  await refused('no certificates', async () => readAppleJWS(await sign(c, purchase(), { x5c: undefined }), [c.rootPrint]), 'wrong certificate chain')
  await refused('not a JWS', () => readAppleJWS('hello', [c.rootPrint]), 'not a JWS')
  await refused('not a string', () => readAppleJWS({ a: 1 }, [c.rootPrint]), 'not a string')
})

Deno.test('certificates must have been valid when the message was signed', async () => {
  const old = await chain({ from: new Date(Date.now() - 400 * day), to: new Date(Date.now() - 100 * day) })
  await refused('an expired chain signing today', async () => readAppleJWS(await sign(old, purchase()), [old.rootPrint]), 'certificate not valid then')
  const got = await readAppleJWS(await sign(old, purchase({ signedDate: Date.now() - 200 * day })), [old.rootPrint])
  assert(got, 'a message signed while the chain was valid to be read')
  const c = await chain()
  await refused('a message dated tomorrow', async () => readAppleJWS(await sign(c, purchase({ signedDate: Date.now() + day })), [c.rootPrint]), 'signed in the future')
})

Deno.test('the pinned fingerprint is Apple Root CA - G3 as published by Apple', async () => {
  // The certificate file from https://www.apple.com/certificateauthority/AppleRootCA-G3.cer
  const g3 = new x509.X509Certificate('MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==')
  assert(g3.subject.includes('Apple Root CA - G3'), 'the certificate to be Apple Root CA - G3')
  assert(hex(await g3.getThumbprint('SHA-256')) === APPLE_ROOT_G3, 'its fingerprint to be the pinned one')
  assert(await g3.verify({ publicKey: g3.publicKey, signatureOnly: true }), 'it to be signed by itself')
})

Deno.test('which purchases count as Subtotal Pro, and until when', () => {
  const now = new Date()
  assert(isProPurchase(purchase()), 'a Pro subscription to count')
  assert(!isProPurchase(purchase({ bundleId: 'com.other.app' })), 'another app\'s purchase not to count')
  assert(!isProPurchase(purchase({ productId: 'work.subtotal.app.pro.lifetime' })), 'an unknown product not to count')
  assert(!isProPurchase(purchase({ type: 'Consumable' })), 'a non-subscription not to count')
  const until = proUntil(purchase({ expiresDate: now.getTime() + 10 * day }), now)
  assert(until && Math.abs(until.getTime() - (now.getTime() + 12 * day)) < 1000, 'Pro to last two days past the period end')
  assert(proUntil(purchase({ expiresDate: now.getTime() - day }), now) === null, 'an ended period to give nothing')
  assert(proUntil(purchase({ revocationDate: now.getTime() - day }), now) === null, 'a refunded purchase to give nothing')
  const grace = proUntil(purchase({ expiresDate: now.getTime() - day }), now, now.getTime() + 5 * day)
  assert(grace && Math.abs(grace.getTime() - (now.getTime() + 7 * day)) < 1000, 'Apple\'s billing grace period to keep Pro on')
})
