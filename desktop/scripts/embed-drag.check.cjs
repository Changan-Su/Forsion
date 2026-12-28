// 笔记里嵌的看板,真鼠标拖卡:换组写回 .db;松在正文上什么都不做。happy-dom 没有浏览器自己往可编辑区插入拖放内容这一步,只能在这里验。
// HARNESS_URL=http://localhost:5199/harness.html node scripts/e2e-editor.cjs --check=embed-drag
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const note = 'Notes.md'
const markdown = 'Start\n\nBefore\n\nMiddle\n\n![[Work.db]]\n\nAfter\n'
const db = {
  version: 2, name: 'Work',
  columns: [
    { id: 'title', name: 'Title', type: 'text' },
    { id: 'status', name: 'Status', type: 'select', options: ['Open', 'Done'] },
  ],
  views: [{ id: 'board', name: 'Board', type: 'kanban', groupBy: 'status' }],
  rows: [
    { id: 'r1', cells: { title: 'First', status: 'Open' } },
    { id: 'r2', cells: { title: 'Second', status: 'Done' } },
  ],
}

async function main() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    const page = await browser.newPage({ locale: 'zh-CN' })
    const url = new URL(process.env.HARNESS_URL || 'http://localhost:5173/harness.html')
    url.searchParams.set('upage', '1')
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.unified-body .ProseMirror')
    await page.evaluate(({ note, markdown, db }) => {
      window.__upage.vault.set('Work.db', JSON.stringify(db))
      window.__upage.switchFile(note, markdown)
      window.addEventListener('drop', (e) => { window.__dropTypes = Array.from(e.dataTransfer.types) }, true)
    }, { note, markdown, db })

    const lanes = page.locator('.unified-body .ProseMirror .unified-embed .amx-db-lane')
    const lane = (name) => lanes.filter({ has: page.locator('.amx-db-lane-head .amx-db-chip', { hasText: name }) })
    const open = lane('Open'), done = lane('Done')
    const first = (group) => group.locator('.amx-db-card', { hasText: 'First' })
    await first(open).waitFor()
    await done.locator('.amx-db-card', { hasText: 'Second' }).waitFor()
    const before = await page.evaluate(() => window.__upage.probe.view().state.doc.toJSON())

    const check = async (status) => {
      const saved = await page.evaluate(async (note) => {
        const { vault, lifecycle, probe, writes } = window.__upage
        await window.__dbStore.getState().flushAll(true)
        await lifecycle.flushUnifiedPath(note, true)
        const types = window.__dropTypes
        window.__dropTypes = null
        return {
          types,
          rows: JSON.parse(vault.get('Work.db')).rows,
          doc: probe.view().state.doc.toJSON(),
          text: vault.get(note),
          writes: writes.filter((w) => w.path === note).length,
        }
      }, note)
      assert.deepEqual(saved.types, ['application/x-forsion-db-row']) // null = 没真的松手过,下面几条就都不算数
      assert.deepEqual(saved.rows, [{ id: 'r1', cells: { title: 'First', status } }, db.rows[1]])
      assert.deepEqual(saved.doc, before)
      assert.equal(saved.text, markdown)
      assert.equal(saved.writes, 0)
    }
    const move = async (from, to, status) => {
      await first(from).dragTo(to.locator('.amx-db-lane-head'), { steps: 12 })
      await first(to).waitFor()
      assert.equal(await first(from).count(), 0)
      await check(status)
    }
    // 按下鼠标会改浏览器选区,所以在起拖那一刻才设跨段选区。
    const crossSelectOnDragStart = (card) => card.evaluate((el) => {
      el.addEventListener('dragstart', () => {
        const view = window.__upage.probe.view()
        const { doc, selection, tr } = view.state
        const TextSelection = selection.constructor.atStart(doc).constructor
        view.dispatch(tr.setSelection(TextSelection.create(doc, 1, doc.firstChild.nodeSize + 2)))
      }, { once: true })
      window.addEventListener('drop', () => {
        const { $from, $to } = window.__upage.probe.view().state.selection
        window.__crossAtDrop = !$from.sameParent($to)
      }, { capture: true, once: true })
    })
    const crossed = async () => {
      assert.equal(await page.evaluate(() => window.__crossAtDrop), true)
      await page.evaluate(() => { window.__crossAtDrop = null })
    }

    await move(open, done, 'Done')
    await crossSelectOnDragStart(first(done))
    await move(done, open, 'Open')
    await crossed()

    const body = page.locator('.unified-body .ProseMirror > p', { hasText: 'After' })
    await first(open).dragTo(body, { steps: 12 })
    await check('Open')
    await crossSelectOnDragStart(first(open))
    await first(open).dragTo(body, { steps: 12 })
    await crossed()
    await check('Open')
    console.log('PASS  嵌入看板拖卡换组写回 .db;松在正文上,笔记和表都没变')
  } finally {
    await browser.close()
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
