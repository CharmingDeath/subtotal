// Starts a Subtotal Pro plan: returns the address of Stripe's payment page for the signed-in account.
import { admin, caller, cors, json, mayBuy, PLANS, SITE, stripe } from '../_shared/common.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  try {
    const user = await caller(req)
    if (!user) return json({ error: 'signed_out' }, 401)
    if (!mayBuy(user.email)) return json({ error: 'not_open' }, 403)
    const { plan } = await req.json().catch(() => ({}))
    const chosen = PLANS[plan as string]
    if (!chosen) return json({ error: 'plan' }, 400)

    const db = admin()
    const { data: grant } = await db.from('pro_grants').select('expires_at').eq('user_id', user.id).maybeSingle()
    if (grant && (!grant.expires_at || new Date(grant.expires_at) > new Date())) return json({ error: 'already_pro' }, 409)

    const api = stripe()
    let { data: row } = await db.from('stripe_customers').select('customer_id, had_trial').eq('user_id', user.id).maybeSingle()
    if (!row) {
      const customer = await api.customers.create({ email: user.email ?? undefined, metadata: { user_id: user.id } })
      const { error } = await db.from('stripe_customers').insert({ user_id: user.id, customer_id: customer.id })
      if (error) throw error
      row = { customer_id: customer.id, had_trial: false }
    }

    const prices = await api.prices.list({ lookup_keys: [chosen.lookupKey], active: true, limit: 1 })
    const price = prices.data[0]
    if (!price) return json({ error: 'price_missing' }, 500)

    const session = await api.checkout.sessions.create({
      mode: 'subscription',
      // Stripe is the merchant of record (Managed Payments): it handles sales tax and VAT worldwide.
      managed_payments: { enabled: true },
      customer: row.customer_id,
      client_reference_id: user.id,
      line_items: [{ price: price.id, quantity: 1 }],
      // One free trial per account, whichever plan it was on.
      subscription_data: row.had_trial ? {} : { trial_period_days: chosen.trialDays },
      success_url: `${SITE}/?pro=done`,
      cancel_url: `${SITE}/?pro=cancel`,
      integration_identifier: 'subtotal-web-pro-qhzmtkvd',
    })
    return json({ url: session.url })
  } catch (e) {
    console.error('stripe-checkout', e)
    return json({ error: 'server' }, 500)
  }
})
