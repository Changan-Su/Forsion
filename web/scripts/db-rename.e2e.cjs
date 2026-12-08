// Built Web, production editor and cloud bridge, isolated HTTP vault. Run after npm run build.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const path = require('node:path')
const { chromium } = require('../../desktop/node_modules/playwright-core')
const { findChromium } = require('../../desktop/scripts/lib/find-chromium.cjs')
const { startPreview } = require('../../mobile/scripts/lib/preview.cjs')
const { startStubEngine } = require('../../desktop/scripts/lib/stub-engine.cjs')

async function main() {
  const note = 'Draft.md'
  const files = new Map()
  const folders = new Set(['Draft.fd', 'Assets'])
  let rejectNoteRewrite = false
  let seq = 0
  const save = (path, content) => {
    const file = { path, id: files.get(path)?.id ?? 'file-' + (seq + 1), content, kind: path.endsWith('.md') ? 'page' : 'db', seq: ++seq,
      hash: createHash('sha256').update(content).digest('hex') }
    files.set(path, file)
    return file
  }
  save(note, 'First paragraph\n\n[[Assets/source.pdf#page=2|Source]]\n')
  save('Assets/source.pdf', 'fixture PDF').kind = 'asset'
  save('Panel.dashboard.md', 'Dashboard fixture\n')
  const preview = await startPreview(path.join(__dirname, '..'))
  const stub = await startStubEngine({})
  const browser = await chromium.launch({ executablePath: findChromium() })
  const ctx = await browser.newContext({ locale: 'zh-CN' })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  try {
    await preview.ready()
    const origin = new URL(preview.url).origin
    await ctx.addInitScript(() => {
      localStorage.setItem('forsion_token', 'fixture.' + btoa(JSON.stringify({ userId: 'db-test' })) + '.fixture')
      localStorage.setItem('forsion_tangu_onboarding_done', '1')
      localStorage.setItem('tangu_locale', 'zh')
      window.__FORSION_PRODUCT_RUNTIME__ = { id: 'db-test', displayName: 'Forsion', defaultSpace: 'amadeus', spaces: [],
        nativeFeatures: ['tangu', 'amadeus'], market: false, agentBackend: false, onboarding: false }
    })
    await ctx.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url())
      if (u.origin !== origin) return route.abort()
      if (!u.pathname.startsWith('/api/')) return route.continue()
      const p = u.pathname.slice(4)
      const send = (json, status = 200) => route.fulfill({ json, status })
      if (p === '/auth/me' || p === '/brain/users/me') return send({ userId: 'db-test', username: 'db-test', tokenValid: true })
      if (p === '/auth/region') return send({ country: 'GB' })
      if (p === '/amadeus/libraries') return send({ libraries: [{ id: 'default', kind: 'default', vaultId: 'default', prefix: 'Amadeus/', name: 'Fixture' }] })
      if (p === '/amadeus/vaults') return send({ vaults: [{ id: 'default', name: 'Fixture', lastChangeSeq: seq }] })
      if (p.endsWith('/tree')) return send({ pages: [...files.values()].filter(f => f.kind === 'page').map(f => f.path), folders: [...folders],
        files: [...files.values()].filter(f => f.kind !== 'page').map(f => ({ path: f.path, size: f.content.length })), seq })
      if (p.endsWith('/file')) {
        if (req.method() === 'GET') {
          const file = files.get(u.searchParams.get('path'))
          return file ? send(file) : send({}, 404)
        }
        const b = req.postDataJSON(), f = files.get(b.path)
        if (rejectNoteRewrite && b.path === note && b.content.includes('![[Archive.db]]')) return send({}, 503)
        if (b.baseSeq !== (f?.seq ?? 0) || (b.expectedHash && b.expectedHash !== f?.hash))
          return send({ code: 'CONFLICT', seq: f?.seq, content: f?.content }, 409)
        return send(save(b.path, b.content))
      }
      if (p.endsWith('/folders/rename')) {
        const { path: from, newName: to } = req.postDataJSON()
        folders.delete(from)
        folders.add(to)
        for (const [key, f] of [...files]) {
          if (!key.startsWith(from + '/')) continue
          const next = to + key.slice(from.length)
          files.delete(key)
          files.set(next, { ...f, path: next })
        }
        return send({ path: to })
      }
      if (p.endsWith('/move')) {
        const { from, to } = req.postDataJSON(), f = files.get(from)
        if (!f) return send({}, 404)
        if (files.has(to)) return send({ code: 'EXISTS' }, 409)
        files.delete(from)
        files.set(to, { ...f, path: to })
        return send({ path: to, seq: f.seq })
      }
      if (p.endsWith('/ref-candidates')) return send({ files: [files.get(note)] })
      if (p.endsWith('/replace-candidates')) return send({ paths: [...files.values()].filter(f => f.kind === 'page' && f.content.includes(req.postDataJSON().query)).map(f => f.path) })
      if (p.endsWith('/asset-token')) return send({ token: 'fixture', ttlSec: 300 })
      if (/\/(page-props|tags|search)$/.test(p)) return send([])
      if (/\/(events|stream)$/.test(p)) return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' })
      if (p.startsWith('/amadeus/')) return send({})
      return route.fulfill({ response: await route.fetch({ url: stub.url + p + u.search }) })
    })
    const openNote = async () => {
      await page.goto(preview.url + '?ui=desktop&vault=default&note=Draft.md')
      await page.locator('.amx-tree').getByText('Draft', { exact: true }).click()
      await page.locator('.unified-body .ProseMirror').getByText('First paragraph', { exact: true }).waitFor()
    }
    await openNote()
    await page.getByText('First paragraph', { exact: true }).last().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('New text before rename')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/')
    await page.locator('.slash-menu').getByText('多维表', { exact: true }).click()
    const title = page.locator('input.amx-db-name')
    await title.waitFor()
    const cell = page.locator('[data-db-cell]').first()
    await cell.locator('.amx-db-value-display').click()
    await cell.locator('input').fill('Keep this row')
    await page.keyboard.press('Enter')
    await title.fill('Projects')
    await title.press('Enter')
    await page.waitForFunction(() => document.querySelector('.unified-body .ProseMirror')?.textContent.includes('![[Projects.db]]'))
    await page.getByText('Keep this row', { exact: true }).waitFor()
    assert.match(files.get(note).content, /New text before rename/)
    assert.match(files.get(note).content, /!\[\[Projects\.db\]\]/)
    assert.equal([...files.values()].filter(f => f.kind === 'db').length, 1)
    await openNote()
    assert.equal(await title.inputValue(), 'Projects')
    await page.getByText('Keep this row', { exact: true }).waitFor()
    const tree = page.locator('.amx-tree')
    await tree.getByText('Assets', { exact: true }).click({ button: 'right' })
    await page.getByText('重命名', { exact: true }).last().click()
    const prompt = page.locator('.dialog input')
    await prompt.fill('ArchiveFiles')
    await prompt.press('Enter')
    await tree.getByText('ArchiveFiles', { exact: true }).waitFor()
    assert.match(files.get(note).content, /ArchiveFiles\/source\.pdf#page=2\|Source/)
    await tree.getByText(/Panel\.dashboard/).click({ button: 'right' })
    await page.getByText('重命名', { exact: true }).last().click()
    const draft = tree.locator('input.t2s-rename')
    assert.equal(await draft.inputValue(), 'Panel')
    await draft.fill('Overview')
    await draft.press('Enter')
    await tree.getByText(/Overview\.dashboard/).waitFor()
    assert.equal(files.get('Overview.dashboard.md').content, 'Dashboard fixture\n')
    assert.ok(!files.has('Overview.md'))
    rejectNoteRewrite = true
    await title.fill('Archive')
    await title.press('Enter')
    await page.locator('.amx-db-state').filter({ hasText: '多维表文件缺失' }).waitFor()
    assert.match(files.get(note).content, /!\[\[Projects\.db\]\]/)
    assert.match(files.get('Draft.fd/Archive.db').content, /Keep this row/)
    rejectNoteRewrite = false
    save('Metrics.db', JSON.stringify({ version: 2, name: 'Metrics', columns: [
      { id: 'title', name: 'Item', type: 'text' }, { id: 'qty', name: 'Count', type: 'number' },
      { id: 'amount', name: 'Double', type: 'formula', formula: '{Count} * 2' },
    ], rows: [{ id: 'row1', cells: { title: 'Sample row', qty: 7 } }],
    views: [{ id: 'v1', name: 'First', type: 'table' }, { id: 'v2', name: 'Second', type: 'table' }] }))
    save('Editor.md', 'Owner\n\n![[Metrics.db|Second]]')
    save('Reader.md', 'Other note\n\n![[Metrics.db|Second]]\n\n[Read detail](Detail.md#result)')
    save('Detail.md', 'Result body')
    const go = async name => {
      await page.goto(preview.url + '?ui=desktop&vault=default&note=' + name + '.md')
      await tree.getByText(name, { exact: true }).click()
    }
    const waitSaved = async (path, text) => {
      const end = Date.now() + 12000
      while (!files.get(path)?.content.includes(text) && Date.now() < end) await new Promise(r => setTimeout(r, 80))
      assert.ok(files.get(path)?.content.includes(text), 'Expected ' + path + ' to contain ' + text)
    }
    await go('Editor')
    const activeView = page.locator('.amx-db-viewtab[aria-selected="true"]')
    await activeView.filter({ hasText: 'Second' }).click()
    const popName = page.locator('input.amx-db-pop-input').first()
    await popName.fill('Review')
    await popName.press('Enter')
    await waitSaved('Reader.md', '![[Metrics.db|Review]]')
    await go('Reader')
    await activeView.filter({ hasText: 'Review' }).waitFor()
    await page.locator('.amx-db-thbtn').filter({ hasText: 'Count' }).click()
    await popName.fill('Quantity')
    await popName.press('Enter')
    await waitSaved('Metrics.db', '{Quantity} * 2')
    await go('Reader')
    await page.locator('[data-db-cell="amount"]').filter({ hasText: /^14$/ }).waitFor()
    await tree.getByText('Detail', { exact: true }).click({ button: 'right' })
    await page.getByText('重命名', { exact: true }).last().click()
    const rename = page.locator('input.t2s-rename, .dialog input').first()
    await rename.fill('Renamed')
    await rename.press('Enter')
    await waitSaved('Reader.md', '[Read detail](Renamed.md#result)')
    await go('Reader')
    await page.getByRole('link', { name: 'Read detail' }).click({ modifiers: ['Control'] })
    await page.locator('.unified-body .ProseMirror').getByText('Result body', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log('PASS persisted cross-note view rename, formula result after column rename, Markdown navigation, slash creation, edited row, inline rename, reopen, folder links, dashboard suffix and recoverable failed note update')
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-2200), errors)
    throw error
  } finally {
    await ctx.unrouteAll({ behavior: 'ignoreErrors' })
    await browser.close()
    preview.kill()
    await stub.close()
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
