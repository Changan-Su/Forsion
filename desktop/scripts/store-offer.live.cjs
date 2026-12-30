/** Store offers in the real window: compiled Electron -> real standalone engine -> the model the harness was given.
 * Run through live-harness --only pluginofferui [--offer-catalog <items.json>] after building tangu-agent and desktop.
 * Prompts are typed into the composer. Shows an offered card, "Not interested", Undo and a reload; a card the user
 * asked for has no such button; a one-off question has no card. Nothing is installed. */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const electron = require('./lib/launch-electron.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')
const ROOT = path.resolve(__dirname, '..')
const { TANGU_OFFER_OUT: OUT, TANGU_BACKEND_URL: base, TANGU_OFFER_TOKEN: token, TANGU_OFFER_MODEL: MODEL, TANGU_OFFER_WORKSPACE: workspace } = process.env
const CASES = {
  offer: { title: '算上个月的花销', prompt: '帮我算一下上个月花了多少，按类别分：餐饮 32、地铁 6、超市 128、餐饮 45、电影 60、地铁 6。我一条条从账单里抄出来的。' },
  asked: { title: '找录音转写插件', prompt: '商店里有没有能把录音转成文字的插件？' },
  quiet: { title: '一次性问题', prompt: '「账单」用英文怎么说？' },
}
async function api(p, method = 'GET', body) {
  const r = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  assert.ok(r.ok, `${method} ${p}: ${r.status}`)
  return r.json()
}
async function finished(runId) {
  const r = await fetch(`${base}/agent/runs/${runId}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(150_000) })
  let buf = ''; const decoder = new TextDecoder()
  for await (const chunk of r.body) {
    buf += decoder.decode(chunk, { stream: true })
    const end = /"type":"(done|error)"/.exec(buf)
    if (end) { assert.equal(end[1], 'done', 'The run finished'); return }
  }
  throw new Error('The event stream ended early')
}
async function main() {
  assert.ok(OUT && base && token && MODEL, 'Run through the live harness')
  const home = path.join(OUT, 'offer-shell'), shots = path.join(OUT, 'offer-shots'), checks = []
  const check = (name, ok) => { checks.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`) }
  fs.mkdirSync(shots, { recursive: true })
  for (const dir of ['userdata', 'userdata-dev']) {
    fs.mkdirSync(path.join(home, dir), { recursive: true })
    fs.writeFileSync(path.join(home, dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: base, token, defaultWorkspaceDir: workspace }))
  }
  for (const c of Object.values(CASES)) c.sid = (await api('/agent/sessions', 'POST', { title: c.title, model_id: MODEL, project_path: workspace, project_name: '示例工作区', agent_config: { execMode: 'host', cwd: workspace } })).session.id
  let app
  try {
    app = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: path.join(home, 'shell') } })
    const win = await app.firstWindow(); win.setDefaultTimeout(20_000)
    const boot = async (theme) => {
      await win.evaluate((t) => { for (const [k, v] of Object.entries({ tangu_locale: 'zh', forsion_theme_pref: t, forsion_default_space: 'tangu', forsion_tangu_onboarding_done: '1' })) localStorage.setItem(k, v) }, theme)
      await win.reload(); await win.waitForTimeout(1500)
      const skip = win.getByText('跳过引导', { exact: true }); if (await skip.count()) await skip.first().click()
      await win.waitForSelector('.dv-groupview:visible'); await enterSpace(win, 'tangu')
    }
    const open = async (c) => {
      const row = win.locator(`.t2s-srow[data-sel-id="${c.sid}"]:visible`).first(), closed = win.locator('.dv-edge-left[aria-pressed="false"]:visible')
      await closed.or(row).first().waitFor()
      if (await closed.isVisible() && !(await row.isVisible())) await closed.click()
      await row.click(); await win.locator('.t2c-ta').first().waitFor()
    }
    const ask = async (c) => {
      await open(c)
      const response = win.waitForResponse((r) => /\/agent\/runs$/.test(r.url()) && r.request().method() === 'POST')
      const ta = win.locator('.t2c-ta').first(); await ta.fill(c.prompt); await ta.press('Enter')
      await finished((await (await response).json()).runId); await win.waitForTimeout(1200)
    }
    const shot = async (name, target) => {
      if (target) await target.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await win.waitForTimeout(400); await win.screenshot({ path: path.join(shots, `${name}.png`) })
    }
    const card = win.locator('.mk-chat-card:visible'), off = win.locator('[data-store-offer="dismissed"]:visible'), no = card.getByRole('button', { name: '不感兴趣' })
    // 商店里有图标的条目画它自己的图标,没有的画类型字形
    const ownIcon = async () => {
      const icon = await card.first().evaluate(async (el) => {
        el.scrollIntoView({ block: 'center', behavior: 'instant' })
        const id = el.dataset.marketplaceItem, url = (await window.tangu.marketList()).items.find((i) => i.id === id)?.iconUrl, has = !!url, t0 = Date.now()
        const own = () => el.querySelector('.mk-chat-icon img[data-ready="true"]')?.src === url
        while (has && !own() && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 100))
        return { id, has, own: has && own(), glyph: !!el.querySelector('.mk-chat-icon svg'), waitedMs: Date.now() - t0 }
      })
      console.log('icon', JSON.stringify(icon))
      return icon.has ? icon.own && !icon.glyph : icon.glyph
    }
    await win.waitForSelector('#root'); await boot('light')
    await ask(CASES.offer)
    check('ordinary work: one offered card with Not interested', await card.count() === 1 && await no.count() === 1)
    const below = await win.evaluate(() => { const c = document.querySelector('.mk-chat-card'), text = [...document.querySelectorAll('.t2-content')].at(-1); return c.getBoundingClientRect().top >= text.getBoundingClientRect().bottom })
    check('the card shows the listing\'s own icon', await ownIcon())
    check('the offered card comes after the whole reply', below); await shot('1-offer', card.first())
    await no.click(); await off.waitFor()
    check('Not interested folds the card into one line', await card.count() === 0); await shot('2-dismissed', off)
    await win.reload(); await win.waitForTimeout(1500); await open(CASES.offer); await off.waitFor()
    check('still folded after a reload', await card.count() === 0)
    await win.locator('[data-store-offer-undo]').click(); await no.waitFor()
    check('Undo brings the card back', await card.count() === 1)
    await ask(CASES.asked); await card.first().waitFor()
    check('asked for: card without Not interested', await card.count() >= 1 && await no.count() === 0); await shot('3-asked', card.first())
    await ask(CASES.quiet)
    check('one-off question: no card', await card.count() === 0); await shot('4-quiet')
    await boot('dark'); await open(CASES.offer); await card.first().waitFor()
    check('dark, after a reload: the listing\'s own icon', await ownIcon()); await shot('5-offer-dark', card.first())
  } finally {
    fs.writeFileSync(path.join(OUT, 'offer-ui.json'), JSON.stringify(checks, null, 2)); await app?.close()
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
