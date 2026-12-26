// The app calls this with the purchase records Apple signed for the Apple Account on the
// device, so that a plan bought in the app also unlocks the website for the signed-in
// Subtotal account. Every record is checked against Apple's certificates first.
import { admin, caller, cors, json } from '../_shared/common.ts'
import { type AppleTransaction, isProPurchase, NotFromApple, proUntil, readAppleJWS } from '../_shared/apple.ts'
import { record } from '../_shared/apple_grant.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  try {
    const user = await caller(req)
    if (!user) return json({ error: 'signed_out' }, 401)
    const { transactions } = await req.json().catch(() => ({}))
    if (!Array.isArray(transactions) || transactions.length === 0 || transactions.length > 10) return json({ error: 'transactions' }, 400)

    // Purchases made with Apple's test accounts count only for the listed test accounts.
    const testers = (Deno.env.get('TEST_EMAILS') ?? '').toLowerCase().split(',').map((e) => e.trim()).filter(Boolean)
    const mayTest = testers.includes((user.email ?? '').toLowerCase())
    const db = admin()
    let accepted = 0
    for (const jws of transactions) {
      let t: AppleTransaction
      try {
        t = await readAppleJWS<AppleTransaction>(jws)
      } catch (e) {
        if (e instanceof NotFromApple) continue
        throw e
      }
      if (!isProPurchase(t)) continue
      if (t.environment !== 'Production' && !(t.environment === 'Sandbox' && mayTest)) continue
      await record(db, user.id, t, proUntil(t))
      accepted++
    }
    return json({ accepted })
  } catch (e) {
    console.error('apple-sync', e)
    return json({ error: 'server' }, 500)
  }
})
