/**
 * 会话行尾标记 + 思考档位条观感(12-18 方案 1F + 2C + 3E-1)的真窗口截图台架。不做断言,只拍图给人和方案页并排对:
 *   docs/ToBeImproved/提醒与思考档位观感方案_2026-12-18/index.html(工作区根目录)
 * 桩引擎给四个会话:在跑(busy)/ 等你(awaiting_user)/ 做完没看(unread)/ 本机会话(拿来开模型菜单)。
 * 三套外观 × 110% 界面缩放:经典亮、经典暗、暖橙(coral)亮;每套拍侧栏、菜单里 Medium / Max / Ultra、收起的 Max / Ultra 胶囊。
 * 需先 npm run build。用法:node scripts/status-marks.shot.cjs   (STATUS_SHOT_DIR=… 指定目录,缺省 $TMPDIR/status-marks-shots)
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { launch, boot, enterSpace } = require('./lib/uiux-electron.cjs')

const ROOT = path.join(__dirname, '..')
const SHOTS = process.env.STATUS_SHOT_DIR || path.join(os.tmpdir(), 'status-marks-shots')
const at = (m) => new Date(Date.now() - m * 60_000).toISOString().replace('T', ' ').slice(0, 19)
const session = (id, title, mins, extra) => ({
  id, title, summary: '', model_id: 'm1', archived: false, emoji: null, agent_config: null,
  created_at: at(mins + 60), updated_at: at(mins), ...extra,
})
const VARIANTS = [
  { name: 'classic-light', pref: 'light', skin: 'cream', bg: 'cream' },
  { name: 'classic-dark', pref: 'dark', skin: 'cream', bg: 'cream' },
  { name: 'coral-light', pref: 'light', skin: 'coral', bg: 'coral' },
  { name: 'classic-light-en', pref: 'light', skin: 'cream', bg: 'cream', en: true },
]

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })
  const MODELS = { models: [{ id: 'm1', name: 'Stub 模型', provider: 'stub', contextWindow: 272_000, contextWindowSource: 'family', maxContextWindow: 1_000_000, thinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'] }], defaultModelId: 'm1', directProviders: [], contextWindowCap: 272_000, modelOverridesWritable: true, ultraUncapped: true }
  let projectDir = ''
  const list = () => [
    session('local', '本机会话', 1, { project_path: projectDir, project_name: 'demo' }),
    session('run', '发版清单核对', 2, { project_path: projectDir, project_name: 'demo', busy: true }),
    session('wait', '官网首屏改稿', 3, { project_path: projectDir, project_name: 'demo', awaiting_user: true }),
    session('done', '周报草稿', 4, { project_path: projectDir, project_name: 'demo' }),
    session('seen', '旅行计划', 4.5, { project_path: projectDir, project_name: 'demo' }),
    session('approve', '清理旧分支', 1.5, { project_path: projectDir, project_name: 'demo' }),
  ]
  // uiux-electron 的 launch 预写了 external + backendUrl 的桌面配置,reload 不掉连接
  const ctx = await launch({
    tag: 'status-marks',
    fixtures: { agents: [], sessions: [] },
    stubOverride: ({ path: p, method }) => {
      if (p === '/agent/sessions' && method === 'GET') return { sessions: list() }
      if (p === '/agent/models') return MODELS
      // 两项待批 → 行尾「等你 2」(AttentionDot)
      if (p === '/agent/approvals/pending') return { rev: 'r1', sessions: [{ sessionId: 'approve', approvals: 2, inquiries: 0, localOnly: 0, oldestAt: '' }] }
      return undefined
    },
  })
  projectDir = ctx.projectDir
  const { app, win } = ctx
  try {
    await boot(app, win, { space: 'tangu', width: 1280, height: 820 })
    for (const v of VARIANTS) {
      await win.evaluate((v) => {
        localStorage.setItem('forsion_ui_zoom_default_2_10_0', '1')
        localStorage.setItem('forsion_ui_zoom', '1.1')
        localStorage.setItem('forsion_theme_pref', v.pref)
        localStorage.setItem('forsion_theme_skin', v.skin)
        localStorage.setItem('forsion_theme_bg', v.bg)
        localStorage.setItem('forsion_tangu_unread_sessions', JSON.stringify(['done']))
        if (v.en) localStorage.setItem('tangu_locale', 'en'); else localStorage.removeItem('tangu_locale')
      }, v)
      await win.reload({ waitUntil: 'domcontentloaded' })
      await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
      await enterSpace(win, 'tangu')
      await shootVariant(win, v)
    }
    console.log(`截图 → ${SHOTS}`)
  } finally {
    await ctx.close()
  }
}

async function shootVariant(win, v) {
  await win.waitForTimeout(1500)
  // 110% 界面缩放真的生效了才拍
  const zoom = await win.evaluate(() => getComputedStyle(document.body).zoom)
  if (Math.abs(parseFloat(zoom) - 1.1) > 0.001) throw new Error(`界面缩放没生效:body zoom=${zoom}`)
  const row = win.locator('.t2s-srow, .t2o-row').filter({ hasText: '本机会话' }).first()
  await row.waitFor({ timeout: 15_000 }).catch(async (e) => {
    await win.screenshot({ path: path.join(SHOTS, `debug-${v.name}.png`) }).catch(() => {})
    throw e
  })
  await row.click()
  await win.waitForTimeout(1200)
  // 项目分组缺省只露 5 行:展开「查看更多」,待批那行才在
  const more = win.locator('.t2s-srow, button').filter({ hasText: /^(查看更多|View more|Show more)/ }).first()
  if (await more.count()) { await more.click(); await win.waitForTimeout(500) }
  await win.waitForFunction(() => /2/.test(document.querySelector('.t2s-st.wait[data-attention]')?.textContent || ''), null, { timeout: 25_000 }).catch(async (e) => {
    await win.screenshot({ path: path.join(SHOTS, `debug-${v.name}.png`) }).catch(() => {})
    throw e
  })
  const side = await win.locator('.t2s-srow').first().evaluate((el) => {
    const list = el.closest('[class*="sidebar"], aside') || el.parentElement
    const r = list.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, 420) }
  })
  await win.screenshot({ path: path.join(SHOTS, `${v.name}-sidebar.png`), clip: side })
  const marks = await win.evaluate(() => [...document.querySelectorAll('.t2s-srow')].map((r) => `${(r.textContent || '').trim().slice(0, 12)}→${r.querySelector('.t2s-st')?.className || '-'}`))
  console.log(v.name, JSON.stringify(marks))

  const btn = win.locator('.t2c-row .model-pill-btn').first()
  const open = async () => { if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click(); await win.waitForTimeout(500) }
  const shotMenu = async (tag) => {
    // 先等到真的是这一档再拍(缺省可见档不含 Off,按键数推不准)
    await win.waitForFunction((t) => document.querySelector('.cm-effort')?.getAttribute('data-effort') === t, tag, { timeout: 5000 })
    const box = await win.locator('.cm-effort').first().boundingBox()
    if (!box) throw new Error(`找不到滑杆:${tag}`)
    await win.screenshot({ path: path.join(SHOTS, `${v.name}-menu-${tag}.png`), clip: { x: box.x - 12, y: box.y - 90, width: box.width + 24, height: box.height + 100 } })
  }
  const confirm = win.locator('[data-ultra-confirm] .dialog-btn[data-primary]')
  const input = win.locator('.cm-effort-input').first()
  await open()
  await input.focus()
  await win.keyboard.press('Home')
  for (let i = 0; i < 6 && (await win.locator('.cm-effort').first().getAttribute('data-effort')) !== 'medium'; i++) { await win.keyboard.press('ArrowRight'); await win.waitForTimeout(150) }
  await win.waitForTimeout(400); await shotMenu('medium')
  await win.keyboard.press('End')
  await win.waitForTimeout(400)
  if (await confirm.count()) { await confirm.click(); await win.waitForTimeout(500); await open() }
  await win.waitForTimeout(900); await shotMenu('ultra')
  await input.focus()
  await win.keyboard.press('ArrowLeft')
  await win.waitForTimeout(600); await shotMenu('max')
  await win.keyboard.press('Escape'); await win.waitForTimeout(600)
  const pill = async (tag) => {
    const b = await btn.boundingBox()
    if (b) await win.screenshot({ path: path.join(SHOTS, `${v.name}-pill-${tag}.png`), clip: { x: b.x - 60, y: b.y - 10, width: b.width + 120, height: b.height + 20 } })
  }
  await pill('max')
  await open(); await input.focus(); await win.keyboard.press('End'); await win.waitForTimeout(500)
  if (await confirm.count()) { await confirm.click(); await win.waitForTimeout(500) }
  await win.keyboard.press('Escape'); await win.waitForTimeout(800)
  await pill('ultra')
  await win.screenshot({ path: path.join(SHOTS, `${v.name}-full.png`) })
}

main().catch((e) => { console.error(e); process.exit(1) })
