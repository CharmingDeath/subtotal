// Keeps an account's Pro in step with what Apple says about a purchase made in the app.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4'
import type { AppleTransaction } from './apple.ts'

/** Makes the account's Apple grant match its purchases on record. Other grants are never touched. */
async function match(db: SupabaseClient, userId: string) {
  const { data: best, error } = await db.from('apple_purchases').select('product_id, expires_at')
    .eq('user_id', userId).gt('expires_at', new Date().toISOString()).order('expires_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw error
  const { data: grant } = await db.from('pro_grants').select('source').eq('user_id', userId).maybeSingle()
  if (grant && grant.source !== 'apple') return // a hand-made grant or a website plan already gives Pro
  if (!best) {
    await db.from('pro_grants').delete().eq('user_id', userId).eq('source', 'apple')
    return
  }
  const { error: failed } = await db.from('pro_grants').upsert({
    user_id: userId, reason: 'apple', source: 'apple', plan: best.product_id, expires_at: best.expires_at,
  })
  if (failed) throw failed
}

/**
 * Records one purchase for an account and updates its Pro. One Apple purchase unlocks one
 * Subtotal account at a time: if another account held it, that account loses it.
 */
export async function record(db: SupabaseClient, userId: string, t: AppleTransaction, until: Date | null) {
  const id = t.originalTransactionId!
  const { data: before } = await db.from('apple_purchases').select('user_id').eq('original_transaction_id', id).maybeSingle()
  const { error } = await db.from('apple_purchases').upsert({
    original_transaction_id: id, user_id: userId, product_id: t.productId, environment: t.environment ?? null,
    expires_at: until ? until.toISOString() : null, updated_at: new Date().toISOString(),
  })
  if (error) throw error
  if (before && before.user_id !== userId) await match(db, before.user_id)
  await match(db, userId)
}

/** The account a purchase is on record for, or null. */
export async function ownerOf(db: SupabaseClient, originalTransactionId: string): Promise<string | null> {
  const { data } = await db.from('apple_purchases').select('user_id').eq('original_transaction_id', originalTransactionId).maybeSingle()
  return data?.user_id ?? null
}
