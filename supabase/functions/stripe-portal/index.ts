// Opens Stripe's own page where a subscriber changes their card, switches plan or cancels.
import { admin, caller, cors, json, SITE, stripe } from '../_shared/common.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  try {
    const user = await caller(req)
    if (!user) return json({ error: 'signed_out' }, 401)
    const { data: row } = await admin().from('stripe_customers').select('customer_id').eq('user_id', user.id).maybeSingle()
    if (!row) return json({ error: 'no_plan' }, 404)
    const session = await stripe().billingPortal.sessions.create({ customer: row.customer_id, return_url: `${SITE}/` })
    return json({ url: session.url })
  } catch (e) {
    console.error('stripe-portal', e)
    return json({ error: 'server' }, 500)
  }
})
