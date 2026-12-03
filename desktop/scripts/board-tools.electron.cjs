// npm run check:boardtools after npm run build. All drawings and profiles are temporary.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const desktop = path.resolve(__dirname, '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-board-tools-'))
const vault = path.join(temp, 'Vault')
const filename = name => name + '.excalidraw.md'
const drawing = '---\nexcalidraw-plugin: parsed\n---\n\n## Drawing\n```json\n{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}\n```\n%%'
fs.mkdirSync(vault)
for (const name of ['Board A', 'Board B']) fs.writeFileSync(path.join(vault, filename(name)), drawing)

async function session(profile, run) {
  const userData = path.join(temp, profile)
  for (const dir of [userData, userData + '-dev']) {
    fs.mkdirSync(dir, { recursive: true })
    for (const file of ['amadeus-config.json', 'amadeus-config.dev.json']) {
      fs.writeFileSync(path.join(dir, file), JSON.stringify({ lastVault: vault, localVault: vault }))
    }
  }
  const app = await electron.launch({
    args: ['--user-data-dir=' + userData, '--lang=zh-CN', desktop], cwd: desktop,
    env: { ...process.env, TANGU_HOME: temp, TANGU_BACKEND_URL: 'http://127.0.0.1:1', TANGU_HARNESS_QUIET: '1', PI_CU_SOCKET_PATH: path.join(temp, 'bridge.sock') },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('.dv-groupview', { state: 'attached' })
    assert.ok(await skipOnboarding(page))
    await page.locator('.rb-space[aria-label="笔记"], .rb-space[aria-label="Note"]').first().click()
    async function open(name) {
      await page.locator('.t2s-srow').filter({ has: page.getByText(name + '.excalidraw', { exact: true }) }).first().click()
      await page.locator('.amx-drawview:visible canvas.interactive').waitFor()
    }
    const board = page.locator('.amx-drawview:visible')
    const tool = id => board.locator('[data-tool="' + id + '"]')
    const width = id => board.getByTestId('strokeWidth-' + id)
    const close = async name => {
      const tab = page.locator('.wb-tab').filter({ hasText: name }).first()
      await tab.hover()
      await tab.locator('.wb-tab-close').click()
    }
    await run({ page, open, tool, width, close, board })
  } finally { await app.close() }
}

async function main() {
  await session('first', async ({ page, open, tool, width, close, board }) => {
    await page.evaluate(() => localStorage.setItem('amx.boardUiMode', 'full'))
    await open('Board A')
    await tool('highlighter').click()
    await board.locator('.amx-panelrow label[title="圆头"], .amx-panelrow label[title="Round cap"]').click()
    await board.locator('label:has([data-testid="strokeWidth-thin"])').click()
    assert.ok(await width('thin').isChecked())
    await close('Board A') // No strokes and no wait for autosave.
    await open('Board B')
    await tool('freedraw').click()
    await board.locator('label:has([data-testid="strokeWidth-extraBold"])').click()
    assert.ok(await width('extraBold').isChecked())
    await close('Board B')
    await open('Board A')
    await board.locator('[data-tool="highlighter"][data-on]').waitFor({ timeout: 6000 })
    assert.ok(await width('thin').isChecked(), 'A must reopen at thin')
    await tool('shape').click()
    await board.locator('[data-tool="shape"][data-on]').waitFor()
    await close('Board A')
  })
  // A fresh profile only shares the files. An in-memory or localStorage implementation cannot pass.
  const strokes = []
  await session('fresh', async ({ page, open, width, close, board }) => {
    await page.evaluate(() => localStorage.setItem('amx.boardUiMode', 'full'))
    for (const [name, pen, size] of [['Board A', 'highlighter', 'thin'], ['Board B', 'freedraw', 'extraBold']]) {
      await open(name)
      if (name === 'Board A') {
        await board.locator('[data-tool="shape"][data-on]').waitFor()
        await board.locator('.excalidraw').focus()
        await page.keyboard.press('x')
      }
      await board.locator('[data-tool="' + pen + '"][data-on]').waitFor({ timeout: 6000 })
      assert.ok(await width(size).isChecked(), name + ' must recover its own width')
      if (name === 'Board A') assert.ok(await board.locator('.amx-panelrow label[title="圆头"][data-on], .amx-panelrow label[title="Round cap"][data-on]').count())
      const canvas = await board.locator('canvas.interactive').boundingBox()
      assert.ok(canvas)
      const x = canvas.x + canvas.width * 0.58
      const y = canvas.y + canvas.height * 0.55
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 45, y + 20, { steps: 6 })
      await page.mouse.up()
      await close(name)
      const file = path.join(vault, filename(name))
      const deadline = Date.now() + 6000
      let stroke
      while (!stroke && Date.now() < deadline) {
        const source = fs.readFileSync(file, 'utf8')
        const [, json] = source.match(/```json\n([\s\S]*?)\n```/) ?? []
        stroke = json && JSON.parse(json).elements.find(element => element.type === 'freedraw')
        if (!stroke) await delay(50)
      }
      assert.ok(stroke, name + ' must save the new stroke')
      strokes.push(stroke)
    }
  })
  assert.equal(strokes[0].customData.strokeOptions.highlighter, true)
  assert.equal(strokes[0].customData.strokeOptions.options.start.cap, true)
  assert.equal(strokes[0].strokeColor.toUpperCase(), '#FFC47C')
  assert.ok(strokes[1].strokeWidth > strokes[0].strokeWidth, 'the next stroke must use the restored width')
  console.log('PASS two files, settings-only edits, immediate reopen, fresh Electron profile, preset and cap')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
