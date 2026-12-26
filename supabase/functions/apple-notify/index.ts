// Apple tells this function whenever a plan bought in the app renews, fails to renew, is
// refunded or ends (App Store Server Notifications, version 2). It keeps the website's Pro in
// step for purchases the app has already put on record. Deploy with verify_jwt off: Apple
// signs its notices instead, and each one is checked against Apple's certificates.
import { admin } from '../_shared/common.ts'
import { type AppleTransaction, BUNDLE_ID, isProPurchase, NotFromApple, proUntil, readAppleJWS } from '../_shared/apple.ts'
import { ownerOf, record } from '../_shared/apple_grant.ts'

type Notice = {
  notificationType?: string
  notificationUUID?: string
  data?: { bundleId?: string; signedTransactionInfo?: string; signedRenewalInfo?: string }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method', { status: 405 })
  let notice: Notice, t: AppleTransaction, graceEnds: number | undefined
  try {
    const { signedPayload } = await req.json().catch(() => ({}))
    notice = await readAppleJWS<Notice>(signedPayload)
    if (notice.data?.bundleId !== BUNDLE_ID || !notice.notificationUUID) return new Response('not ours', { status: 400 })
    if (!notice.data.signedTransactionInfo) return new Response('ok') // a notice about something other than a purchase
    t = await readAppleJWS<AppleTransaction>(notice.data.signedTransactionInfo)
    if (notice.data.signedRenewalInfo) {
      const renewal = await readAppleJWS<{ gracePeriodExpiresDate?: number }>(notice.data.signedRenewalInfo)
      graceEnds = renewal.gracePeriodExpiresDate
    }
  } catch (e) {
    if (e instanceof NotFromApple) return new Response('bad signature', { status: 400 })
    console.error('apple-notify', e)
    return new Response('error', { status: 500 })
  }
  try {
    const db = admin()
    // Apple can deliver a notice more than once. A second copy is acknowledged and skipped.
    const { error: seen } = await db.from('apple_events').insert({ id: notice.notificationUUID, type: notice.notificationType ?? null })
    if (seen) return seen.code === '23505' ? new Response('seen') : new Response('store', { status: 500 })
    try {
      const owner = isProPurchase(t) ? await ownerOf(db, t.originalTransactionId!) : null
      // A purchase no account has put on record yet unlocks nothing; the app records it when it next opens.
      if (owner) await record(db, owner, t, proUntil(t, new Date(), graceEnds))
    } catch (e) {
      // Forget the notice so that Apple's retry is processed instead of skipped.
      await db.from('apple_events').delete().eq('id', notice.notificationUUID)
      throw e
    }
    return new Response('ok')
  } catch (e) {
    console.error('apple-notify', notice.notificationType, e)
    return new Response('error', { status: 500 })
  }
})
