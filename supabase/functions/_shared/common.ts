// Shared by the Stripe functions. Secrets come from the function's settings in
// Supabase (never from this file): STRIPE_SECRET_KEY should be a restricted key.
import Stripe from 'npm:stripe@23.4.0'
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4'

export const SITE = Deno.env.get('SITE_URL') ?? 'https://subtotal.work'

export const cors = {
  'Access-Control-Allow-Origin': SITE,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

export const stripe = () => new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!)

/** The server's own database access. It bypasses row level security, so it stays in these functions. */
export const admin = (): SupabaseClient =>
  createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

/** The signed-in account making the request, or null. */
export async function caller(req: Request) {
  const header = req.headers.get('Authorization') ?? ''
  if (!header.startsWith('Bearer ')) return null
  const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: header } },
    auth: { persistSession: false },
  })
  const { data, error } = await client.auth.getUser()
  return error || !data.user ? null : data.user
}

/** Each plan's Stripe price is found by its lookup key, so no price ID is written into code. */
export const PLANS: Record<string, { lookupKey: string; trialDays: number }> = {
  yearly: { lookupKey: 'subtotal_pro_yearly', trialDays: 30 },
  quarterly: { lookupKey: 'subtotal_pro_quarterly', trialDays: 7 },
  monthly: { lookupKey: 'subtotal_pro_monthly', trialDays: 7 },
}

/**
 * While the server holds a Stripe test key, payment pages take test cards, so
 * only the test accounts listed in TEST_EMAILS (comma separated, in the
 * function's settings) may start a plan. Nobody else can get Pro with a test
 * card. With a live key everyone may.
 */
export function mayBuy(email: string | undefined): boolean {
  if (!/^(sk|rk)_test_/.test(Deno.env.get('STRIPE_SECRET_KEY') ?? '')) return true
  const testers = (Deno.env.get('TEST_EMAILS') ?? '').toLowerCase().split(',').map((e) => e.trim()).filter(Boolean)
  return testers.includes((email ?? '').toLowerCase())
}
