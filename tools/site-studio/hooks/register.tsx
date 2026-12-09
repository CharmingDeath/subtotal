import { atom, read, update } from 'claude-code'
import type { Register, EngineInterface as Engine } from 'claude-code'
import type { Shot, CodeView, EditState } from '../types'

const FILE = '/home/user/subscriptions/index.html'
const DRAFT = '/tmp/site-studio/draft.html'
const OUT = '/tmp/site-studio'
const SITE = 'https://claude.ai/artifact/1mKVaarFejxWoLebix8dMx'
const PREVIEW = 'site-preview'
const CODE = 'site-code'
const MAX_BYTES = 18000

const shot = atom({ plugin: 'site-studio', key: 'shot' } as const,
  { phone: '', desktop: '', phone2: '', desktop2: '', at: 0, busy: false, err: '', isDraft: false } as Shot, { shape: 'shot-3' })
const code = atom({ plugin: 'site-studio', key: 'code' } as const, { text: '', at: 0 } as CodeView, { shape: 'code-1' })
const edit = atom({ plugin: 'site-studio', key: 'edit' } as const,
  { on: false, base: '', msg: '', seq: 0 } as EditState, { shape: 'edit-1' })

// Typing lives here, not in state, so each key doesn't redraw the editor.
let draft = ''
let draftDirty = false
let lastInputAt = 0
let lastMtime = 0
let snapping = false
let again = ''

const clock = (ms: number) => ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''

// A screenshot inside a drawn device frame, as SVG (panes in the app draw SVG, not pictures).
function shotSvg(b64: string, W: number, H: number, shownWidth: number): string {
  const h = Math.round(shownWidth * H / W)
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${W} ${H}" width="${shownWidth}" height="${h}">`
    + `<defs><clipPath id="c"><rect width="${W}" height="${H}" rx="${Math.round(W / 40)}"/></clipPath></defs>`
    + `<image width="${W}" height="${H}" clip-path="url(#c)" preserveAspectRatio="xMidYMin slice" href="data:image/jpeg;base64,${b64}" xlink:href="data:image/jpeg;base64,${b64}"/>`
    + `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="${Math.round(W / 40)}" fill="none" stroke="#d1d1d6"/></svg>`
}
const phoneSvg = (b64: string) => shotSvg(b64, 390, 844, 170)
const desktopSvg = (b64: string) => shotSvg(b64, 1280, 800, 368)

async function snap($: Engine, src: string) {
  if (snapping) { again = src; return }
  snapping = true
  try {
    let file = src
    while (file) {
      again = ''
      await update($, shot, s => ({ ...s, busy: true }))
      const r = await $.process.run(['node', `${$.plugin.root}/hooks/shot.cjs`, file, OUT, String(MAX_BYTES)], { timeoutMs: 90000 })
      if (r.exitCode !== 0) {
        await update($, shot, s => ({ ...s, busy: false, err: (r.stderr || 'screenshot failed').slice(0, 200) }))
      } else {
        const p = await $.fs.read(`${OUT}/phone-1.jpg`, { as: 'bytes' })
        const d = await $.fs.read(`${OUT}/desktop-1.jpg`, { as: 'bytes' })
        const p2 = (await $.fs.exists(`${OUT}/phone-2.jpg`)) ? (await $.fs.read(`${OUT}/phone-2.jpg`, { as: 'bytes' })).base64 : ''
        const d2 = (await $.fs.exists(`${OUT}/desktop-2.jpg`)) ? (await $.fs.read(`${OUT}/desktop-2.jpg`, { as: 'bytes' })).base64 : ''
        const at = await $.clock.now()
        const isDraft = file === DRAFT
        await update($, shot, s => ({ ...s, phone: p.base64, desktop: d.base64, phone2: p2, desktop2: d2, at, busy: false, err: '', isDraft }))
      }
      file = again
    }
  } catch (err) {
    await update($, shot, s => ({ ...s, busy: false, err: String(err).slice(0, 200) }))
  } finally { snapping = false }
}

async function tick($: Engine, force = false) {
  try {
    // Unsaved typing in the Code pane: preview it once typing pauses.
    if (draftDirty && Date.now() - lastInputAt > 700) {
      draftDirty = false
      await $.fs.write(DRAFT, draft)
      void snap($, DRAFT)
    }
    const st = await $.fs.stat(FILE)
    if (!force && st.mtimeMs === lastMtime) return
    lastMtime = st.mtimeMs
    const text = await $.fs.read(FILE)
    await update($, code, () => ({ text, at: st.mtimeMs }))
    const ed = await read($, edit)
    if (!ed.on || force) void snap($, FILE)
  } catch (err) {
    await update($, shot, s => ({ ...s, err: 'Can’t read the site file: ' + String(err).slice(0, 120) }))
  }
}

async function save($: Engine, publish: boolean) {
  const ed = await read($, edit)
  const disk = await $.fs.read(FILE)
  if (disk !== ed.base && ed.msg !== 'conflict') {
    await update($, edit, s => ({ ...s, msg: 'conflict' }))
    return
  }
  await $.fs.write(FILE, draft)
  draftDirty = false
  await update($, edit, s => ({ ...s, on: false, msg: '' }))
  await tick($, true)
  if (publish) {
    await $.prompt.submit({ text: 'I edited the website code myself in the Code pane and saved it to index.html. Please publish it to the live site (keep my changes as they are), and tell me if you spot anything broken.' })
  } else {
    $.ui.toast('Saved. Use Save & publish when you want the live site updated.')
  }
}

