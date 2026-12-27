/** Real Electron + isolated vault: option colors, rollup methods, date formulas and links in a record's page content,
 *  driven the way a person does it (menus, typing, clicks), checked on screen and on disk, then again after a restart.
 *  Run after npm run build: node scripts/db-properties.e2e.cjs   (add --lang=en for the English menus) */
const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('node:assert/strict')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const ROOT = path.join(__dirname, '..')
const en = process.argv.includes('--lang=en')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-db-properties-'))
const vault = path.join(home, 'vault')
const userData = path.join(home, 'userdata')
const shots = path.join(home, 'screenshots')
const write = (rel, data) => {
  const file = path.join(vault, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2))
}
fs.mkdirSync(shots, { recursive: true })
fs.mkdirSync(`${userData}-dev`, { recursive: true })
write('Tasks.db', {
  version: 1, name: 'Tasks',
  columns: [{ id: 'name', name: 'Task', type: 'text' }, { id: 'done', name: 'Done', type: 'checkbox' }, { id: 'when', name: 'When', type: 'calendarDate' }, { id: 'cost', name: 'Cost', type: 'number' }],
  rows: [
    { id: 't1', cells: { name: 'Draft', done: true, when: '2026-01-10/2026-01-31', cost: 3 } },
    { id: 't2', cells: { name: 'Review', when: '2026-01-15T09:00', cost: 9 } },
    { id: 't3', cells: { name: 'Publish', when: '2026-01-20', cost: 6 } },
  ],
})
write('Work/Projects.db', {
  version: 2, name: 'Projects',
  columns: [
    { id: 'name', name: 'Project', type: 'text' },
    { id: 'state', name: 'Status', type: 'select', options: ['Planned', 'In progress', 'Done'] },
    { id: 'tasks', name: 'Tasks', type: 'rowlink', refDb: 'Tasks.db', multiple: true },
    { id: 'roll', name: 'Progress', type: 'lookup', lookupRel: 'tasks', lookupCol: 'done' },
    { id: 'last', name: 'Ends', type: 'lookup', lookupRel: 'tasks', lookupCol: 'when', lookupAgg: 'latest' },
    { id: 'odd', name: 'Unknown', type: 'lookup', lookupRel: 'tasks', lookupCol: 'cost', lookupAgg: 'from-the-future' },
    { id: 'start', name: 'Start', type: 'calendarDate' },
    { id: 'due', name: 'Due', type: 'formula' },
  ],
  rows: [
    { id: 'p1', cells: { name: 'Launch', state: 'In progress', tasks: ['t1', 't2', 't3'], start: '2026-01-31' }, body: 'See [[Brief]], [[Notes/Deep page|the deep one]] and [relative](../Notes/Third%20page.md).\n' },
    { id: 'p2', cells: { name: 'Archive', state: 'Planned' } },
  ],
})
write('Work/Brief.md', '# Brief\n\nThe brief beside the table.\n')
write('Brief.md', '# Brief\n\nThe other brief at the top.\n')
write('Notes/Deep page.md', '# Deep page\n\nA page in another folder.\n')
write('Notes/Third page.md', '# Third page\n\nReached through a relative path.\n')
write('Acceptance.md', '# Acceptance\n\n![[Work/Projects.db]]\n')
fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
const disk = () => JSON.parse(fs.readFileSync(path.join(vault, 'Work/Projects.db'), 'utf8'))
const column = (id) => disk().columns.find((c) => c.id === id)
async function until(what, predicate, ms = 10000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await predicate().catch(() => false)) return
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  throw new Error(`Timed out: ${what}`)
}
let app, win, stub
let passed = 0
const check = (name, ok, detail) => { assert.ok(ok, `${name}${detail === undefined ? '' : ': ' + JSON.stringify(detail)}`); passed++; console.log(`PASS ${name}`) }
const shoot = async (name) => { await win.evaluate(() => document.fonts.ready); await win.waitForTimeout(180); const file = path.join(shots, `${name}.png`); await win.screenshot({ path: file }); console.log(`SCREENSHOT ${file}`) }
const text = (zh, enText) => (en ? enText : zh)
const cell = (row, col) => win.locator(`.amx-db [data-row="${row}"] [data-db-cell="${col}"]`).first()
const cellText = (row, col) => cell(row, col).innerText()
const pop = () => win.locator('.amx-db-pop').last()
const openNote = async (name) => {
  const item = win.locator('.t2s-srow').filter({ hasText: name }).first()
  if (!(await item.count())) await win.locator('.dv-edge-left').click().catch(() => {})
  await item.waitFor({ timeout: 30000 })
  await item.click()
  await win.waitForSelector('.amx-db [data-db-cell]', { timeout: 30000 })
}
async function boot() {
  app = await electron.launch({ args: [`--user-data-dir=${userData}`, `--lang=${en ? 'en-US' : 'zh-CN'}`, ROOT], cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
  win = await app.firstWindow()
  await win.setViewportSize({ width: 1440, height: 960 })
  await win.waitForSelector('#root', { timeout: 40000 })
  await skipOnboarding(win)
  await win.evaluate((lang) => { localStorage.setItem('forsion_default_space', 'amadeus'); localStorage.setItem('forsion_locale', lang) }, en ? 'en' : 'zh')
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('.am-app', { timeout: 30000 })
  await openNote('Acceptance')
}
const header = async (name) => { await win.locator('.amx-db-thbtn').filter({ hasText: name }).first().click(); await pop().waitFor() }
const chipClasses = () => win.locator('.amx-db .amx-db-chip').evaluateAll((all) => Object.fromEntries(all.map((c) => [c.textContent, [...c.classList].find((k) => k.startsWith('amx-chip-c'))])))
const peek = () => win.locator('.amx-db-peek')
const openRecord = async () => {
  await win.locator('.amx-db [data-row="p1"] .amx-db-rowopen').first().click()
  await win.waitForSelector('.amx-db-peek-body .ProseMirror', { timeout: 15000 })
}
/** Enter in the formula field commits and drops the focus, so Escape no longer reaches the menu: put it back first.
 *  (Clicking blank space does not close it either: the note page takes that press for its block selection.) */
const dismiss = async () => {
  if (!(await win.locator('.amx-db-popwrap').count())) return
  await pop().locator('input, button').first().focus()
  await win.keyboard.press('Escape')
}
const failures = []
/** One part of the walk. A failure is recorded with a picture and the next part still runs. */
const part = async (name, run) => {
  try { await run() } catch (error) {
    failures.push(name)
    console.error(`FAIL ${name}: ${error.message.split('\n')[0]}`)
    await win.screenshot({ path: path.join(shots, `failure-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {})
    await win.keyboard.press('Escape').catch(() => {})
    await dismiss().catch(() => {})
    if (await peek().count()) await win.getByRole('button', { name: text('关闭记录', 'Close record'), exact: true }).click().catch(() => {})
  }
}
/** Titles of the notes on screen, wherever they are docked. */
const visibleNotes = () => win.evaluate(() => [...document.querySelectorAll('.am-app .ProseMirror')]
  .filter((el) => el.getClientRects().length && !el.closest('.amx-db-peek')).map((el) => el.textContent).join('\n'))

async function main() {
  assert.ok(fs.existsSync(path.join(ROOT, 'out/main/main.js')), 'Run npm run build first')
  stub = await startStubEngine()
  try {
    await boot()
    await until('related table loads', async () => (await cellText('p1', 'last')).includes('2026'))

    // 1. Option colors
    check('options start with colors in option order', (await chipClasses())['In progress'] === 'amx-chip-c5', await chipClasses())
    await cell('p1', 'state').locator('button').dblclick()
    const row = pop().locator('.amx-db-opt-row').filter({ hasText: 'In progress' })
    await row.hover()
    await shoot('1-options')
    await row.locator('.amx-db-opt-more').click()
    await pop().locator('[data-act="color"]').click()
    await pop().locator('[data-color="brown"]').waitFor()
    await shoot('2-colors')
    await pop().locator('[data-color="brown"]').click()
    check('picking a color returns to the option', await pop().locator('[data-act="color"]').isVisible())
    await pop().locator('.amx-db-menu-back').click()
    await until('color reaches the disk', async () => column('state').optionColors?.['In progress'] === 'brown')
    check('the format version is unchanged', disk().version === 2)
    await win.keyboard.press('Escape')
    const colored = await chipClasses()
    check('only the picked option changes', colored['In progress'] === 'amx-chip-c10' && colored.Planned === 'amx-chip-c8', colored)
    await shoot('3-colored')

    // 2. Rollup methods
    check('an unknown method shows an error instead of the first value', (await cellText('p1', 'odd')).includes('#错误'), await cellText('p1', 'odd'))
    check('latest date takes the end of a range', (await cellText('p1', 'last')).includes('2026-01-31'), await cellText('p1', 'last'))
    await header('Progress')
    await pop().locator('[data-sec="agg-trigger"]').click()
    await shoot('4-methods')
    check('a checkbox column offers no date or number methods', await pop().locator('[data-agg="latest"], [data-agg="sum"]').count() === 0)
    await pop().locator('[data-agg="pctchecked"]').click()
    await until('method reaches the disk', async () => column('roll').lookupAgg === 'pctchecked')
    await shoot('5-method-picked')
    await win.keyboard.press('Escape')
    await until('one of three tasks is checked', async () => (await cellText('p1', 'roll')).trim() === '33.3%')
    check('no related rows leaves the percentage empty', !/\d/.test(await cellText('p2', 'roll')), await cellText('p2', 'roll'))

    // 3. Date formulas
    await header('Due')
    await pop().locator('textarea').fill('dateAdd({Start}, 1, "months")')
    await pop().locator('textarea').press('Enter')
    await until('formula reaches the disk', async () => column('due').formula?.startsWith('dateAdd'))
    await shoot('6-formula')
    await dismiss()
    await until('Jan 31 plus a month', async () => (await cellText('p1', 'due')).trim() === '2026-02-28')
    check('an empty date gives an empty result, not an error', !/[\d#]/.test(await cellText('p2', 'due')), await cellText('p2', 'due'))

    // 4. Links in the record's page content
    const link = (label) => peek().locator('.ProseMirror').getByText(label, { exact: true }).first()
    const follow = (label, expected) => part(`link ${label}`, async () => {
      if (!(await win.locator('.amx-db [data-row="p1"]').first().isVisible().catch(() => false))) await openNote('Acceptance')
      await openRecord()
      if (label === 'Brief') await shoot('7-record')
      assert.ok(!(await visibleNotes()).includes(expected), 'the note is not open yet')
      await link(label).click()
      await until(`${label} opens`, async () => (await visibleNotes()).includes(expected))
      check(`"${label}" opens its note and puts the record away`, await peek().count() === 0 && (await visibleNotes()).includes(expected))
      await shoot(`8-link-${label.replace(/\W+/g, '-')}`)
    })
    await follow('Brief', 'The brief beside the table.')
    await follow('the deep one', 'A page in another folder.')
    await follow('relative', 'Reached through a relative path.')
    await part('complete a link', async () => {
      if (!(await win.locator('.amx-db [data-row="p1"]').first().isVisible().catch(() => false))) await openNote('Acceptance')
      await openRecord()
      const body = peek().locator('.ProseMirror')
      await body.click()
      await win.keyboard.press('ControlOrMeta+End')
      await win.keyboard.type(' [[Dee')
      const suggestion = win.locator('.wiki-suggest').first()
      await suggestion.waitFor({ timeout: 5000 })
      await shoot('9-complete')
      check('the page suggestions are drawn above the record', await suggestion.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return !!document.elementFromPoint(r.x + r.width / 2, r.y + 12)?.closest('.wiki-suggest')
      }))
      await win.keyboard.press('Enter')
      await until('the completed link is saved', async () => /\[\[[^\]]*Deep page\]\][^[]*$/.test(disk().rows[0].body))
      await win.getByRole('button', { name: text('关闭记录', 'Close record'), exact: true }).click()
    })

    // 5. Narrow window: the method list still scrolls to its last entry
    await part('narrow window', async () => {
      await win.setViewportSize({ width: 760, height: 620 })
      await header('Unknown')
      await pop().locator('[data-sec="agg-trigger"]').click()
      const last = pop().locator('[data-agg]').last()
      await last.scrollIntoViewIfNeeded()
      const box = await last.boundingBox()
      check('the current unknown method stays listed and reachable', await last.getAttribute('data-agg') === 'from-the-future' && box.y + box.height <= 620, box)
      await shoot('10-narrow')
      await win.keyboard.press('Escape')
    })

    // 6. Everything is still there after a restart
    await app.close(); app = null
    await boot()
    await until('rollups after restart', async () => (await cellText('p1', 'roll')).trim() === '33.3%')
    check('color and formula survive a restart', (await chipClasses())['In progress'] === 'amx-chip-c10' && (await cellText('p1', 'due')).trim() === '2026-02-28')
    await win.evaluate(() => document.querySelector('.am-app')?.setAttribute('data-mode', 'dark'))
    await shoot('11-restart')
    assert.deepEqual(failures, [], 'parts that failed')
    console.log(`${passed} checks passed. Evidence: ${shots}`)
  } catch (error) {
    if (win) await win.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {})
    console.error(`Evidence: ${shots}`)
    throw error
  } finally {
    if (app) await app.close().catch(() => {})
    if (stub) await stub.close()
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
