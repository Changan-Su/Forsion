// npm run build && npm run check:deckpill — real Electron, isolated workspace and stub session.
const assert = require('node:assert/strict')
const path = require('node:path')
const { launch, boot, shotDir, captureWindow } = require('./lib/uiux-electron.cjs')

async function main() {
  const dir = shotDir('deck-pill')
  const messages = [
    { id: 'user', role: 'user', content: '整理会议纪要。', timestamp: Date.now() - 2000 },
    { id: 'answer', role: 'assistant', timestamp: Date.now() - 1000,
      content: Array.from({ length: 38 }, (_, i) => (i + 1) + '. 会议记录与讨论结果').join('\n\n')
        + '\n\n```forsion-task\ntitle: 汇总本周的会议纪要\n---\n整理工作进度与后续事项。\n```' },
  ]
  const { app, win, close, stub } = await launch({ tag: 'deck-pill', messages, overrideHome: true })
  const errors = []
  win.on('pageerror', e => errors.push(e.message))
  try {
    await boot(app, win)
    const zoom = factor => win.evaluate(value => {
      document.body.style.zoom = value
      document.documentElement.style.setProperty('--uiz', value)
    }, String(factor))
    await zoom(1.1)
    await win.locator('.t2s-srow, .t2o-row').filter({ hasText: 'Probe session one' }).first().click({ timeout: 10000 })
    const chat = win.locator('.t2-chat-view[data-session-id="fx-p1"]:visible').first()
    const stream = chat.locator('.t2-stream')
    const pill = chat.locator('[data-deck-pill]')
    const input = chat.locator('textarea.t2c-ta')
    await chat.locator('[data-pending-deck] .t2-taskcard-choices').waitFor({ timeout: 10000 })
    // Release automatic follow, then park the top edge of the card just above the short input.
    await stream.evaluate(el => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
      const top = el.querySelector('.t2c-apv').getBoundingClientRect().top
      const edge = el.closest('.t2-chat-col').querySelector('.composer-anchor').getBoundingClientRect().top
      el.scrollTop += (top - edge + 75) / 1.1
    })
    await pill.waitFor({ state: 'hidden', timeout: 3000 })
    await input.fill('下一步\n'.repeat(12))
    await pill.waitFor({ timeout: 3000 })
    await input.fill('')
    await pill.waitFor({ state: 'hidden', timeout: 3000 })
    console.log('PASS draft resize with the same pending task')
    await stream.evaluate(el => { el.scrollTop = 0 })
    await pill.waitFor({ timeout: 3000 })
    await zoom(1)
    await pill.click({ timeout: 3000 })
    await win.waitForFunction(() => {
      const el = document.querySelector('.t2-chat-view[data-session-id="fx-p1"] .t2-stream')
      return el && el.scrollHeight - el.scrollTop - el.clientHeight < 2
    }, null, { timeout: 5000 })
    await pill.waitFor({ state: 'hidden', timeout: 3000 })
    await zoom(1.1)
    const stable = await chat.evaluate(async el => {
      for (let i = 0; i < 24; ++i) {
        await new Promise(requestAnimationFrame)
        if (el.querySelector('[data-deck-pill]')) return false
        const buttons = [...el.querySelectorAll('[data-pending-deck] .t2-taskcard-choices .cr-row')]
        if (!buttons.length || !buttons.every(b => {
          const r = b.getBoundingClientRect()
          return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        })) return false
      }
      return true
    })
    assert.ok(stable, 'pill returned or a task action was covered')
    assert.equal(stub.seen.runs.length, 0, 'jumping to the deck must not start a task')
    assert.deepEqual(errors, [])
    console.log('PASS jump to deck, no flicker, all actions reachable for 24 frames')
  } finally {
    try { await captureWindow(app, path.join(dir, 'deck.png')) } finally { await close() }
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
