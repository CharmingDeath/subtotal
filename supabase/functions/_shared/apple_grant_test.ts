// Run with: deno test supabase/functions/_shared/apple_grant_test.ts
// Uses a small stand-in for the database, holding just the two tables these rules touch.
import { ownerOf, record } from './apple_grant.ts'

type Row = Record<string, unknown>
const keys: Record<string, string> = { apple_purchases: 'original_transaction_id', pro_grants: 'user_id' }

function fakeDb(tables: Record<string, Row[]>) {
  const from = (name: string) => {
    const rows = () => (tables[name] ??= [])
    let filters: ((r: Row) => boolean)[] = [], sort: ((a: Row, b: Row) => number) | null = null, deleting = false
    const q = {
      select: (_: string) => q,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q },
      gt: (k: string, v: string) => { filters.push((r) => r[k] != null && String(r[k]) > v); return q },
      order: (k: string, o: { ascending: boolean }) => { sort = (a, b) => (String(a[k]) < String(b[k]) ? -1 : 1) * (o.ascending ? 1 : -1); return q },
      limit: (_: number) => q,
      maybeSingle: () => {
        let found = rows().filter((r) => filters.every((f) => f(r)))
        if (sort) found = [...found].sort(sort)
        return Promise.resolve({ data: found[0] ?? null, error: null })
      },
      upsert: (row: Row) => {
        const key = keys[name], at = rows().findIndex((r) => r[key] === row[key])
        if (at >= 0) rows()[at] = { ...rows()[at], ...row }; else rows().push({ ...row })
        return Promise.resolve({ error: null })
      },
      delete: () => { deleting = true; return q },
      then: (done: (v: { error: null }) => unknown) => {
        if (deleting) tables[name] = rows().filter((r) => !filters.every((f) => f(r)))
        return Promise.resolve({ error: null }).then(done)
      },
    }
    return q
  }
  // deno-lint-ignore no-explicit-any
  return { from } as any
}

function assert(ok: unknown, what: string) { if (!ok) throw new Error('expected: ' + what) }
const day = 86400 * 1000
const tx = (id: string, product = 'work.subtotal.app.pro.yearly') => ({ originalTransactionId: id, productId: product, environment: 'Production' })
const soon = () => new Date(Date.now() + 10 * day)

Deno.test('a live purchase gives its account Pro until the purchase ends', async () => {
  const t: Record<string, Row[]> = {}; const db = fakeDb(t); const until = soon()
  await record(db, 'anna', tx('1'), until)
  assert(t.pro_grants.length === 1 && t.pro_grants[0].user_id === 'anna' && t.pro_grants[0].source === 'apple', 'one Apple grant for the account')
  assert(t.pro_grants[0].expires_at === until.toISOString() && t.pro_grants[0].plan === 'work.subtotal.app.pro.yearly', 'the grant to carry the end date and the plan')
  assert(await ownerOf(db, '1') === 'anna', 'the purchase to be on record for the account')
})

Deno.test('a renewal moves the end date on, and an ended or refunded purchase removes Pro', async () => {
  const t: Record<string, Row[]> = {}; const db = fakeDb(t)
  await record(db, 'anna', tx('1'), soon())
  const later = new Date(Date.now() + 40 * day)
  await record(db, 'anna', tx('1'), later)
  assert(t.pro_grants[0].expires_at === later.toISOString() && t.apple_purchases.length === 1, 'the same purchase to be updated, not doubled')
  await record(db, 'anna', tx('1'), null)
  assert(t.pro_grants.length === 0, 'Pro to be removed once the purchase gives none')
})

Deno.test('a hand-made grant or a website plan is never touched', async () => {
  for (const source of ['manual', 'stripe']) {
    const t: Record<string, Row[]> = { pro_grants: [{ user_id: 'anna', source, reason: source, expires_at: null }] }; const db = fakeDb(t)
    await record(db, 'anna', tx('1'), soon())
    assert(t.pro_grants.length === 1 && t.pro_grants[0].source === source, `the ${source} grant to stay as it was`)
    await record(db, 'anna', tx('1'), null)
    assert(t.pro_grants.length === 1 && t.pro_grants[0].source === source, `the ${source} grant to survive the Apple purchase ending`)
  }
})

Deno.test('one purchase unlocks one account at a time', async () => {
  const t: Record<string, Row[]> = {}; const db = fakeDb(t)
  await record(db, 'anna', tx('1'), soon())
  await record(db, 'ben', tx('1'), soon())
  assert(await ownerOf(db, '1') === 'ben', 'the purchase to move to the account that used it last')
  assert(t.pro_grants.length === 1 && t.pro_grants[0].user_id === 'ben', 'only that account to have Pro')
})

Deno.test('with two purchases the later end date counts, and losing one keeps the other', async () => {
  const t: Record<string, Row[]> = {}; const db = fakeDb(t)
  const near = new Date(Date.now() + 5 * day), far = new Date(Date.now() + 300 * day)
  await record(db, 'anna', tx('1', 'work.subtotal.app.pro.monthly'), near)
  await record(db, 'anna', tx('2'), far)
  assert(t.pro_grants[0].expires_at === far.toISOString() && t.pro_grants[0].plan === 'work.subtotal.app.pro.yearly', 'the longer purchase to set the grant')
  await record(db, 'anna', tx('2'), null)
  assert(t.pro_grants.length === 1 && t.pro_grants[0].expires_at === near.toISOString(), 'the remaining purchase to keep Pro on')
})