async function cancelEdit($: Engine) {
  draft = ''
  draftDirty = false
  await update($, edit, s => ({ ...s, on: false, msg: '' }))
  void snap($, FILE)
}

async function startEdit($: Engine) {
  const c = await read($, code)
  draft = c.text
  await update($, edit, s => ({ on: true, base: c.text, msg: '', seq: s.seq + 1 }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'preview', description: 'Show the website preview pane' })
    await $.command.register({ name: 'code', description: 'Show the website code pane' })
    void $.ui.open({ id: PREVIEW, title: 'Preview' })
    void $.ui.open({ id: CODE, title: 'Code' })
    lastMtime = 0
    void tick($)
    $.clock.every(1000, () => { void tick($) })
    return started
  })

  on('command.run', { command: 'preview' }, async $ => {
    await $.ui.open({ id: PREVIEW, title: 'Preview', focus: true })
    return { text: 'Preview pane opened.' }
  })
  on('command.run', { command: 'code' }, async $ => {
    await $.ui.open({ id: CODE, title: 'Code', focus: true })
    return { text: 'Code pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PREVIEW }, async ($, e) => {
    const s = await read($, shot)
    const line = s.busy ? 'Updating…'
      : s.err ? 'Preview problem: ' + s.err
      : s.at ? `Live · updated ${clock(s.at)}${s.isDraft ? ' · showing your unsaved edits' : ''}`
      : 'Taking the first pictures…'
    if (e.surface === 'terminal') {
      const { Box, Text, Link } = $.ui.resolve(e)
      return (
        <Box flexDirection="column" gap={1}>
          <Text>{line}</Text>
          <Link href={SITE} label="Open the live site" />
        </Box>
      )
    }
    const { Box, Text, Button, Link, Svg } = $.ui.resolve(e)
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
          <Button key="refresh" label="Refresh" variant="secondary" onPress={() => tick($, true)} />
          <Link href={SITE} label="Open live site" />
          <Text dimColor>{line}</Text>
        </Box>
        {s.phone
          ? (
            <Box flexDirection="column" gap={2}>
              <Box flexDirection="column" gap={1}>
                <Text bold>Page 1 · Create account</Text>
                <Box flexDirection="row" gap={2} flexWrap="wrap" alignItems="flex-start">
                  <Box flexDirection="column" gap={1}><Text dimColor>Phone</Text><Svg source={phoneSvg(s.phone)} alt="Create account page on a phone" /></Box>
                  <Box flexDirection="column" gap={1}><Text dimColor>Desktop</Text><Svg source={desktopSvg(s.desktop)} alt="Create account page on a desktop" /></Box>
                </Box>
              </Box>
              <Box flexDirection="column" gap={1}>
                <Text bold>Page 2 · Account (sample data)</Text>
                {s.phone2 && s.desktop2
                  ? (
                    <Box flexDirection="row" gap={2} flexWrap="wrap" alignItems="flex-start">
                      <Box flexDirection="column" gap={1}><Text dimColor>Phone</Text><Svg source={phoneSvg(s.phone2)} alt="Account page on a phone" /></Box>
                      <Box flexDirection="column" gap={1}><Text dimColor>Desktop</Text><Svg source={desktopSvg(s.desktop2)} alt="Account page on a desktop" /></Box>
                    </Box>
                  )
                  : <Text dimColor>Couldn’t open page 2 for a picture.</Text>}
              </Box>
            </Box>
          )
          : <Text dimColor>No pictures yet.</Text>}
        <Text dimColor>These are pictures that redraw on every change. To tap and type in the site, open the live site.</Text>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: CODE }, async ($, e) => {
    const { Box, Text, Button, Code, Input } = $.ui.resolve(e)
    const c = await read($, code)
    const ed = await read($, edit)
    const lines = c.text ? c.text.split('\n').length : 0
    if (!ed.on) {
      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
            <Button key="edit" label="Edit code" variant="primary" onPress={() => startEdit($)} />
            <Text dimColor>index.html · {String(lines)} lines · saved {clock(c.at)}</Text>
          </Box>
          {c.text ? <Code source={c.text} language="html" startLine={1} wrap="truncate-end" /> : <Text dimColor>Loading the code…</Text>}
        </Box>
      )
    }
    const rows = Math.max(6, (e.props.scroll?.bodyRows ?? 40) - 6)
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
          <Button key="save" label="Save" variant="primary" onPress={() => save($, false)} />
          <Button key="pub" label="Save & publish" variant="secondary" onPress={() => save($, true)} />
          <Button key="cancel" label="Cancel" variant="secondary" onPress={() => cancelEdit($)} />
        </Box>
        {ed.msg === 'conflict'
          ? <Text color="red">Claude changed the file while you were editing. Saving now replaces those changes with yours. Press Save again to do that, or Cancel to keep them.</Text>
          : <Text dimColor>Editing index.html. The Preview follows your typing live. Enter saves; for a new line use the same key as in the chat box.</Text>}
        <Input key={'src-' + ed.seq} label="" value={ed.base} rows={rows} submitLabel="save" autoFocus
          onInput={v => { draft = v; draftDirty = true; lastInputAt = Date.now() }}
          onSubmit={v => { draft = v; void save($, false) }} />
      </Box>
    )
  })
}
