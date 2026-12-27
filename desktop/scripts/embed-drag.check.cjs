// node scripts/e2e-editor.cjs --check=embed-drag
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const note = 'Notes.md'
const markdown = 'Before\n\n![[Work.db]]\n\nAfter\n'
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
    }, { note, markdown, db })

    const lanes = page.locator('.unified-body .ProseMirror .unified-embed .amx-db-lane')
    const lane = (name) => lanes.filter({ has: page.locator('.amx-db-lane-head .amx-db-chip', { hasText: name }) })
    const open = lane('Open'), done = lane('Done')
    const card = open.locator('.amx-db-card', { hasText: 'First' })
    await card.waitFor()
    await done.locator('.amx-db-card', { hasText: 'Second' }).waitFor()
    const before = await page.evaluate(() => window.__upage.probe.view().state.doc.toJSON())
    await card.dragTo(done.locator('.amx-db-lane-head'))
    await done.locator('.amx-db-card', { hasText: 'First' }).waitFor()
    assert.equal(await open.locator('.amx-db-card').count(), 0)
    assert.equal(await done.locator('.amx-db-card').count(), 2)

    const saved = await page.evaluate(async (note) => {
      const { vault, lifecycle, probe, writes } = window.__upage
      await window.__dbStore.getState().flushAll(true)
      await lifecycle.flushUnifiedPath(note, true)
      return {
        rows: JSON.parse(vault.get('Work.db')).rows,
        doc: probe.view().state.doc.toJSON(),
        text: vault.get(note),
        writes: writes.filter((w) => w.path === note).length,
      }
    }, note)
    assert.deepEqual(saved.rows, [{ id: 'r1', cells: { title: 'First', status: 'Done' } }, db.rows[1]])
    assert.deepEqual(saved.doc, before)
    assert.equal(saved.text, markdown)
    assert.equal(saved.writes, 0)
    console.log('PASS  嵌入看板跨组拖卡，分组值写回 .db，笔记正文未改动')
  } finally {
    await browser.close()
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
