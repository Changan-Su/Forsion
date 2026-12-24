/**
 * 卜算子资料页的「后台模型」与失败提示:真 Electron × 桩引擎。截图进 ../outputs/muse-model/。
 * 守住的事:概览改的是后台运行真正用的模型(写 /agent/special/super,不写 Agent 定义);「跟随默认」带出实际模型名;
 * 连着失败时页头和 Super 行写原因与恢复时间;读不到后台设置时不冒充「跟随默认」;别的 Agent 照旧。
 * 用法:先 npm run build,再 node ../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="卜算子后台模型" --eta=2 -- npm run check:musemodel
 */
const fs = require('fs'), path = require('path')
const { launch, boot, captureWindow } = require('./lib/uiux-electron.cjs')
const OUT = path.resolve(__dirname, '../../outputs/muse-model')
fs.mkdirSync(OUT, { recursive: true })
let failed = 0
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` | ${detail}` : ''}`) }

const AGENTS = [['muse', '卜算子', 'Muse'], ['aria', '浣溪沙', 'Aria']].map(([slug, nameZh, nameEn]) => ({
  slug, name: nameZh, nameZh, nameEn, description: '', model: '', tools: [], thinkingLevel: '', maxIterations: null, approvalMode: '', systemPrompt: 'p', soul: '', createdBy: 'user', libraryDir: `/tmp/muse-model/${slug}/Library` }))
const MODELS = [{ id: 'cloud-auto', name: 'Auto', provider: 'forsion', source: 'forsion' }, { id: 'codex/gpt-6-luna', name: 'GPT 6 Luna', provider: 'codex', source: 'direct' }]
const RESET = Date.now() + 2 * 86_400_000
const failure = { kind: 'quota', chatgpt: true, count: 20, capped: true, resetAt: RESET, error: 'The usage limit has been reached' }

async function main() {
  const saves = [], agentSaves = []
  let readable = true
  const view = { enabled: true, model: '', followModel: 'codex/gpt-6-luna', failure, entries: [], impressions: {}, spent: 0, total: 1_000_000, hours: 5, cap: 0, life: 15, socialShare: 15, pace: 60, autonomy: 'work', focus: '', reading: '',
    overview: { remaining: 1, legacy: 0, agents: [{ slug: 'muse', status: 'idle', used: 0, pending: 0, cached: 0, gross: 0, left: 1, projected: 0 }] } }
  const { app, win, close } = await launch({ tag: 'muse-model', overrideHome: true, fixtures: { agents: AGENTS, sessions: [] }, messages: [],
    stubOverride: async ({ path: p, method, url, body }) => {
      if (p === '/agent/agents' && method === 'GET') return { agents: AGENTS }
      if (p === '/agent/models') return { models: MODELS, defaultModelId: 'cloud-auto', directProviders: [] }
      const ag = /^\/agent\/agents\/([^/]+)$/.exec(p)
      if (ag && method === 'PATCH') { const b = await body(); agentSaves.push([ag[1], b]); return { agent: Object.assign(AGENTS.find((a) => a.slug === ag[1]), b) } }
      if (p !== '/agent/special/super') return
      const u = new URL(String(url), 'http://stub')
      if (u.searchParams.has('flags')) return { enabled: ['muse'] }
      if (method === 'POST') {
        const { slug, patch } = await body(); saves.push([slug, patch])
        Object.assign(view, patch); if (patch.model !== undefined) view.failure = patch.model ? undefined : failure
        return view
      }
      if (u.searchParams.get('slug') !== 'muse') return { ...view, enabled: false, failure: undefined }
      return readable ? view : { __code: 500, body: { detail: 'down' } }
    } })
  const open = async (locale) => {
    await win.evaluate((l) => { localStorage.setItem('forsion_default_space', 'agents'); localStorage.setItem('tangu_locale', l) }, locale)
    await win.reload(); await win.locator('[data-agents-space]').waitFor(); await win.waitForTimeout(800)
  }
  const pick = async (name, slug) => { await win.locator('.agents-roster-item').filter({ hasText: name }).first().click(); await win.locator(`[data-agent-profile=${slug}] [data-profile-overview]`).waitFor(); await win.waitForTimeout(500) }
  const text = (sel) => win.locator(`[data-agent-profile] ${sel}`).first().textContent().catch(() => '')
  win.setDefaultTimeout(8000)
  try {
    await boot(app, win, { space: 'tangu', width: 1440, height: 900 })
    await open('zh')
    await pick('卜算子', 'muse')
    const field = await text('[data-profile-overview] [data-profile-field=museModel]')
    check('概览是「后台模型」,跟随默认带出实际模型名', /后台模型/.test(field) && /跟随默认/.test(field) && /GPT 6 Luna/.test(field), field)
    check('概览不再出现另一个模型字段', await win.locator('[data-profile-overview] [data-profile-field=model]').count() === 0)
    const hero = await text('.agent-character-title .agent-state')
    check('页头写失败原因和恢复时间', /ChatGPT 额度用完/.test(hero) && /恢复/.test(hero), hero)
    const row = await text('[data-overview-row=super] small')
    check('Super 行带连续次数,不再写「等待触发」', /连续失败 20\+ 次/.test(row) && !/等待触发/.test(row), row)
    await captureWindow(app, path.join(OUT, 'failing-zh.png'))

    await win.locator('[data-profile-field=museModel] .profile-model-trigger').click()
    await win.getByText('Auto', { exact: true }).last().click(); await win.waitForTimeout(500)
    check('选模型写进后台设置,不动 Agent 定义', JSON.stringify(saves) === JSON.stringify([['muse', { model: 'cloud-auto' }]]) && !agentSaves.length, JSON.stringify({ saves, agentSaves }))
    check('换模型后回到待命', await text('.agent-character-title .agent-state') === '待命')
    await captureWindow(app, path.join(OUT, 'fixed-zh.png'))

    // 页面开着时后台又失败:三处一起更新(窗口回到前台是其中一个重读时机)
    const refocus = async () => { await win.evaluate(() => window.dispatchEvent(new Event('focus'))); await win.waitForTimeout(400) }
    view.failure = failure; await refocus()
    check('开着页面时后台失败:页头和 Super 行一起更新', /额度用完/.test(await text('.agent-character-title .agent-state')) && /额度用完/.test(await text('[data-overview-row=super] small')))
    view.failure = undefined; await refocus()
    await win.locator('[data-agent-profile=muse] [role=tab][title^="Super Agent"]').click(); await win.locator('[data-super-panel]').waitFor()
    check('Super 页签没失败时照常', /等待触发/.test(await text('[data-super-panel] .super-head .sa-state')))
    view.failure = failure; await refocus()
    check('Super 页签开着时后台失败也更新', /额度用完/.test(await text('[data-super-panel] .super-head .sa-state')))
    view.failure = undefined; await refocus()
    await win.locator('[data-agent-profile=muse] [role=tab][title^="配置"]').click(); await win.waitForTimeout(300)
    const chat = await text('[data-profile-field=model]')
    check('配置页那个叫「对话模型」', /对话模型/.test(chat), chat)
    await captureWindow(app, path.join(OUT, 'config-zh.png'))

    await pick('浣溪沙', 'aria')
    check('别的 Agent 概览照旧', await win.locator('[data-agent-profile=aria] [data-profile-field=model]').count() === 1 && await win.locator('[data-agent-profile=aria] [data-profile-field=museModel]').count() === 0)

    view.model = ''; view.failure = failure
    await pick('卜算子', 'muse'); await pick('浣溪沙', 'aria')
    check('从失败中的卜算子切走,别的 Agent 页头仍是待命', await text('.agent-character-title .agent-state') === '待命')
    await open('en'); await pick('Muse', 'muse')
    const en = await text('.agent-character-title .agent-state')
    check('英文文案', /^ChatGPT quota used up · resets /.test(en), en)
    await captureWindow(app, path.join(OUT, 'failing-en.png'))

    readable = false
    await open('zh'); await pick('卜算子', 'muse')
    const unread = await text('[data-profile-field=museModel]')
    check('读不到就说读不到', /没读到后台模型/.test(unread) && !/跟随默认/.test(unread), unread)
  } finally { await (close ? close() : app.close()) }
  if (failed) { console.error(`${failed} FAILED`); process.exit(1) }
  console.log('all green')
}
main().catch((e) => { console.error(e); process.exit(1) })
