// Ends the signed-in account's Stripe plan at once. Called before an account is deleted,
// so nobody keeps paying for an account that no longer exists.
import { admin, caller, cors, json, stripe } from '../_shared/common.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  try {
    const user = await caller(req)
    if (!user) return json({ error: 'signed_out' }, 401)
    const { data: row } = await admin().from('stripe_customers').select('customer_id').eq('user_id', user.id).maybeSingle()
    const db = admin()
    if (!row) return json({ cancelled: 0 })
    const api = stripe()
    const subs = await api.subscriptions.list({ customer: row.customer_id, status: 'all', limit: 20 })
    let cancelled = 0
    for (const sub of subs.data) {
      if (['canceled', 'incomplete_expired'].includes(sub.status)) continue
      await api.subscriptions.cancel(sub.id)
      cancelled++
    }
    // Record it now instead of waiting for Stripe's webhook, so the account can be deleted straight away.
    await db.from('stripe_customers').update({ status: 'canceled', updated_at: new Date().toISOString() }).eq('user_id', user.id)
    await db.from('pro_grants').delete().eq('user_id', user.id).eq('source', 'stripe')
    return json({ cancelled })
  } catch (e) {
    console.error('stripe-cancel', e)
    return json({ error: 'server' }, 500)
  }
})
