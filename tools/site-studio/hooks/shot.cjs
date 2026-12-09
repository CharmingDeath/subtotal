// Screenshots both pages of the site as small JPEGs for the preview pane:
// node shot.cjs <html file> <out dir> <max bytes per picture>
// Writes phone-1/desktop-1 (create account) and phone-2/desktop-2 (account, sample data).
const { chromium } = require('playwright')
const fs = require('fs')
const [html, out, maxArg] = process.argv.slice(2)
const MAX = +maxArg || 18000
const KINDS = [
  { name: 'phone', viewport: { width: 390, height: 844 }, scales: [0.8, 0.65, 0.5] },
  { name: 'desktop', viewport: { width: 1280, height: 800 }, scales: [0.5, 0.42, 0.35] },
]
async function shoot(p) {
  let buf
  for (const q of [60, 45, 32, 24]) {
    buf = await p.screenshot({ type: 'jpeg', quality: q })
    if (buf.length <= MAX) break
  }
  return buf
}
;(async () => {
  const b = await chromium.launch()
  const done = {}
  for (const k of KINDS) {
    let one, two
    for (const scale of k.scales) {
      const ctx = await b.newContext({ viewport: k.viewport, deviceScaleFactor: scale, colorScheme: 'light', locale: 'en-GB' })
      const p = await ctx.newPage()
      await p.goto('file://' + html)
      await p.waitForTimeout(400)
      await p.evaluate(() => document.activeElement && document.activeElement.blur())
      one = await shoot(p)
      // Page 2: open the account page with sample data (the preview link, shown even once accounts are live).
      try {
        await p.evaluate(() => { const d = document.getElementById('demoBtn'); if (d) d.hidden = false })
        await p.click('#demoBtn', { timeout: 3000 })
        await p.waitForTimeout(800)
        two = await shoot(p)
      } catch (e) { two = null }
      await ctx.close()
      if (one.length <= MAX && (!two || two.length <= MAX)) break
    }
    fs.writeFileSync(`${out}/${k.name}-1.jpg`, one)
    if (two) fs.writeFileSync(`${out}/${k.name}-2.jpg`, two)
    else try { fs.unlinkSync(`${out}/${k.name}-2.jpg`) } catch (e) {}
    done[k.name] = [one.length, two ? two.length : 0]
  }
  await b.close()
  console.log(JSON.stringify(done))
})().catch(e => { console.error(String((e && e.message) || e)); process.exit(1) })
