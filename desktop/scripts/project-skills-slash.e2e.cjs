/**
 * 输入框 `/` 技能选择器里有当前项目的技能(11-28)—— 真 Electron × 真宿主 × 假引擎。
 *
 *  P1 项目会话 A 里敲 `/skill:` → 菜单里有 A 的项目技能,没有 B 的;发出去的 GET /agent/skills 带的是 A 的 sessionId
 *  P2 点选它、发一句 → run 的 agent_config.requestedSkillIds 带上它(引擎据此当这一轮的点名,见 tangu-agent services/skillLoadout.ts)
 *  P3 切到项目会话 B → 菜单换成 B 的项目技能,A 的不再出现(不经全局缓存串到别的项目)
 *  P4 全局技能两边都在(叠加,不是替换)
 *  P5 新对话页(主页输入区):选项目 A、钉 A 的项目技能和一个全局技能 → 切到项目 B:A 的芯片清掉、全局的留着;
 *     再回 A 钉上、切到「不在项目中工作」:同样只留全局的
 *
 * 引擎那半(按会话行解析目录、只认本人会话、云端不扫盘)由 tangu-agent test/projectSkillsList.test.ts 管,这里假引擎按 sessionId 回清单。
 *
 * 负对照(必须实跑):--nc  假引擎不看 sessionId、只回全局清单(= 改动前的界面看到的)→ P1–P3 必须红;
 *                  --nc-pins  假引擎不给项目技能标 project(芯片记不下项目)→ P5 必须红。
 * 需先:本目录 npm run build。用法:npm run e2e:projectskills [-- --nc | --nc-pins]
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')

const ROOT = path.join(__dirname, '..')
const NC = process.argv.includes('--nc')
const NC_PINS = process.argv.includes('--nc-pins')
const results = []
const check = (name, ok, detail) => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`) }

const projA = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-projskill-a-'))
const projB = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-projskill-b-'))
const session = (id, title, dir, updated) => ({
  id, title, summary: '', model_id: 'm1', archived: false, emoji: null,
  agent_config: { execMode: 'host', cwd: dir }, project_path: dir, project_name: path.basename(dir),
  created_at: '2026-11-28 09:00:00', updated_at: updated,
})
const SA = session('ps-a', '项目 A 会话', projA, '2026-11-28 10:00:00')
const SB = session('ps-b', '项目 B 会话', projB, '2026-11-28 09:30:00')
const skill = (id, name) => ({ id, name, description: `${name} desc`, icon: null, category: null, source: 'local', origin: null, builtin: false, shared: false })
const GLOBAL = skill('local:global-one', 'global-one')
const ONLY_A = { ...skill('local:proj-alpha', 'proj-alpha'), ...(NC_PINS ? {} : { project: true }) }
const ONLY_B = { ...skill('local:proj-beta', 'proj-beta'), ...(NC_PINS ? {} : { project: true }) }

async function slashItems(win, query) {
  const ta = win.locator('.t2c-ta').first()
  for (let i = 0; i < 40 && !(await ta.isEnabled().catch(() => false)); i++) await win.waitForTimeout(500)
  await ta.click()
  await ta.fill('')
  await ta.type(query, { delay: 30 })
  await win.waitForTimeout(1500) // 敲出 `/` 会顺手重拉一次清单
  // 重打一遍,让菜单按最新清单重算(第一遍可能还是兜底的全局清单)
  await ta.fill('')
  await ta.type(query, { delay: 30 })
  await win.waitForTimeout(600)
  return win.locator('.t2c-menu .t2c-menu-cmd').allTextContents()
}

async function openSession(win, s) {
  const row = win.locator(`.t2s-srow[data-sel-id="${s.id}"]`).first()
  if (!(await row.waitFor({ timeout: 10_000 }).then(() => true, () => false))) throw new Error(`没找到会话行 ${s.title}`)
  await row.click()
  if (!(await win.locator(`.t2s-srow.active[data-sel-id="${s.id}"]`).first().waitFor({ timeout: 10_000 }).then(() => true, () => false))) throw new Error(`${s.title} 没成为活动会话`)
  await win.waitForTimeout(1500)
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) { console.error('缺 out/main/main.js —— 先跑 npm run build'); process.exit(1) }
  const skillCalls = []
  const stub = await startStubEngine({
    sessions: [SA, SB],
    override: ({ path: p, method, url }) => {
      if (p !== '/agent/skills' || method !== 'GET') return undefined
      const sid = url.searchParams.get('sessionId')
      skillCalls.push({ sessionId: sid, projectPath: url.searchParams.get('projectPath') })
      if (NC) return { skills: [GLOBAL] }
      const pp = url.searchParams.get('projectPath')
      const a = sid ? sid === SA.id : pp === projA
      const b = sid ? sid === SB.id : pp === projB
      return { skills: a ? [GLOBAL, ONLY_A] : b ? [GLOBAL, ONLY_B] : [GLOBAL] }
    },
  })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-projskill-'))
  for (const dir of [path.join(home, 'userdata'), path.join(home, 'userdata-dev')]) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }))
  }
  const app = await electron.launch({
    args: [...electron.NESTED_SANDBOX_ARGS, `--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT, '-ApplePersistenceIgnoreState', 'YES'],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
  })
  try {
    const win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 30_000 })
    await win.waitForTimeout(2500)
    for (const label of ['跳过引导', 'Skip']) {
      const b = win.locator(`text=${label}`).first()
      if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
    }
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await win.waitForTimeout(1200)
    await enterSpace(win, 'tangu')
    await win.waitForTimeout(1200)
    if (!(await win.locator('.t2s-search input').first().count().catch(() => 0))) {
      await win.click('.dv-edge-left').catch(() => {})
      await win.waitForTimeout(700)
    }

    await openSession(win, SA)
    const inA = await slashItems(win, '/skill:')
    check('P1 项目 A 会话:`/` 里有 A 的项目技能、没有 B 的', inA.includes(`/skill:${ONLY_A.id}`) && !inA.includes(`/skill:${ONLY_B.id}`), JSON.stringify(inA))
    check('P1 清单请求带的是 A 的 sessionId', skillCalls.some((c) => c.sessionId === SA.id), JSON.stringify(skillCalls.slice(-4)))
    check('P4 全局技能还在(叠加)', inA.includes(`/skill:${GLOBAL.id}`), JSON.stringify(inA))

    const item = win.locator('.t2c-menu .t2c-menu-item', { hasText: `/skill:${ONLY_A.id}` }).first()
    if (await item.count()) {
      await item.click()
      await win.waitForTimeout(400)
      const ta = win.locator('.t2c-ta').first()
      await ta.click()
      await ta.fill('按项目技能办')
      const before = stub.seen.runs.length
      await win.keyboard.press('Enter')
      await win.waitForTimeout(2000)
      const run = stub.seen.runs[before]
      check('P2 点选后发出的 run 带上 requestedSkillIds', run && run.sessionId === SA.id && (run.agentConfig?.requestedSkillIds || []).includes(ONLY_A.id), JSON.stringify(run && { sid: run.sessionId, req: run.agentConfig?.requestedSkillIds }))
    } else {
      check('P2 点选后发出的 run 带上 requestedSkillIds', false, '菜单里没有可点的项目技能')
    }

    await openSession(win, SB)
    const inB = await slashItems(win, '/skill:')
    check('P3 切到项目 B:换成 B 的项目技能,A 的不再出现', inB.includes(`/skill:${ONLY_B.id}`) && !inB.includes(`/skill:${ONLY_A.id}`), JSON.stringify(inB))
    await win.keyboard.press('Escape').catch(() => {})
    await win.locator('.t2c-ta').first().fill('').catch(() => {})

    // ── P5 新对话页:切项目后旧项目的技能芯片不留 ──
    await enterSpace(win, 'tangu')
    await win.locator('.t2s-new, [data-act="new-chat"]').first().click()
    await win.waitForTimeout(1500)
    const hp = win.locator('.t2-chat, .t2c').filter({ visible: true }).first()
    const pickProject = async (dir) => {
      await hp.locator('.project-selector:not(.runloc) > .project-pill').first().click()
      await win.waitForTimeout(400)
      const item = dir ? win.locator('.project-menu .project-menu-item', { hasText: path.basename(dir) }).first() : win.locator('.project-menu .project-menu-projectless').first()
      await item.click()
      await win.waitForTimeout(1200)
    }
    const pin = async (id) => {
      const ta = hp.locator('.t2c-ta').first()
      await ta.click(); await ta.fill(''); await ta.type('/skill:', { delay: 30 }); await win.waitForTimeout(1200)
      await ta.fill(''); await ta.type('/skill:', { delay: 30 }); await win.waitForTimeout(500)
      const it = win.locator('.t2c-menu .t2c-menu-item', { hasText: `/skill:${id}` }).first()
      const found = (await it.count()) > 0
      if (found) await it.click()
      await ta.fill('')
      await win.waitForTimeout(300)
      return found
    }
    const chips = () => hp.locator('.t2c-chiprow .attach-chip').allTextContents()
    await pickProject(projA)
    const pinnedA = (await pin(ONLY_A.id)) && (await pin(GLOBAL.id))
    const beforeSwitch = await chips()
    check('P5 新对话页选项目 A:钉上 A 的项目技能和全局技能', pinnedA && beforeSwitch.includes(ONLY_A.name) && beforeSwitch.includes(GLOBAL.name), JSON.stringify(beforeSwitch))
    await pickProject(projB)
    const afterB = await chips()
    check('P5 切到项目 B:A 的项目技能芯片清掉,全局的留着', !afterB.includes(ONLY_A.name) && afterB.includes(GLOBAL.name), JSON.stringify(afterB))
    await pickProject(projA)
    await pin(ONLY_A.id)
    await pickProject(null)
    const afterNone = await chips()
    check('P5 切到不在项目中工作:A 的芯片清掉,全局的留着', !afterNone.includes(ONLY_A.name) && afterNone.includes(GLOBAL.name), JSON.stringify(afterNone))

    const shot = path.join(os.tmpdir(), `forsion-project-skills-slash${NC ? '-nc' : NC_PINS ? '-ncpins' : ''}.png`)
    await win.screenshot({ path: shot }).catch(() => {})
    console.log(`截图 ${shot}`)
    await win.keyboard.press('Escape').catch(() => {})
  } finally {
    await app.close().catch(() => {})
    try { await stub.close() } catch { /* 已关 */ }
    for (const d of [home, projA, projB]) fs.rmSync(d, { recursive: true, force: true })
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过${NC ? '(负对照:期望 P1–P3 红)' : NC_PINS ? '(负对照:期望 P5 红)' : ''}`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
