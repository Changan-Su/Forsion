// Selected table cell × IME composition: npm run check:dbgridime
// Typing on a selected cell (not being edited) must start the edit with the committed Chinese text. The
// romanization must never reach the store, the Return that confirms a candidate must not leave the cell,
// and a cancelled composition must keep the old value. CDP composition approximates a real IME.
const fs = require('fs'), os = require('os'), path = require('path')
const { chromium } = require('playwright-core')
function chromiumPath() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.readdirSync(root).filter(x => x.startsWith('chromium-')).sort().reverse()) {
    const p = path.join(root, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
    if (fs.existsSync(p)) return p
  }
  throw Error('Chromium missing; set CHROMIUM_EXE')
}
const URL = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const DB = '任务.db'
let failed = 0
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`) }

async function main() {
  const browser = await chromium.launch({ executablePath: chromiumPath(), headless: true })
  const p = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 960 } })
  const errors = []; p.on('pageerror', e => errors.push(e.message))
  try {
    await p.goto(`${URL}?dbdemo`, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('[data-db-cell]')
    await p.evaluate((db) => {
      const w = window
      Object.assign(w.amadeus ?? (w.amadeus = {}), { writeDatabase: () => Promise.resolve() })
      w.__names = []
      w.__dbStore.getState().mutate(db, d => ({ ...d,
        columns: [{ id: 'name', name: '名称', type: 'text' }, { id: 'memo', name: '备注', type: 'text' }],
        rows: ['a', 'b', 'c', 'd'].map(id => ({ id, cells: { name: id.toUpperCase(), memo: 'old-' + id }, body: '' })),
        views: [{ id: 'v1', name: '表格', type: 'table' }],
      }))
      w.__dbStore.subscribe(s => { for (const r of s.entries[db]?.data?.rows ?? []) w.__names.push(String(r.cells.memo ?? '')) })
    }, DB)
    const memo = (row) => p.locator(`[data-row="${row}"] [data-db-cell="memo"]`)
    const stored = (row) => p.evaluate(({ db, row }) => window.__dbStore.getState().entries[db].data.rows.find(r => r.id === row)?.cells.memo ?? '', { db: DB, row })
    const cdp = await p.context().newCDPSession(p)
    const compose = async (text) => { await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }); await p.waitForTimeout(80) }
    const commit = async (text) => { await cdp.send('Input.insertText', { text }); await p.waitForTimeout(80) }
    // Return moves the selection down, and clicking a selected cell edits it: clear the selection first.
    const select = async (row) => { await p.keyboard.press('Escape'); await memo(row).click(); await p.waitForTimeout(150) }

    await select('a')
    check('one click selects without editing', await memo('a').locator('.amx-db-input').count() === 0)
    for (const text of ['z', 'zhong', 'zhongwen']) await compose(text)
    check('the composition is not stored', await stored('a') === 'old-a', await stored('a'))
    await commit('中文'); await commit('字')
    await p.keyboard.press('Enter'); await p.waitForTimeout(300)
    check('Chinese typed on a selected cell replaces it in full', await stored('a') === '中文字', await stored('a'))

    // The Return that picks a candidate reaches the page as keyCode 229 while composing.
    await select('b'); await compose('hao')
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 })
    await p.waitForTimeout(120)
    check('Return while composing does not commit or move on', await stored('b') === 'old-b', await stored('b'))
    await commit('好'); await p.keyboard.press('Enter'); await p.waitForTimeout(300)
    check('the chosen candidate is stored', await stored('b') === '好', await stored('b'))

    await select('c'); await compose('quxiao'); await compose('')
    await p.keyboard.press('Escape'); await p.waitForTimeout(300)
    check('a cancelled composition keeps the old value', await stored('c') === 'old-c', await stored('c'))

    // Leaving mid-composition: the other cell is untouched and no error is thrown.
    await select('d'); await compose('likai'); await memo('a').click(); await p.waitForTimeout(400)
    const left = await stored('d')
    check('leaving mid-composition keeps the letters in the cell they were typed in', left === 'likai', left)
    check('other cells keep their values', await stored('a') === '中文字' && await stored('b') === '好' && await stored('c') === 'old-c')
    const names = await p.evaluate(() => window.__names)
    check('romanization never reached the store', !names.some(v => /zhong|hao|quxiao/.test(v)), names.filter(v => /zhong|hao|quxiao/.test(v)).slice(0, 3).join(','))
    check('no page errors', errors.length === 0, errors.join(' | '))
  } finally { await browser.close() }
  if (failed) process.exit(1)
}
main().catch(e => { console.error(e); process.exit(1) })
