// Stripe tells this function whenever a plan starts, renews, fails to renew, is refunded,
// disputed or ends. It is the only thing that gives or removes Pro for a paid plan.
// Deploy with verify_jwt off (see supabase/config.toml): Stripe signs its requests instead.
import Stripe from 'npm:stripe@23.4.0'
import { admin, stripe } from '../_shared/common.ts'

const GRACE_DAYS = 2 // Pro lasts this long past a period's end, so a renewal has time to arrive
const UNPAID_DAYS = 7 // after a renewal payment fails, Pro lasts this long while the card is retried
const KEEPS_PRO = ['trialing', 'active', 'past_due'] // past_due: Stripe is still retrying the card
const crypto = Stripe.createSubtleCryptoProvider()

/** Makes the account's grant match what Stripe says about this customer's plans. */
async function sync(api: Stripe, customerId: string) {
  const db = admin()
  const { data: row } = await db.from('stripe_customers').select('user_id, had_trial').eq('customer_id', customerId).maybeSingle()
  if (!row) return // a customer made outside this website: nothing to unlock

  const subs = await api.subscriptions.list({ customer: customerId, status: 'all', limit: 20 })
  const live = subs.data.find((s) => KEEPS_PRO.includes(s.status))
  const latest = live ?? subs.data[0]
  const hadTrial = row.had_trial || subs.data.some((s) => s.trial_start != null)
  await db.from('stripe_customers').update({
    subscription_id: latest?.id ?? null, status: latest?.status ?? null, had_trial: hadTrial, updated_at: new Date().toISOString(),
  }).eq('customer_id', customerId)

  const { data: grant } = await db.from('pro_grants').select('source').eq('user_id', row.user_id).maybeSingle()
  if (grant && grant.source !== 'stripe') return // a hand-made grant is never touched from here

  if (!live) {
    await db.from('pro_grants').delete().eq('user_id', row.user_id).eq('source', 'stripe')
    return
  }
  const item = live.items.data[0]
  // The period end sits on the subscription item in current API versions and on the subscription in older ones.
  const end = (item as unknown as { current_period_end?: number })?.current_period_end
    ?? (live as unknown as { current_period_end?: number }).current_period_end
  if (!end) throw new Error('subscription has no period end')
  // Stripe starts the next period even when its payment fails. An unpaid period must not
  // carry Pro to its end, so it gets a week from the day the payment was due instead.
  const start = (item as unknown as { current_period_start?: number })?.current_period_start
    ?? (live as unknown as { current_period_start?: number }).current_period_start
  const until = live.status === 'past_due' && start ? Math.min(start + UNPAID_DAYS * 86400, end) : end + GRACE_DAYS * 86400
  const expires = new Date(until * 1000).toISOString()
  const { error } = await db.from('pro_grants').upsert({
    user_id: row.user_id, reason: 'stripe', source: 'stripe', plan: item?.price?.lookup_key ?? null, expires_at: expires,
  })
  if (error) throw error
}

/**
 * A payment refunded in full ends the plan it paid for, so the customer is not charged
 * again next period and does not keep Pro for money they got back. Stripe leaves the plan
 * running after a refund unless told otherwise. Part refunds change nothing.
 */
async function endRefundedPlan(api: Stripe, customerId: string, charge: Stripe.Charge) {
  if (!charge.refunded) return
  const subs = await api.subscriptions.list({ customer: customerId, status: 'all', limit: 20 })
  for (const sub of subs.data) {
    if (!KEEPS_PRO.includes(sub.status)) continue
    const item = sub.items.data[0]
    const start = (item as unknown as { current_period_start?: number })?.current_period_start
      ?? (sub as unknown as { current_period_start?: number }).current_period_start
    // Only the payment for the period the plan is in now ends it, not an older one.
    if (start && charge.created >= start - 86400) await api.subscriptions.cancel(sub.id)
  }
}

const customerOf = (o: { customer?: string | { id: string } | null }) =>
  typeof o.customer === 'string' ? o.customer : o.customer?.id ?? null

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method', { status: 405 })
  const api = stripe()
  let event: Stripe.Event
  try {
    event = await api.webhooks.constructEventAsync(
      await req.text(), req.headers.get('stripe-signature') ?? '', Deno.env.get('STRIPE_WEBHOOK_SECRET')!, undefined, crypto,
    )
  } catch (_) {
    return new Response('bad signature', { status: 400 })
  }
  try {
    const db = admin()
    // Stripe can deliver an event more than once. A second copy is acknowledged and skipped.
    const { error: seen } = await db.from('stripe_events').insert({ id: event.id, type: event.type })
    if (seen) return seen.code === '23505' ? new Response('seen') : new Response('store', { status: 500 })

    let customer: string | null = null
    let refunded: Stripe.Charge | null = null
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'invoice.paid':
      case 'invoice.payment_failed':
        customer = customerOf(event.data.object as { customer?: string | { id: string } | null })
        break
      case 'charge.refunded': {
        refunded = event.data.object as Stripe.Charge
        customer = customerOf(refunded)
        break
      }
      case 'charge.dispute.created': {
        // A dispute names the charge, and the charge names the customer.
        const dispute = event.data.object as Stripe.Dispute
        const charge = typeof dispute.charge === 'string' ? await api.charges.retrieve(dispute.charge) : dispute.charge
        customer = customerOf(charge)
        console.warn('stripe-webhook dispute opened', dispute.id)
        break
      }
      case 'radar.early_fraud_warning.created': {
        const warning = event.data.object as Stripe.Radar.EarlyFraudWarning
        const charge = typeof warning.charge === 'string' ? await api.charges.retrieve(warning.charge) : warning.charge
        customer = customerOf(charge)
        console.warn('stripe-webhook early fraud warning', warning.id)
        break
      }
    }
    // Whatever happened, read the customer's plans afresh from Stripe and match them.
    try {
      if (customer && refunded) {
        // Only for customers this website knows.
        const { data: known } = await db.from('stripe_customers').select('user_id').eq('customer_id', customer).maybeSingle()
        if (known) await endRefundedPlan(api, customer, refunded)
      }
      if (customer) await sync(api, customer)
    } catch (e) {
      // Forget the event so that Stripe's retry is processed instead of skipped.
      await db.from('stripe_events').delete().eq('id', event.id)
      throw e
    }
    return new Response('ok')
  } catch (e) {
    console.error('stripe-webhook', event.type, e)
    return new Response('error', { status: 500 })
  }
})
