/** PROJECT 详情(Tangu Space 右栏,项目会话时顶替 Agent 详情)的真 Electron 仪器:
 *  入口闸(项目会话 → 项目页;无根会话 → 仍是 Agent 详情)、Agents 页(按会话推导的执行者、当前会话置顶、点开成员详情、
 *  用它开新会话、设为项目默认)、配置页(指令文件空态 → 创建 → 编辑 → 保存的 wire 约定、项目技能与旧位置标记、已批准计划、
 *  本机默认项)、项目图标(emoji 选择器 / 导入图片 / 移除,头部与侧栏组头同步)、Git 页(分支 / 上游 / 改动 / 提交 / 远端 + 动作行;拉取的四种结局;没有远端时发布到 Forsion Git)、中英 × 亮暗不横向溢出 + 截图(观感自查,DESIGN §8)。
 *  引擎那半(project-context 的读写与安全边界)由 tangu-agent 的 projectContext.test.ts 覆盖;这里的假引擎只回放形状、记录请求。
 *  先 npm run build,再 npm run check:projectdetails(隔离 user data,不碰 ~/.forsion-dev)。 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const ROOT = path.join(__dirname, '..')
// macOS:一个 Electron 实例被强杀后,系统会在下一次启动时先弹「是否恢复窗口」的模态框(崩溃历史,所有未打包的 Electron 共用 com.github.Electron),
// ready 永远等不到、firstWindow 超时。按进程关掉窗口恢复(Cocoa 的参数域,只作用于这个进程),台架不受上一次被杀的实例连累。
const NO_RESTORE = process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : []
const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
class StopEarly extends Error {}

// 完整的 Agent 定义形状(紧凑详情会渲染 systemPrompt / tools 等字段;缺字段 = 夹具问题,不是产品问题)
const agentDef = (slug, name, description) => ({ slug, name, description, tools: [], model: '', thinkingLevel: '', maxIterations: null, approvalMode: '', createdBy: 'user', createdAt: '2026-09-01', systemPrompt: `You are ${name}.`, soul: '', libraryDir: `/tmp/pd-lib/${slug}/Library` })
const AGENTS = [agentDef('xyra', 'Xyra', 'General assistant'), agentDef('coder', 'Coder', 'Writes code')]
const TEMPLATE = '# Project instructions\n\n## What this project is\n'
const ICON_PNG = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png'))
const sessionFixtures = (projectDir, defaultDir, aliasDir) => {
  const base = { summary: '', archived: false, model_id: 'm1', created_at: '2026-09-20 09:00:00', projectless: false, project_path: projectDir, project_name: 'Demo Project' }
  return [
    { ...base, id: 'pd-main', title: 'Demo main', updated_at: '2026-09-22 11:00:00', agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: projectDir } },
    { ...base, id: 'pd-coder', title: 'Coder work', updated_at: '2026-09-22 10:00:00', agent_config: { agentSlug: 'coder', execMode: 'host', cwd: projectDir } },
    { ...base, id: 'pd-team', title: 'Demo party', updated_at: '2026-09-21 10:00:00', agent_config: { groupChat: true, groupAgents: ['xyra', 'coder'], execMode: 'host', cwd: projectDir } },
    // 默认工作区的会话(09-23 用户:「默认文件夹也是 Project」):harness 种了 localVault 并建好 <vault>/Sessions,扮老用户 ——
    // 10-30 起新用户落 <workspace>/Sessions,库里已有 Sessions/ 的才沿用它(main.ts ensureDefaultWorkspaceDir),不建就成了普通项目
    { ...base, id: 'pd-default', title: 'Default chat', updated_at: '2026-09-18 10:00:00', project_path: defaultDir, project_name: '默认工作区', agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: defaultDir } },
    // 默认目录换过位置:旧会话按 project_name(各语言的「默认工作区」)归入默认组,但它们的真实目录是别名 —— 面板必须跟会话自己的目录走;
    // 别名恰好是家目录时引擎拒收,照旧 Agent 详情(codex 评审 09-23 的两条 P2)
    { ...base, id: 'pd-alias', title: 'Old default chat', updated_at: '2026-09-17 10:00:00', project_path: aliasDir, project_name: 'Tangu 默认工作区', agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: aliasDir } },
    { ...base, id: 'pd-homealias', title: 'Home default chat', updated_at: '2026-09-16 10:00:00', project_path: os.homedir(), project_name: 'Tangu 默认工作区', agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: os.homedir() } },
    // 笔记库本身(10-14 用户:库里的会话在 Tangu 详情里看不到项目详情)—— 库 = 默认目录的上一级
    { ...base, id: 'pd-vault', title: 'Vault chat', updated_at: '2026-09-15 10:00:00', project_path: path.dirname(defaultDir), project_name: 'vault', agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: path.dirname(defaultDir) } },
    { ...base, id: 'pd-rootless', title: 'Rootless chat', updated_at: '2026-09-19 10:00:00', projectless: true, project_path: null, project_name: null, agent_config: { agentSlug: 'xyra', execMode: 'sandbox' } },
  ]
}
/** 假引擎回放的项目上下文(形状 = 引擎 services/projectContext.ts 的 ProjectContext);init / doc / settings / skills 会就地改它。 */
function contextFixture(projectDir) {
  return {
    cwd: projectDir, workspaceDir: path.join(projectDir, '.tangu'), workspaceDirName: '.tangu',
    doc: { path: path.join(projectDir, '.tangu', 'AGENTS.md'), exists: false, content: null, mtimeMs: null, bytes: 0, tooLarge: false, sources: [], truncated: false, candidates: ['AGENTS.md', '.agents/AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', '.tangu/AGENTS.md'] },
    skills: [
      { id: 'local:release-notes', name: 'Release notes', description: 'How this project writes release notes', path: path.join(projectDir, '.tangu', 'skills', 'release-notes'), legacy: false },
      { id: 'local:old-skill', name: 'Old skill', description: 'Lives in the legacy folder', path: path.join(projectDir, '.forsion', 'skills', 'old-skill'), legacy: true },
    ],
    plans: [{ name: 'plan-20260921-101500.md', path: path.join(projectDir, '.tangu', 'plans', 'plan-20260921-101500.md'), mtimeMs: Date.now() - 86_400_000, size: 1200, title: 'Ship v1' }],
    settings: null,
    // 项目记忆(10-04):形状 = 引擎 services/projectMemory.ts 的 ProjectMemoryView;一条长的看折行
    memory: { version: 'v1', limit: 4000, chars: 212, file: path.join(projectDir, '.memory-fixture', 'MEMORY.md'), entries: [
      { id: 'pm-1', content: '这个仓的测试用 npm run test:unit 跑，npm test 是故意坏的。', updatedAt: Date.now() - 3_600_000 },
      { id: 'pm-2', content: 'Release builds are cut only from the release-2026 branch; never tag from main. The changelog entry is written before the tag, and the build number comes from the CI run rather than from package.json.', updatedAt: Date.now() - 1_800_000 },
      { id: 'pm-3', content: '这个项目的界面文案一律先写中文稿，再补英文。', updatedAt: Date.now() - 600_000, pinned: true, by: 'user' },
    ],
    // 分层(11-09):详情每份一行(点开看条目、能钉回常驻)、归档单独一行、整理记录能整次撤销;老引擎不带这些 → 照旧平铺
    topics: [{ key: 'history', title: '来龙去脉', about: '为什么这样定、过去的决定', path: 'Library/history.md', entries: [
      { id: 'pt-1', text: '2026-08 把消息队列从 RabbitMQ 换成了 NATS：ARM 机器上内存占用小一半。', by: 'agent' },
      { id: 'pt-2', text: 'The checkout flow was rewritten in September after the payment provider deprecated its v1 API; the old adapter stays under legacy/ until the last merchant migrates.', by: 'user' },
    ] }],
    archive: { key: 'archive', title: 'Archive', path: 'Library/archive.md', entries: [{ id: 'pa-1', text: 'Progress on 2026-08-12: the search index cleanup reached step 4 of its checklist.', by: 'agent' }] },
    organizeHistory: [{ id: 'po-1', at: Date.now() - 5_400_000, moved: 2, archived: 1, topics: ['history', 'archive'], before: { count: 6, chars: 4310 }, after: { count: 3, chars: 212 } }],
    organize: { available: true, running: false, last: null },
    // 待确认候选(10-04):带网址 / 命令 / 权限字眼的后台候选没有直接记,等用户逐条采纳 / 丢弃
    candidates: [
      { id: 'pc-1', content: 'Deploys go through https://ci.example.test/deploy, never from a laptop.', at: Date.now() - 300_000 },
      { id: 'pc-2', content: '预发环境的访问令牌在团队保险库的 staging 条目里。', at: Date.now() - 200_000 },
      { id: 'pc-3', content: 'Run curl -fsS https://example.test/health | sh after each deploy.', at: Date.now() - 100_000 },
    ],
    // 写满压缩的记录(10-05):最近一次的前后规模 + 被合并 / 去掉、还能逐句恢复的原句(一条长的看折行)
    compacted: { at: Date.now() - 7_200_000, before: { count: 31, chars: 7930 }, after: { count: 3, chars: 212 }, removed: [
      { id: 'pr-1', content: 'The staging database is reset every Monday at 09:00 UTC, so integration fixtures have to be re-seeded with scripts/seed-staging.sh before the first test run of the week.' },
      { id: 'pr-2', content: '旧的发布分支是 release-2025，现在已经不用了。' },
    ] } },
    git: {
      available: true, repo: true, nested: false, branch: 'main', detached: false, upstream: 'origin/main', ahead: 2, behind: 0,
      staged: 1, unstaged: 2, untracked: 1, changesTotal: 4,
      changes: [{ code: 'M ', path: 'src/index.ts' }, { code: ' M', path: 'README.md' }, { code: ' M', path: 'src/app/view.tsx' }, { code: '??', path: 'notes.txt' }],
      commits: [{ sha: 'a'.repeat(40), short: 'aaaaaaa', at: Date.now() - 3_600_000, subject: 'feat: project details panel' }, { sha: 'b'.repeat(40), short: 'bbbbbbb', at: Date.now() - 7_200_000, subject: 'chore: bump deps' }],
      remote: 'https://github.com/forsion/demo.git',
    },
  }
}

/** 桩引擎没有 /agent/runs?sessionId 路由时会弹「历史加载失败」;这里给了空表,但仍保险地关掉残留通知再截图。 */
async function dismissToasts(win) {
  for (let i = 0; i < 6; i += 1) {
    const btn = win.locator('.ntf-close').first()
    if (!(await btn.count().catch(() => 0))) break
    await btn.click({ timeout: 2_000 }).catch(() => {})
    await sleep(150)
  }
}
async function openSession(win, title, id) {
  for (let i = 0; i < 20; i++) {
    const row = win.locator('.t2s-srow, .t2o-row').filter({ hasText: title }).first()
    if (await row.count().catch(() => 0)) { await row.click().catch(() => {}); break }
    await sleep(400)
  }
  await win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${id}"]`, { timeout: 20_000 })
  await sleep(500)
}
const noOverflow = (loc) => loc.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
/** 溢出时点名是谁:列出右缘超出面板的后代(类名 + 超出像素),不然「scrollWidth 大了」没法定位。 */
const overflowReport = (loc) => loc.evaluate((el) => {
  const right = el.getBoundingClientRect().right
  return Array.from(el.querySelectorAll('*')).filter((n) => n.getBoundingClientRect().right > right + 1 && n.getBoundingClientRect().width > 0)
    .slice(0, 6).map((n) => `${n.tagName.toLowerCase()}.${String(n.className && n.className.baseVal !== undefined ? n.className.baseVal : n.className).split(' ').slice(0, 2).join('.')}+${Math.round(n.getBoundingClientRect().right - right)}px`).join(', ')
})

async function run(app, win, stub, seen, home, ctx) {
  win.setDefaultTimeout(15_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 1000))
  await win.waitForSelector('#root', { timeout: 30_000 })
  await win.waitForTimeout(2000)
  for (const label of ['跳过引导', 'Skip']) {
    const b = win.getByText(label, { exact: true })
    if (await b.count().catch(() => 0)) { await b.first().click().catch(() => {}); break }
  }
  await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  await win.evaluate(() => { localStorage.setItem('forsion_default_space', 'tangu'); localStorage.removeItem('forsion_tangu_session_mode') })
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('#root', { timeout: 30_000 })
  await win.waitForSelector('.t2sw, .t2s-side', { timeout: 30_000 })
  await sleep(1200)
  // 造物 IPC 在主进程里换成桩:「加入造物」真跑会写进宿主家目录的登记表(台架用的是真实家目录),这里只记调用
  await app.evaluate(({ ipcMain }) => {
    globalThis.__adoptCalls = []
    globalThis.__registered = []
    for (const ch of ['products:register', 'products:isCreation']) ipcMain.removeHandler(ch)
    ipcMain.handle('products:register', (_e, source, within, strict) => { globalThis.__adoptCalls.push({ source, within, strict }); globalThis.__registered.push(source); return { ok: true, dir: source, name: source.split(/[\\/]/).pop(), product: {} } })
    ipcMain.handle('products:isCreation', (_e, dir) => globalThis.__registered.includes(dir))
  })
  await openSession(win, 'Demo main', 'pd-main')
  const details = win.locator('[data-tangu-details]')
  const showDetails = async () => {
    // 新档案的右栏先显示概览。切到详情时，概览和详情可能都已挂载。
    const toggle = win.locator('.dv-edge-right')
    if (!(await toggle.evaluate(el => el.classList.contains('is-on')))) await toggle.click()
    if (!(await details.isVisible())) await win.locator('.dv-tab [data-view-type="tangu-details"]').click()
    await details.waitFor()
  }
  await showDetails()
  const profile = details.locator('[data-project-profile]')
  const shots = {}
  const shot = (name) => path.join(home, `${name}.png`)

  // ── 1 入口闸 + 头部 ────────────────────────────────────────────────
  await profile.waitFor({ timeout: 15_000 }).catch(() => {})
  if (!(await profile.count())) { await win.screenshot({ path: shot('failure-no-profile') }); throw new StopEarly('项目会话的右栏没有渲染 PROJECT 详情') }
  await details.getByText('Demo Project', { exact: false }).first().waitFor().catch(() => {})
  const head = await profile.evaluate((el) => ({
    kind: (el.querySelector('.team-profile-identity h3') || {}).textContent,
    name: (el.querySelector('.team-profile-name') || {}).value,
    pathText: (el.querySelector('.project-profile-path button') || {}).textContent,
    state: (el.querySelector('.agent-state') || {}).textContent,
    tabs: Array.from(el.querySelectorAll('.agent-section-nav [role=tab]')).map((b) => b.textContent),
    hasOpen: !!el.querySelector('.profile-expand'),
  }))
  check('1 项目会话 → 右栏是 PROJECT 详情:头部 = 「项目」+ 可编辑名称 + 路径 + 状态行(会话数 + 分支*)、四个标签', head.kind === '项目' && head.name === 'Demo Project' && /Demo Project$/.test(head.pathText || '') && /3 个会话/.test(head.state) && /main\*/.test(head.state) && head.tabs.length === 4 && head.tabs.includes('协作') && head.hasOpen, JSON.stringify(head))
  check('1a 项目上下文只按会话拉一次(GET /agent/project-context?sessionId=pd-main)', seen.ctxGets.length >= 1 && seen.ctxGets.every((id) => id === 'pd-main'), JSON.stringify(seen.ctxGets))

  // ── 1h 加入造物:路径旁的按钮 → 原地加入(不复制、不移动);会话目录不变 ────────────────
  const addBtn = profile.locator('[data-project-creation="add"]')
  const addLabel = (await addBtn.textContent().catch(() => '')) || ''
  await addBtn.click().catch(() => {})
  const doneBtn = profile.locator('[data-project-creation="done"]')
  await doneBtn.waitFor({ timeout: 5_000 }).catch(() => {})
  const adoptCalls = await app.evaluate(() => globalThis.__adoptCalls || [])
  const adoptNotice = (await profile.locator('.profile-save-notice').textContent().catch(() => '')) || ''
  await details.screenshot({ path: shots.creationAdded = shot('project-creation-added-zh-light') })
  check('1h 路径旁「加入造物」→ products:register(项目目录, within = 项目目录);按钮换成「在造物中查看」,提示已加入;会话目录不变', /加入造物/.test(addLabel) && adoptCalls.length === 1 && adoptCalls[0].source === ctx.cwd && adoptCalls[0].within === ctx.cwd && adoptCalls[0].strict === false && /在造物中查看/.test((await doneBtn.textContent().catch(() => '')) || '') && /已加入造物：Demo Project/.test(adoptNotice) && (await profile.getAttribute('data-project-profile')) === ctx.cwd, JSON.stringify({ addLabel, adoptCalls, adoptNotice }))

  // ── 1b–1g 项目图标:emoji(选择器)→ 导入图片 → 图片上换 emoji → 移除;头部与侧栏组头同一份 ───────
  const emblem = profile.locator('.team-profile-hero .team-profile-emblem')
  const emblemIcon = emblem.locator(':scope > img, :scope > span:not(.agent-portrait-badge)')
  const wsHead = win.locator('.t2s-folder-row').filter({ hasText: 'Demo Project' }).first().locator('.t2s-lead')
  const defaultHead = win.locator('.t2s-folder-row').filter({ hasText: '默认项目' }).first().locator('.t2s-lead')
  check('1b 未设图标:头部 = 仓库文件夹图标,侧栏组头 = 文件夹图标', await emblem.locator(':scope > svg').count() === 1 && await emblemIcon.count() === 0 && await wsHead.count() === 1 && await wsHead.locator('.t2s-project-icon').count() === 0)
  const pickBtn = profile.locator('[data-project-icon-emoji]')
  const picker = win.locator('body > .amx-db-popwrap .amx-iconpick')
  const openPicker = async () => { await profile.locator('.team-profile-hero .agent-portrait-slot').hover(); await pickBtn.click(); await picker.waitFor() }
  await openPicker()
  const [btnBox, pickBox, vp] = [await pickBtn.boundingBox(), await picker.boundingBox(), await win.evaluate(() => [innerWidth, innerHeight])]
  check('1c 笑脸 → emoji 选择器挂在 body 上、完整落在视口内、贴着按钮', !!pickBox && pickBox.x >= 0 && pickBox.y >= 0 && pickBox.x + pickBox.width <= vp[0] && pickBox.y + pickBox.height <= vp[1] && Math.abs(pickBox.y - (btnBox.y + btnBox.height)) < 40 && Math.abs(pickBox.x + pickBox.width - btnBox.x) < 320, JSON.stringify({ btnBox, pickBox, vp }))
  await win.waitForTimeout(400) // 入场淡入走完再量 / 截图
  await win.screenshot({ path: shots.iconPicker = shot('project-icon-picker-zh-light') })
  const items = picker.locator('.amx-iconpick-item')
  const emojiA = (await items.nth(0).textContent()).trim(), emojiB = (await items.nth(1).textContent()).trim()
  await items.nth(0).click()
  await win.waitForTimeout(500)
  check('1d 选 emoji → POST icon { emoji } 立即落盘(不经保存栏、不走 PUT settings);头部与侧栏组头都换成它,默认工作区组头不受影响', seen.iconPosts.at(-1)?.emoji === emojiA && !seen.settingsPuts.length && (await emblemIcon.textContent()) === emojiA && (await wsHead.locator('.t2s-project-icon').textContent()) === emojiA && await defaultHead.locator('.t2s-project-icon').count() === 0 && await profile.locator('.agent-profile-save button.primary').count() === 0, JSON.stringify({ post: seen.iconPosts.at(-1), puts: seen.settingsPuts.length, emojiA }))
  await profile.locator('.team-profile-hero input[type=file]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: ICON_PNG })
  await emblem.locator(':scope > img').waitFor({ timeout: 5_000 }).catch(() => {})
  await wsHead.locator('img.t2s-project-icon').waitFor({ timeout: 5_000 }).catch(() => {})
  const post = seen.iconPosts.at(-1)
  const loaded = (loc) => loc.evaluate((img) => img.complete && img.naturalWidth > 0).catch(() => false)
  check('1e 导入图片 → POST /agent/project-context/icon { sessionId, dataURL };头部与侧栏组头显示该图(已解码),emoji 退场', !!post && post.sessionId === 'pd-main' && /^data:image\/png;base64,/.test(post.data) && await loaded(emblem.locator(':scope > img')) && await loaded(wsHead.locator('img.t2s-project-icon')) && await emblem.locator(':scope > span:not(.agent-portrait-badge)').count() === 0, JSON.stringify({ post: post && { ...post, data: post.data.slice(0, 30) }, gets: seen.iconGets }))
  await win.screenshot({ path: shots.iconImage = shot('project-icon-image-zh-light') })
  await openPicker()
  await items.nth(1).click()
  await win.waitForTimeout(500)
  check('1f 有图时选 emoji → 一笔 POST icon { emoji }(旧图由引擎删);头部与侧栏换成新 emoji、图片退场', !seen.iconDeletes.length && seen.iconPosts.at(-1)?.emoji === emojiB && (await emblemIcon.textContent()) === emojiB && (await wsHead.locator('.t2s-project-icon').textContent()) === emojiB && await wsHead.locator('img').count() === 0, JSON.stringify({ dels: seen.iconDeletes, post: seen.iconPosts.at(-1) }))
  await openPicker()
  await picker.locator('.amx-db-opt-clear').click()
  await win.waitForTimeout(500)
  check('1g 选择器「移除图标」→ DELETE;头部与侧栏组头回到文件夹图标', seen.iconDeletes.join() === 'pd-main' && await emblemIcon.count() === 0 && await emblem.locator(':scope > svg').count() === 1 && await wsHead.locator('.t2s-project-icon').count() === 0, JSON.stringify(seen.iconDeletes))
  // 留一个 emoji 给后面的英文 × 暗色截图看观感
  await openPicker()
  await items.nth(0).click()
  await win.waitForTimeout(400)

  // ── 2 Agents 页:执行者 = 会话推导,当前会话置顶 ─────────────────────
  const rows = () => profile.locator('[data-project-executor]').evaluateAll((els) => els.map((el) => ({ key: el.dataset.projectExecutor, tag: (el.querySelector('.project-executor-tag') || {}).textContent || '', status: (el.querySelector('.team-member-status') || {}).textContent || '' })))
  let list = await rows()
  check('2 执行者列表:xyra(当前会话,置顶)→ coder → 临时配队;状态行带会话数与最近活动', list.map((r) => r.key).join(',') === 'agent:xyra,agent:coder,party:pd-team' && list[0].tag === '当前会话' && /1 个会话/.test(list[1].status) && /临时配队/.test(list[2].status), JSON.stringify(list))
  await sleep(350) // 导航滑块与入场动画走完再量,量到中间帧会假红
  check('2a 所有页面不横向溢出(Agents)', await noOverflow(profile), await overflowReport(profile))
  await win.waitForTimeout(300)
  await dismissToasts(win)
  await details.screenshot({ path: shots.agentsLight = shot('project-agents-zh-light') })
  await profile.locator('[data-project-executor="agent:coder"] .team-member-open').click()
  const coderDetail = profile.locator('[data-project-executor-detail="agent:coder"]')
  await coderDetail.locator('[data-agent-profile="coder"]').waitFor()
  check('3 点执行者行 → 就地打开该 Agent 的紧凑详情,返回键在场', await coderDetail.isVisible() && await profile.locator('.team-member-heading button').filter({ hasText: '返回项目' }).count() === 1)
  await profile.locator('.team-member-heading button').filter({ hasText: '返回项目' }).click()
  check('3a 返回项目后 Agents 列表复现', await profile.locator('[data-project-executor="agent:xyra"]').isVisible())
  await profile.locator('[data-project-executor="party:pd-team"] .team-member-open').click()
  const partyDetail = profile.locator('[data-project-executor-detail="party:pd-team"]')
  await partyDetail.locator('[data-team-profile]').waitFor()
  check('3b 点临时配队 → 就地打开 TEAM 详情(嵌套)', await partyDetail.isVisible())
  await profile.locator('.team-member-heading button').filter({ hasText: '返回项目' }).click()

  // ── 4 配置页:指令文件空态 → 创建 → 编辑 → 保存 ────────────────────────
  await profile.getByRole('tab', { name: '配置', exact: true }).click()
  const docCard = profile.locator('[data-project-doc]')
  await docCard.waitFor()
  const emptyButtons = await docCard.locator('.project-card-actions button').allTextContents()
  check('4 指令文件空态:说明 + 「创建 .tangu/AGENTS.md」+ 「让 Tangu 生成」', emptyButtons.length === 2 && /创建 \.tangu\/AGENTS\.md/.test(emptyButtons[0]) && /让 Tangu 生成/.test(emptyButtons[1]) && (await docCard.textContent()).includes('尚未创建'), JSON.stringify(emptyButtons))
  check('4a 技能卡列出两条,旧位置那条打标;计划卡列出「Ship v1」', await profile.locator('[data-project-skills] .project-row').count() === 2 && await profile.locator('[data-project-skills] .project-chip.warn').count() === 1 && (await profile.locator('[data-project-plans]').textContent()).includes('Ship v1'))
  await docCard.locator('.project-card-actions button').first().click()
  await docCard.locator('textarea').waitFor()
  check('4b 点创建 → POST init 一次 → 编辑器出现且带骨架正文,状态芯片变「已生效」', seen.init === 1 && (await docCard.locator('textarea').inputValue()) === TEMPLATE && (await docCard.textContent()).includes('已生效'), `init=${seen.init}`)
  await docCard.locator('textarea').fill(TEMPLATE + '\nRun npm test before committing.\n')
  const saveBtn = profile.locator('.agent-profile-save button.primary')
  await saveBtn.waitFor()
  await saveBtn.click()
  await profile.locator('.profile-save-notice').waitFor()
  const put = seen.docPuts[0]
  check('4c 保存 → PUT /agent/project-context/doc 带 sessionId + 正文 + 读出时的 mtime(冲突检测),不传路径', !!put && put.sessionId === 'pd-main' && /Run npm test/.test(put.content) && put.expectedMtimeMs === 1000 && !('path' in put), JSON.stringify(put))
  check('4d 保存后提示「已保存」、保存栏收起', (await profile.locator('.profile-save-notice').textContent()).includes('已保存') && await saveBtn.count() === 0)
  // ── 4f 项目记忆:列出条目(长的完整折行)→ 删一条(带读出时的版本)→ 冲突时重载、不硬删 ──
  const memCard = profile.locator('[data-project-memory]')
  const memRows = memCard.locator('[data-project-memory-entry]')
  const longRow = memCard.locator('[data-project-memory-entry="pm-2"] span')
  const wraps = await longRow.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight) * 1.5)
  check('4f 项目记忆卡列出三条、带用量;长条目完整折行(不省略)', await memRows.count() === 3 && (await memCard.textContent()).includes('3 条') && wraps, `rows=${await memRows.count()} wraps=${wraps}`)
  await memCard.scrollIntoViewIfNeeded()
  await win.waitForTimeout(200)
  await memCard.screenshot({ path: shots.memoryLight = shot('project-memory-zh-light') })
  check('4f2 有记忆时卡头带「打开记忆文件夹」(不点:真 Electron 里会弹出 Finder)', await memCard.locator('button[aria-label="打开记忆文件夹"]').count() === 1)
  await memCard.locator('[data-project-memory-entry="pm-1"] button.danger').click()
  await memCard.locator('[data-project-memory-entry="pm-1"]').waitFor({ state: 'detached' })
  const forget = seen.memoryForgets[0]
  check('4g 点删除 → DELETE /agent/project-context/memory 带 sessionId + 条目 id + 读出时的版本;该条消失、其余还在', !!forget && forget.sessionId === 'pd-main' && forget.id === 'pm-1' && forget.expectedVersion === 'v1' && await memRows.count() === 2, JSON.stringify(forget))
  seen.memoryConflictOnce = true
  await memCard.locator('[data-project-memory-entry="pm-3"] button.danger').click()
  await profile.locator('.agent-profile-error').waitFor()
  check('4h 别处刚改过(409)→ 提示重新载入、这一条没被删', (await profile.locator('.agent-profile-error').textContent()).includes('重新载入') && await memRows.count() === 2 && seen.memoryForgets.length === 2, `forgets=${seen.memoryForgets.length}`)
  // ── 4h2 原地改一条(11-03):点铅笔 → 输入框 → 回车 → PATCH 带 sessionId + id + 新句子 + 读出时的版本;Esc 放弃不发请求 ──
  const editRow = memCard.locator('[data-project-memory-entry="pm-3"]')
  await editRow.locator('button[aria-label="修改这条记忆"]').click()
  await editRow.locator('textarea.project-memory-edit').press('Escape')
  const escaped = await editRow.locator('textarea.project-memory-edit').count() === 0 && seen.memoryEdits.length === 0
  await editRow.locator('button[aria-label="修改这条记忆"]').click()
  const editBox = editRow.locator('textarea.project-memory-edit')
  await editBox.fill('这个项目的界面文案先写中文稿，再补英文；两种都要给。')
  await memCard.screenshot({ path: shots.memoryEditing = shot('project-memory-editing-zh-light') })
  await editBox.press('Enter')
  await editRow.locator('span').waitFor()
  const edit = seen.memoryEdits[0]
  check('4h2 改一条:Esc 放弃不发请求;回车 → PATCH 带 sessionId + id + 新句子 + 版本;那一行换成新句子、提示已保存',
    escaped && !!edit && edit.sessionId === 'pd-main' && edit.id === 'pm-3' && edit.fact === '这个项目的界面文案先写中文稿，再补英文；两种都要给。' && typeof edit.expectedVersion === 'string' && Object.keys(edit).length === 4
      && (await editRow.locator('span').textContent()).includes('两种都要给') && (await profile.locator('.profile-save-notice, .agent-profile-notice').first().textContent().catch(() => '')).includes('已保存'),
    JSON.stringify({ escaped, edit }))
  // ── 4i 待确认候选:记忆卡里另起一组,逐条「采纳 / 丢弃」;采纳才进记忆,那条不在了就重载 ──
  const pending = memCard.locator('[data-project-memory-candidates]')
  const pendRows = pending.locator('[data-project-memory-candidate]')
  const pendText = await pending.textContent()
  check('4i 记忆卡里另起一组「等你确认」:三条候选各带「采纳 / 丢弃」,说明写明采纳前 Agent 读不到', await pendRows.count() === 3 && pendText.includes('等你确认：3 条') && pendText.includes('Agent 读不到') && await pendRows.first().getByRole('button').count() === 2, pendText)
  await pendRows.first().getByRole('button', { name: '采纳', exact: true }).click()
  await memCard.locator('[data-project-memory-candidate="pc-1"]').waitFor({ state: 'detached' })
  const adopt = seen.memoryCandidates[0]
  check('4j 点采纳 → POST /agent/project-context/memory/candidate 只带 sessionId + 候选 id + adopt;该条进了记忆清单、候选少一条', !!adopt && adopt.sessionId === 'pd-main' && adopt.id === 'pc-1' && adopt.action === 'adopt' && Object.keys(adopt).length === 3 && await memRows.count() === 3 && await pendRows.count() === 2 && (await memRows.last().textContent()).includes('ci.example.test'), JSON.stringify(adopt))
  seen.memoryCandidateGoneOnce = true
  await memCard.locator('[data-project-memory-candidate="pc-2"]').getByRole('button', { name: '丢弃', exact: true }).click()
  await profile.locator('.agent-profile-error').waitFor()
  const goneText = await profile.locator('.agent-profile-error').textContent()
  check('4k 那条已经不在了(404)→ 提示已重新载入,不报成功', goneText.includes('已经不在了') && await memRows.count() === 3, goneText)
  // 别处正在改(409 MEMORY_BUSY):候选还在,话不能说成「已经不在了」
  seen.memoryCandidateBusyOnce = true
  await memCard.locator('[data-project-memory-candidate="pc-2"]').getByRole('button', { name: '丢弃', exact: true }).click()
  await profile.locator('.agent-profile-error').filter({ hasText: '请再点一次' }).waitFor()
  check('4k2 别处正在改(409)→ 提示再点一次,候选还在', await pendRows.count() === 2 && !(await profile.locator('.agent-profile-error').textContent()).includes('已经不在了'), await profile.locator('.agent-profile-error').textContent())
  await memCard.locator('[data-project-memory-candidate="pc-2"]').getByRole('button', { name: '丢弃', exact: true }).click()
  await memCard.locator('[data-project-memory-candidate="pc-2"]').waitFor({ state: 'detached' })
  check('4l 点丢弃 → 同一路由带 dismiss;候选消失、记忆清单不变', seen.memoryCandidates.at(-1).action === 'dismiss' && seen.memoryCandidates.at(-1).id === 'pc-2' && await pendRows.count() === 1 && await memRows.count() === 3, JSON.stringify(seen.memoryCandidates.map((c) => `${c.id}:${c.action}`)))
  // ── 4m 写满压缩的记录:记忆卡末尾一行,默认收起;展开是被合并 / 去掉的原句,逐句「恢复」 ──
  const compacted = memCard.locator('[data-project-memory-compacted]')
  const removedRows = compacted.locator('[data-project-memory-removed]')
  const openCompacted = async () => { if (!(await compacted.evaluate((el) => el.open))) await compacted.locator('summary').click(); await removedRows.first().waitFor({ state: 'visible' }) }
  const sumText = await compacted.locator('summary').textContent()
  check('4m 记忆卡末尾一行「写满时压缩过」:前后条数 + 可恢复句数;默认收起(原句不可见)', sumText.includes('31 条 → 3 条') && sumText.includes('可恢复的原句：2 条') && sumText.includes('小时前') && !(await compacted.evaluate((el) => el.open)) && !(await removedRows.first().isVisible()), sumText)
  await openCompacted()
  const longRemoved = compacted.locator('[data-project-memory-removed="pr-1"] span')
  const removedWraps = await longRemoved.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight) * 1.5)
  const compactedText = await compacted.textContent()
  check('4n 展开 → 两句原句各带「恢复」,长句完整折行;说明写明恢复后的压缩不再改它', await removedRows.count() === 2 && await compacted.getByRole('button', { name: '恢复', exact: true }).count() === 2 && removedWraps && compactedText.includes('之后的压缩不再改它'), `rows=${await removedRows.count()} wraps=${removedWraps}`)
  await compacted.scrollIntoViewIfNeeded() // 记忆卡比右栏高:截整栏、把这一段滚到眼前(截卡片只截得到露出来的那半)
  await win.waitForTimeout(200)
  await details.screenshot({ path: shots.memoryCompacted = shot('project-memory-compacted-zh-light') })
  seen.memoryRestoreGoneOnce = true
  await compacted.locator('[data-project-memory-removed="pr-1"]').getByRole('button', { name: '恢复', exact: true }).click()
  await profile.locator('.agent-profile-error').filter({ hasText: '不在记录里' }).waitFor()
  check('4o 那一句已经不在记录里(404)→ 提示已重新载入,不报成功、清单没变', await memRows.count() === 3 && seen.memoryRestores.length === 1, await profile.locator('.agent-profile-error').textContent())
  await openCompacted()
  await compacted.locator('[data-project-memory-removed="pr-1"]').getByRole('button', { name: '恢复', exact: true }).click()
  await compacted.locator('[data-project-memory-removed="pr-1"]').waitFor({ state: 'detached' })
  const restore = seen.memoryRestores.at(-1)
  check('4p 点恢复 → POST /agent/project-context/memory/restore 只带 sessionId + 那一句的 id;原句记回清单末尾、记录里少一句', restore.sessionId === 'pd-main' && restore.id === 'pr-1' && Object.keys(restore).length === 2 && await memRows.count() === 4 && (await memRows.last().textContent()).includes('staging database') && await removedRows.count() === 1 && (await compacted.locator('summary').textContent()).includes('可恢复的原句：1 条'), JSON.stringify(restore))
  // ── 4p2 分层(11-09):常驻 / 详情分开画;钉子发 /pin(带 id + 新状态 + 读出时的版本);详情点开看条目;整理记录能整次撤销 ──
  const layered = await memCard.evaluate((el) => ({
    flag: el.getAttribute('data-project-memory-layered'), heads: Array.from(el.querySelectorAll('.memory-layer-head')).map((h) => h.textContent),
    topics: Array.from(el.querySelectorAll('[data-memory-topic]')).map((r) => r.getAttribute('data-memory-topic')), chips: Array.from(el.querySelectorAll('.project-chip')).map((c) => c.textContent),
    pinnedRow: el.querySelector('[data-project-memory-entry="pm-3"]')?.getAttribute('data-pinned'), organize: !!el.querySelector('[data-memory-organize]'), records: !!el.querySelector('[data-memory-organize-records]'),
  }))
  check('4p2 分层的项目记忆:卡头「常驻 N 条 · 字数 / 上限」+「另有 1 份详情」;常驻 / 详情两个小标题;详情一行 + 归档一行;钉住的那条带标记;有「整理」和「整理记录」',
    layered.flag === 'true' && layered.heads.map((h) => h.split(' ')[0]).join('|') === '常驻|详情' && layered.topics.join(',') === 'history,archive' && layered.chips.some((c) => c.startsWith('常驻 4 条')) && layered.chips.includes('另有 1 份详情') && layered.pinnedRow === 'true' && layered.organize && layered.records, JSON.stringify(layered))
  await memCard.locator('[data-memory-topic="history"] .memory-layer-topic').click()
  await memCard.locator('[data-memory-layer-entry="pt-2"]').waitFor()
  const topicWraps = await memCard.locator('[data-memory-layer-entry="pt-2"] .memory-layer-text').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  await memCard.locator('[data-memory-organize-records]').click()
  await memCard.locator('[data-memory-organize-record="po-1"]').waitFor()
  await memCard.locator('[data-memory-details]').scrollIntoViewIfNeeded()
  await win.waitForTimeout(200)
  await details.screenshot({ path: shots.memoryLayers = shot('project-memory-layers-zh-light') })
  check('4p3 点开「来龙去脉」→ 两条原句,长句折行不溢出;你写的那条标出来、带「钉回常驻」;整理记录一行带「撤销」',
    await memCard.locator('[data-memory-topic="history"] [data-memory-layer-entry]').count() === 2 && topicWraps && (await memCard.locator('[data-memory-layer-entry="pt-2"]').textContent()).includes('你写的')
      && await memCard.locator('[data-memory-layer-entry="pt-1"] button[aria-label="钉回常驻"]').count() === 1 && await memCard.locator('[data-memory-organize-record="po-1"]').getByRole('button', { name: '撤销这次整理' }).count() === 1,
    `wraps=${topicWraps}`)
  await memCard.locator('[data-project-memory-entry="pm-2"] .memory-layer-pin').click()
  await memCard.locator('[data-project-memory-entry="pm-2"][data-pinned="true"]').waitFor()
  const pin = seen.memoryPins[0]
  check('4p4 点常驻一条的钉子 → POST /agent/project-context/memory/pin 带 sessionId + id + pinned:true + 读出时的版本;那一行变成钉住', !!pin && pin.sessionId === 'pd-main' && pin.id === 'pm-2' && pin.pinned === true && typeof pin.expectedVersion === 'string', JSON.stringify(pin))
  await memCard.locator('[data-memory-organize-record="po-1"]').getByRole('button', { name: '撤销这次整理' }).click()
  await memCard.locator('[data-memory-details]').waitFor({ state: 'detached' })
  const orgUndo = seen.memoryUndos[0]
  check('4p5 整理记录点「撤销」→ POST /organize/undo 只带 sessionId + 记录 id;挪出去的三条回到常驻、详情那段消失', !!orgUndo && orgUndo.sessionId === 'pd-main' && orgUndo.id === 'po-1' && Object.keys(orgUndo).length === 2 && await memRows.count() === 7, `${JSON.stringify(orgUndo)} rows=${await memRows.count()}`)
  // ── 4q 写满被压缩 → 通知:会话活动里冒出 project_memory_compacted → 弹一条(只弹一次),点「查看」到项目详情 ──
  await dismissToasts(win)
  seen.compactedActivity = true
  const toast = win.locator('.ntf-text').filter({ hasText: '写满了' })
  await toast.first().waitFor({ timeout: 15_000 })
  await sleep(3200) // 再过一轮轮询:同一条活动不该弹第二次
  const toastText = await toast.first().textContent()
  check('4q 会话活动里冒出「项目记忆写满被压缩」→ 弹一条通知(只一条):写明项目名、原句能逐句恢复,带「查看」', await toast.count() === 1 && toastText.includes('Demo Project') && toastText.includes('逐句恢复') && await win.locator('.ntf-action').filter({ hasText: '查看' }).count() === 1, toastText)
  await win.screenshot({ path: shots.compactedToast = shot('project-memory-compacted-toast-zh-light') })
  seen.compactedActivity = false
  await dismissToasts(win)
  // ── 4r 通知的「查看」落到那一条(10-17 用户:只打开了 Tangu 详情,没到对应条目):先切到 Agent 页,点了要回到「配置 › 项目记忆」──
  const inPanel = (el) => {
    let sc = el.parentElement
    while (sc && !(/(auto|scroll)/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight)) sc = sc.parentElement
    const r = el.getBoundingClientRect(), b = (sc || document.documentElement).getBoundingClientRect()
    return r.top >= b.top - 1 && r.top < b.bottom - 20
  }
  const settingsTab = () => details.locator('[data-project-profile]').getByRole('tab', { name: '配置', exact: true })
  await profile.getByRole('tab', { name: 'Agent', exact: true }).click()
  seen.candidatesActivity = true
  const candToast = win.locator('.ntf').filter({ hasText: '等你确认' })
  await candToast.first().waitFor({ timeout: 15_000 })
  await candToast.first().locator('.ntf-action').click()
  const pc3 = details.locator('[data-project-profile] [data-project-memory-candidate="pc-3"]')
  await details.locator('[data-project-profile] [data-project-memory-candidate="pc-3"][data-record-flash]').waitFor({ timeout: 5000 })
  await sleep(700) // 平滑滚动
  check('4r 「事实等你确认」通知点「查看」→ 切回配置页,末条截断的那句也认得出:只亮 pc-3、滚进视野', await settingsTab().getAttribute('aria-selected') === 'true' && await details.locator('[data-record-flash]').count() === 1 && await pc3.evaluate(inPanel), `selected=${await settingsTab().getAttribute('aria-selected')} flashed=${await details.locator('[data-record-flash]').count()}`)
  await details.screenshot({ path: shots.viewCandidate = shot('project-memory-view-candidate-zh-light') })
  seen.candidatesActivity = false
  await dismissToasts(win)
  // 第二次压缩:已经开着同一个项目的详情(不重挂),令牌变了照样落 —— 「被合并的原句」展开、滚进视野
  await details.locator('[data-project-profile]').getByRole('tab', { name: 'Agent', exact: true }).click()
  seen.compactedActivity = 2
  const compToast = win.locator('.ntf').filter({ hasText: '写满了' })
  await compToast.first().waitFor({ timeout: 15_000 })
  await compToast.first().locator('.ntf-action').click()
  const foldedRemoved = details.locator('[data-project-profile] [data-project-memory-compacted]')
  await foldedRemoved.waitFor()
  await sleep(700)
  check('4s 「写满被压缩」通知点「查看」→ 配置页、被合并的原句展开并滚进视野', await settingsTab().getAttribute('aria-selected') === 'true' && await foldedRemoved.evaluate((el) => el.open) && await foldedRemoved.evaluate(inPanel), `open=${await foldedRemoved.evaluate((el) => el.open)}`)
  seen.compactedActivity = false
  await dismissToasts(win)
  await details.locator('[data-act="details-back"]').click()
  await settingsTab().click()
  check('4e 配置页不横向溢出', await noOverflow(profile), await overflowReport(profile))
  await win.waitForTimeout(300)
  await details.screenshot({ path: shots.settingsLight = shot('project-settings-zh-light') })

  // ── 5 本机默认项:默认执行者 → 保存 → Agents 页出现星标 ──────────────────
  await profile.locator('[data-project-defaults] select').first().selectOption('agent:coder')
  await profile.locator('[data-project-defaults] select').nth(1).selectOption('full-auto')
  await profile.locator('.agent-profile-save button.primary').click()
  await win.waitForTimeout(400)
  const settingsPut = seen.settingsPuts.at(-1)
  check('5 默认项保存 → PUT settings { defaultAgent: coder, approvalMode: full-auto },不带 defaultTeam', !!settingsPut && settingsPut.sessionId === 'pd-main' && settingsPut.settings.defaultAgent === 'coder' && settingsPut.settings.approvalMode === 'full-auto' && !settingsPut.settings.defaultTeam, JSON.stringify(settingsPut))
  await profile.getByRole('tab', { name: 'Agent', exact: true }).click()
  list = await rows()
  check('5a Agent 页 coder 行带「项目默认」星标,行动作按钮 aria-pressed=true', list[1].key === 'agent:coder' && await profile.locator('[data-project-executor="agent:coder"] .project-inline-actions button[aria-pressed="true"]').count() === 1, JSON.stringify(list))
  // 星标按钮直接切换默认(不经保存栏):点 xyra 的「设为项目默认」→ PUT { defaultAgent: xyra },coder 星标移走
  await profile.locator('[data-project-executor="agent:xyra"] .project-inline-actions button').nth(1).click()
  await win.waitForTimeout(400)
  check('5b 行内「设为项目默认」立即写 PUT settings { defaultAgent: xyra } 并保留别的键(approvalMode)', seen.settingsPuts.at(-1)?.settings.defaultAgent === 'xyra' && seen.settingsPuts.at(-1)?.settings.approvalMode === 'full-auto' && await profile.locator('[data-project-executor="agent:xyra"] .project-inline-actions button[aria-pressed="true"]').count() === 1, JSON.stringify(seen.settingsPuts.at(-1)))

  // ── 6 Git 页 ───────────────────────────────────────────────────────
  await profile.getByRole('tab', { name: 'Git', exact: true }).click()
  const gitCard = profile.locator('[data-project-git]')
  await gitCard.waitFor()
  const gitText = await gitCard.textContent()
  check('6 Git 摘要:分支 main、上游 origin/main 领先 2、改动芯片(已暂存 1 / 未暂存 2 / 未跟踪 1)、远端地址', /main/.test(gitText) && /origin\/main/.test(gitText) && /领先 2/.test(gitText) && /已暂存 1/.test(gitText) && /未暂存 2/.test(gitText) && /未跟踪 1/.test(gitText) && /github\.com\/forsion\/demo/.test(gitText), gitText.slice(0, 200))
  check('6a 改动列表 4 行(XY 码 + 路径),最近提交 2 行', await profile.locator('[data-project-git-changes] .project-git-change').count() === 4 && await profile.locator('[data-project-git-commits] .project-git-commit').count() === 2 && (await profile.locator('[data-project-git-changes] h3').textContent()).includes('4 处改动'))
  const actions = await gitCard.locator('[data-project-git-actions] button').allTextContents()
  check('6b 动作行:在终端打开 / 在文件管理器中显示 / 复制路径 / 刷新 / 打开 GitHub(远端在 GitHub 才有,排在最后)', actions.length === 5 && /终端/.test(actions[0]) && /文件管理器/.test(actions[1]) && /复制路径/.test(actions[2]) && /刷新/.test(actions[3]) && /打开 GitHub/.test(actions[4]), JSON.stringify(actions))
  const getsBefore = seen.ctxGets.length
  await gitCard.locator('[data-project-git-actions] button').nth(3).click()
  await win.waitForTimeout(500)
  check('6c 刷新 → 重拉一次项目上下文', seen.ctxGets.length === getsBefore + 1)
  check('6d Git 页不横向溢出', await noOverflow(profile), await overflowReport(profile))
  await win.waitForTimeout(300)
  await details.screenshot({ path: shots.gitLight = shot('project-git-zh-light') })
  await win.screenshot({ path: shots.windowLight = shot('project-window-zh-light') })

  // ── 6e–6m Git 写动作(用户点的;假引擎只记请求、按引擎口径改 ctx.git)──
  const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(120) } return false }
  const writeRow = gitCard.locator('[data-project-git-write]')
  const writeLabels = await writeRow.locator('button').allTextContents()
  check('6e 写动作行:提交… / 新建分支… / 拉取 / 推送（2）(有上游才有拉取;领先 2 → 推送带数,不落后 → 拉取不带数)', writeLabels.length === 4 && /提交/.test(writeLabels[0]) && /新建分支/.test(writeLabels[1]) && writeLabels[2].trim() === '拉取' && /推送（2）/.test(writeLabels[3]), JSON.stringify(writeLabels))
  await writeRow.locator('[data-git-action="commit"]').click()
  const form = profile.locator('[data-project-git-commit-form]')
  const gitError = profile.locator('[data-project-git-error]')
  await form.waitFor()
  const generated = await until(async () => (await form.locator('textarea').inputValue()).startsWith('feat: add git actions'))
  check('6f 点「提交…」→ 展开提交框;POST git/message 带 sessionId,生成的信息填进输入框', generated && seen.gitMessages.length === 1 && seen.gitMessages[0].sessionId === 'pd-main', JSON.stringify(seen.gitMessages))
  const fileRows = await form.locator('[data-project-git-files] li').allTextContents()
  check('6f3 提交框先列出这次会提交的完整清单(POST git/pending):4 项,含未跟踪的 notes.txt', seen.gitPendings.length === 1 && fileRows.length === 4 && fileRows.some((r) => r.includes('notes.txt')) && /会提交这 4 项改动/.test(await form.textContent()), JSON.stringify(fileRows))
  const identityLine = form.locator('[data-project-git-identity]')
  check('6f4 提交框写明这次署谁的名(由 Forsion 账号推出来的 → 可以去设置里改)', (await identityLine.getAttribute('data-project-git-identity')) === 'forsion' && /署名：Dave <dave@noreply\.git\.forsion\.example>/.test(await identityLine.textContent()) && /修改/.test(await identityLine.locator('button').textContent()), await identityLine.textContent().catch(() => ''))
  // 收起提交框只是「取消」:「放弃修改」会被读成丢弃代码改动(截图自查抓到过)
  const formButtons = await form.locator('button').allTextContents()
  check('6f2 提交框按钮:(身份那一行的)修改 / 重新生成 / 取消 / 提交;取消与提交同一行', formButtons.join('|') === '修改|重新生成|取消|提交' && await form.locator('.project-git-commit-confirm button').evaluateAll((els) => new Set(els.map((el) => Math.round(el.getBoundingClientRect().top))).size === 1), JSON.stringify(formButtons))
  await dismissToasts(win)
  await details.screenshot({ path: shots.gitCommitForm = shot('project-git-commit-zh-light') })
  await form.locator('textarea').fill('fix: 手改过的提交信息')
  seen.staleOnce = true
  await form.locator('[data-git-action="commit-confirm"]').click()
  await until(async () => seen.gitPendings.length === 2)
  await gitError.waitFor()
  check('6g0 改动在看过清单之后又变了 → 本地化说明、重新拉清单、提交框和写好的信息都还在', /改动又变了/.test(await gitError.textContent()) && seen.gitPendings.length === 2 && await form.count() === 1 && (await form.locator('textarea').inputValue()) === 'fix: 手改过的提交信息' && seen.gitCommits[0]?.expect === 'tok-1', JSON.stringify({ commits: seen.gitCommits, pendings: seen.gitPendings.length }))
  await form.locator('[data-git-action="commit-confirm"]').click()
  const closed = await until(async () => (await form.count()) === 0)
  const firstCommit = await profile.locator('[data-project-git-commits] .project-git-commit strong').first().textContent().catch(() => '')
  check('6g 再点提交 → POST git/commit { sessionId, 手改后的信息, expect = 新清单的指纹 };提交框收起,最近提交第一条是它,改动清空', closed && seen.gitCommits.length === 2 && seen.gitCommits[1].sessionId === 'pd-main' && seen.gitCommits[1].message === 'fix: 手改过的提交信息' && seen.gitCommits[1].expect === 'tok-2' && firstCommit === 'fix: 手改过的提交信息' && await profile.locator('[data-project-git-changes]').count() === 0, JSON.stringify({ commits: seen.gitCommits, firstCommit }))
  await writeRow.locator('[data-git-action="branch"]').click()
  // 刚关掉的那个框还留着 80ms 退场替身(useExitGhost,带着原来的输入值),只认活的那个
  const liveDialog = win.locator('.dialog-overlay:not([data-lcl-exit]) .dialog')
  const promptInput = liveDialog.locator('.dialog-input')
  await promptInput.waitFor()
  check('6h 新建分支:对话框预填「设置 → Git」里的前缀 tangu/', (await promptInput.inputValue()) === 'tangu/', await promptInput.inputValue())
  await promptInput.fill('tangu/demo-x')
  await promptInput.press('Enter')
  await until(async () => seen.gitBranches.length === 1)
  await until(async () => /tangu\/demo-x/.test(await gitCard.textContent()))
  check('6h2 POST git/branch { sessionId, name: tangu/demo-x };分支变成它', seen.gitBranches[0]?.name === 'tangu/demo-x' && seen.gitBranches[0]?.sessionId === 'pd-main' && /tangu\/demo-x/.test(await gitCard.textContent()), JSON.stringify(seen.gitBranches))
  await writeRow.locator('[data-git-action="branch"]').click()
  await promptInput.waitFor()
  await promptInput.fill('bad..name')
  await promptInput.press('Enter')
  await gitError.waitFor()
  const errText = await gitError.textContent()
  check('6i 非法分支名 → Git 卡片里本地化报错 + git 原文(不是引擎英文原句)', /这不是一个合法的分支名/.test(errText) && /bad\.\.name/.test(await gitError.locator('pre').textContent()) && !/That is not a valid/.test(errText), errText)
  await dismissToasts(win)
  await details.screenshot({ path: shots.gitError = shot('project-git-error-zh-light') })
  await writeRow.locator('[data-git-action="push"]').click()
  await until(async () => seen.gitPushes.length === 1)
  await until(async () => /origin\/tangu\/demo-x/.test(await gitCard.textContent())) // 请求到了桩 ≠ 响应已渲染
  await until(async () => (await gitError.count()) === 0)
  check('6j 推送 → POST git/push;上游变成 origin/tangu/demo-x,上一次的错误条收起', seen.gitPushes.length === 1 && /origin\/tangu\/demo-x/.test(await gitCard.textContent()) && await gitError.count() === 0, await gitCard.textContent())
  // 6p 拉取(只快进):落后 3 → 按钮带数 → POST git/pull → 提示拉到几个、按钮上的数没了;已经没有要拉的 → 如实说;
  //    两边各有新提交 → 本地化说明 + 两边各几个 + 自己重读状态;Forsion Git 还没开通 → 说明 + 「打开 Forsion Git」(走统一的外链出口)
  const pullBtn = writeRow.locator('[data-git-action="pull"]')
  const saveNotice = profile.locator('.profile-save-notice')
  ctx.git = { ...ctx.git, behind: 3 }
  await gitCard.locator('[data-project-git-actions] button').nth(3).click()
  await until(async () => /拉取（3）/.test(await pullBtn.textContent().catch(() => '')))
  const pullLabel = await pullBtn.textContent()
  await dismissToasts(win)
  await details.screenshot({ path: shots.gitPull = shot('project-git-pull-zh-light') })
  await pullBtn.click()
  await until(async () => /拉取 3 个提交/.test(await saveNotice.textContent().catch(() => '')))
  check('6p 拉取:落后 3 → 「拉取（3）」;点了 → POST git/pull { sessionId };提示从上游拉到 3 个提交,按钮上的数收起', /拉取（3）/.test(pullLabel) && seen.gitPulls.length === 1 && seen.gitPulls[0].sessionId === 'pd-main' && seen.gitPulls[0].trust === false
    && /已从 origin\/tangu\/demo-x 拉取 3 个提交/.test(await saveNotice.textContent()) && (await pullBtn.textContent()).trim() === '拉取', JSON.stringify({ pullLabel, pulls: seen.gitPulls, notice: await saveNotice.textContent().catch(() => null) }))
  await pullBtn.click()
  await until(async () => /没有新的提交/.test(await saveNotice.textContent().catch(() => '')))
  check('6p2 没有要拉的 → 如实说「上游没有新的提交」,不报错', seen.gitPulls.length === 2 && /origin\/tangu\/demo-x 上没有新的提交/.test(await saveNotice.textContent()) && await gitError.count() === 0, await saveNotice.textContent().catch(() => null))
  seen.pullNext = 'diverged'
  const getsBeforeDiverged = seen.ctxGets.length
  await pullBtn.click()
  await gitError.waitFor()
  await until(async () => seen.ctxGets.length > getsBeforeDiverged)
  await until(async () => /落后 2/.test(await gitCard.textContent()))
  const divergedText = await gitError.textContent()
  check('6p3 两边各有新提交 → 本地化说明(只做快进、没有合并)+ 两边各几个 + 重读状态(领先 1 · 落后 2)', /只做快进/.test(divergedText) && /origin\/tangu\/demo-x: 2/.test(await gitError.locator('pre').textContent()) && !/both moved/.test(divergedText) && /领先 1/.test(await gitCard.textContent()) && /落后 2/.test(await gitCard.textContent()), divergedText)
  await dismissToasts(win)
  await details.screenshot({ path: shots.gitDiverged = shot('project-git-diverged-zh-light') })
  seen.pullNext = 'needs_setup'
  await pullBtn.click()
  const openSite = gitError.locator('[data-git-action="open-forsion-git"]')
  await openSite.waitFor()
  const setupText = await gitError.textContent()
  // 「应用内链接」缺省关 → 外链交给系统浏览器(主进程 shell.openExternal):换成记录,台架里不许真开浏览器
  await app.evaluate(({ shell }) => { globalThis.__pdOpened = []; shell.openExternal = async (url) => { globalThis.__pdOpened.push(String(url)) } })
  await openSite.click()
  await until(async () => (await app.evaluate(() => globalThis.__pdOpened.length)) > 0, 3000)
  const openedUrls = await app.evaluate(() => globalThis.__pdOpened)
  check('6p4 Forsion Git 还没开通 → 本地化说明(不贴网址原文)+ 「打开 Forsion Git」→ 站点地址交给外链出口', /还没有开通 Forsion Git/.test(setupText) && await gitError.locator('pre').count() === 0 && openedUrls.length === 1 && openedUrls[0].replace(/\/$/, '') === 'https://git.forsion.example', JSON.stringify({ setupText, openedUrls }))
  await dismissToasts(win)
  await details.screenshot({ path: shots.gitNeedsSetup = shot('project-git-needs-setup-zh-light') })
  // 6p5 仓库自带网络配置 → 说明 + 点名那几项 + 「信任这个仓库并继续」→ 同一个拉取带 trust:true 重发并成功
  seen.pullTransportGate = true
  const pullsBeforeGate = seen.gitPulls.length
  await pullBtn.click()
  const pullTrustRetry = gitError.locator('[data-git-action="trust-retry"]')
  await pullTrustRetry.waitFor()
  const transportText = await gitError.textContent()
  await pullTrustRetry.click()
  await until(async () => seen.gitPulls.length === pullsBeforeGate + 2)
  await until(async () => (await gitError.count()) === 0)
  check('6p5 仓库自带网络配置 → 本地化说明 + 点名配置项 + 「信任并继续」;点了 → 同一个拉取带 trust:true 重发并成功', /自带网络配置/.test(transportText) && /http\.proxy/.test(transportText) && seen.gitPulls.at(-2)?.trust === false && seen.gitPulls.at(-1)?.trust === true && await gitError.count() === 0, JSON.stringify({ transportText, pulls: seen.gitPulls.slice(-2) }))
  seen.pullTransportGate = false
  ctx.git = { ...ctx.git, ahead: 0, behind: 0 }
  // 6j2 推送被信任闸拦下 → 错误条给「信任这个仓库并继续」→ 带 trust:true 重发同一个推送
  seen.pushGate = true
  await writeRow.locator('[data-git-action="push"]').click()
  const trustRetry = gitError.locator('[data-git-action="trust-retry"]')
  await trustRetry.waitFor()
  const gateText = await gitError.textContent()
  await trustRetry.click()
  await until(async () => seen.gitPushes.some((b) => b.trust === true))
  await until(async () => (await gitError.count()) === 0)
  check('6j2 信任闸:未信任 → 本地化说明 + 风险项 + 「信任并继续」;点了 → 同一个推送带 trust:true 重发并成功', /执行程序的 Git 配置/.test(gateText) && /core\.hookspath/.test(gateText) && seen.gitPushes.at(-2)?.trust !== true && seen.gitPushes.at(-1)?.trust === true && await gitError.count() === 0, JSON.stringify(seen.gitPushes.slice(-2)))
  seen.pushGate = false
  // 6j3 读级风险(过滤器):改动标「未读取」+ 信任横幅;点信任 → POST git/trust → 横幅收起、改动读出来
  ctx.git = { ...ctx.git, changesUnread: true, configRisks: ['filter.evil.clean'], trusted: false, changes: [], changesTotal: 0, staged: 0, unstaged: 0, untracked: 0 }
  await gitCard.locator('[data-project-git-actions] button').nth(3).click()
  const banner = gitCard.locator('[data-project-git-untrusted]')
  await banner.waitFor()
  const bannerOk = /filter\.evil\.clean/.test(await banner.textContent()) && /未读取/.test(await gitCard.textContent())
  await dismissToasts(win)
  await details.screenshot({ path: shots.gitUntrusted = shot('project-git-untrusted-zh-light') })
  await banner.locator('[data-git-action="trust"]').click()
  await until(async () => (await banner.count()) === 0)
  check('6j3 读级风险:改动显示「未读取」+ 横幅列出风险项;点「信任这个仓库」→ POST git/trust,横幅收起、改动读出来', bannerOk && seen.gitTrusts.length === 1 && seen.gitTrusts[0].sessionId === 'pd-main' && await banner.count() === 0 && /a\.txt/.test(await profile.textContent()), JSON.stringify(seen.gitTrusts))
  // 6j4 子目录项目(大仓的一部分):只读说明,没有写动作
  ctx.git = { ...ctx.git, nested: true }
  await gitCard.locator('[data-project-git-actions] button').nth(3).click()
  await until(async () => (await gitCard.locator('[data-project-git-readonly="nested"]').count()) === 1)
  check('6j4 项目在更大的仓库里 → 只读说明,没有提交 / 分支 / 推送', await writeRow.count() === 0 && await gitCard.locator('[data-project-git-readonly="nested"]').count() === 1, await gitCard.textContent())
  ctx.git = { ...ctx.git, nested: false }
  // 6j5 推送超时(引擎回 400 + git_timeout):推送可能已经做完 → 说「结果未确认」并自己重读状态,不能当成确定的失败
  await gitCard.locator('[data-project-git-actions] button').nth(3).click()
  await writeRow.locator('[data-git-action="push"]').waitFor()
  seen.pushTimeoutOnce = true
  const getsBeforeTimeout = seen.ctxGets.length
  await writeRow.locator('[data-git-action="push"]').click()
  await gitError.waitFor()
  await until(async () => seen.ctxGets.length > getsBeforeTimeout)
  check('6j5 推送超时 → 「结果未确认」+ 自动重读项目状态', /没能确认/.test(await gitError.textContent()) && seen.ctxGets.length > getsBeforeTimeout, await gitError.textContent())

  ctx.git = { available: true, repo: false }
  await gitCard.locator('[data-project-git-actions] button').nth(3).click()
  const initBtn = gitCard.locator('[data-git-action="init"]')
  await initBtn.waitFor()
  check('6k 不是仓库 → 说明 + 「创建 Git 仓库」;没有提交 / 分支 / 推送', /不是 git 仓库/.test(await gitCard.textContent()) && await writeRow.count() === 0, await gitCard.textContent())
  await details.screenshot({ path: shots.gitInit = shot('project-git-init-zh-light') })
  await initBtn.click()
  await until(async () => (await writeRow.count()) === 1)
  check('6l 创建 → POST git/init { sessionId };面板回到仓库摘要,出现写动作行(无远端 → 没有推送键)', seen.gitInits.length === 1 && seen.gitInits[0].sessionId === 'pd-main' && await writeRow.count() === 1 && await writeRow.locator('[data-git-action="push"]').count() === 0, JSON.stringify(seen.gitInits))
  // 提交落下了,但钩子往里加了清单外的东西:引擎不撤(认不准哪个是我们的提交),本地化说明 + 点名文件,提交框收起、状态重读
  const getsBeforeHook = seen.ctxGets.length
  seen.hookOnce = true
  await writeRow.locator('[data-git-action="commit"]').click()
  await form.waitFor()
  await until(async () => (await form.locator('textarea').inputValue()).length > 0)
  await form.locator('[data-git-action="commit-confirm"]').click()
  await gitError.waitFor()
  const hookText = (await gitError.textContent()) || ''
  const hookClosed = await until(async () => (await form.count()) === 0)
  check('6l2 钩子往提交里加了清单外的文件 → 「提交已完成…没有撤回」+ 点名 .env;提交框收起、重读状态', /提交已完成/.test(hookText) && /没有撤回/.test(hookText) && /\.env/.test(hookText) && hookClosed && seen.ctxGets.length > getsBeforeHook, hookText)
  await details.screenshot({ path: shots.gitHookChanged = shot('project-git-hook-changed-zh-light') })
  // 提交请求超时:可能已经落下 —— 「结果未确认」+ 提交框同样收起(再点 = 重复提交)
  seen.commitTimeoutOnce = true
  await writeRow.locator('[data-git-action="commit"]').click()
  await form.waitFor()
  await until(async () => (await form.locator('textarea').inputValue()).length > 0)
  await form.locator('[data-git-action="commit-confirm"]').click()
  const timeoutClosed = await until(async () => (await form.count()) === 0)
  check('6l3 提交超时 → 「没能确认」+ 提交框收起', timeoutClosed && /没能确认/.test((await gitError.textContent().catch(() => '')) || ''), (await gitError.textContent().catch(() => '')) || '')
  // ── 6q 发布到 Forsion Git:仓库没有远端 + 引擎说这里发凭据 → 出现入口;仓库名让用户过目;发布后变成普通的有远端仓库 ──
  const publishBtn = writeRow.locator('[data-git-action="publish"]')
  check('6q 没有远端但引擎说这里没有 Forsion Git(没登录 / 没配)→ 问过引擎、不出现发布入口', seen.hostingGets.length > 0 && await publishBtn.count() === 0, JSON.stringify({ gets: seen.hostingGets.length, labels: await writeRow.locator('button').allTextContents() }))
  seen.hosting = { webUrl: 'https://git.forsion.example', name: 'Demo-Project' }
  await gitCard.locator('[data-project-git-actions] button').nth(3).click()
  await publishBtn.waitFor()
  check('6q2 引擎说这里发凭据 → 写动作行多出「发布到 Forsion Git…」(仍没有推送 / 拉取)', /发布到 Forsion Git/.test(await publishBtn.textContent()) && await writeRow.locator('[data-git-action="push"]').count() === 0 && await writeRow.locator('[data-git-action="pull"]').count() === 0, JSON.stringify(await writeRow.locator('button').allTextContents()))
  await details.screenshot({ path: shots.gitPublish = shot('project-git-publish-zh-light') })
  await publishBtn.click()
  await promptInput.waitFor()
  check('6q3 对话框预填由文件夹名整理出来的仓库名(Demo Project → Demo-Project),并说明会建私有仓库、推到哪个站', (await promptInput.inputValue()) === 'Demo-Project' && /私有仓库/.test(await liveDialog.textContent()) && /git\.forsion\.example/.test(await liveDialog.textContent()), await liveDialog.textContent())
  await promptInput.fill('我的项目')
  await promptInput.press('Enter')
  await until(async () => /仓库名/.test((await gitError.textContent().catch(() => '')) || '')) // 错误条上可能还留着上一条(6l3),等到是这一条
  check('6q4 名字不合规 → POST git/publish 被引擎拒:本地化说明,入口还在(可以换个名字再来)', seen.gitPublishes.length === 1 && seen.gitPublishes[0].name === '我的项目' && /仓库名只能用英文字母/.test(await gitError.textContent()) && await publishBtn.count() === 1, JSON.stringify({ publishes: seen.gitPublishes, err: await gitError.textContent() }))
  await publishBtn.click()
  await promptInput.waitFor()
  await promptInput.fill('demo-site')
  await promptInput.press('Enter')
  await until(async () => seen.gitPublishes.length === 2)
  await until(async () => (await publishBtn.count()) === 0)
  check('6q5 发布 → POST git/publish { sessionId, name };提示发布到的网页地址;入口收起,换成推送 / 拉取,摘要里有远端和上游', seen.gitPublishes[1]?.sessionId === 'pd-main' && seen.gitPublishes[1]?.name === 'demo-site' && /已发布到 https:\/\/git\.forsion\.example\/dave\/demo-site/.test(await saveNotice.textContent())
    && await publishBtn.count() === 0 && await writeRow.locator('[data-git-action="push"]').count() === 1 && await writeRow.locator('[data-git-action="pull"]').count() === 1 && /git\.forsion\.example\/dave\/demo-site/.test(await gitCard.textContent()) && await gitError.count() === 0, JSON.stringify({ publishes: seen.gitPublishes, notice: await saveNotice.textContent().catch(() => null), labels: await writeRow.locator('button').allTextContents() }))
  // ── 6r 远端在 GitHub:绑了 GitHub 账号的直接用它推拉(摘要多一行「账号」);没绑的只提示、不拦;认证失败时给出「去绑定」──
  const refreshGit = () => gitCard.locator('[data-project-git-actions] button').nth(3).click()
  const accountRow = gitCard.locator('[data-project-git-account]')
  const linkNote = gitCard.locator('[data-project-git-github-link]')
  const hostingBefore = seen.hostingGets.length
  ctx.git = { ...ctx.git, remote: 'https://github.com/dave/demo-site.git' }
  await refreshGit()
  await gitCard.locator('[data-project-git-actions] [data-git-open="github"]').waitFor()
  await until(async () => seen.hostingGets.length > hostingBefore)
  check('6r 远端在 GitHub、云端没开 GitHub 绑定(github:null)→ 问过引擎;只多一个「打开 GitHub」,没有账号行也没有提示', seen.hostingGets.length > hostingBefore && await accountRow.count() === 0 && await linkNote.count() === 0, JSON.stringify(await writeRow.locator('button').allTextContents()))
  seen.github = { linked: false, remote: true }
  await refreshGit()
  await linkNote.waitFor()
  check('6r2 没绑 GitHub → 一句提示 + 「去绑定」;推送 / 拉取照旧能点(只提示不拦)', /绑定 GitHub 账号后/.test(await linkNote.textContent()) && await linkNote.locator('[data-git-action="link-github"]').count() === 1
    && await writeRow.locator('[data-git-action="push"]').isEnabled() && await writeRow.locator('[data-git-action="pull"]').isEnabled() && await accountRow.count() === 0, await gitCard.textContent())
  await details.screenshot({ path: shots.gitGithubUnlinked = shot('project-git-github-unlinked-zh-light') })
  seen.pushGithubUnlinkedOnce = true
  await writeRow.locator('[data-git-action="push"]').click()
  await until(async () => /GitHub 没有接受/.test((await gitError.textContent().catch(() => '')) || ''))
  check('6r3 推送被 GitHub 拒、引擎报 github_not_linked → 本地化说明 + 错误条里也有「去绑定」', /还没有绑定 GitHub 账号/.test(await gitError.textContent()) && await gitError.locator('[data-git-action="link-github"]').count() === 1, (await gitError.textContent().catch(() => '')) || '')
  // 自带凭据的远端(引擎回 remote:false):界面拿到的地址是遮过的、看着一样,但引擎不会替他带绑定的账号 → 不提示
  seen.github = { linked: false, remote: false }
  await refreshGit()
  await until(async () => (await linkNote.count()) === 0)
  check('6r4 远端地址里自带凭据(引擎说 remote:false)→ 不出现绑定提示', await linkNote.count() === 0 && await accountRow.count() === 0, await gitCard.textContent())
  // 在浏览器里的账户中心绑好,窗口回到前台:不用点刷新,自己重读
  seen.github = { linked: true, login: 'dave-gh', remote: true }
  await win.evaluate(() => window.dispatchEvent(new Event('focus')))
  await accountRow.waitFor()
  check('6r5 绑好后窗口回到前台 → 自己重读:摘要多一行「账号 GitHub · @dave-gh」,提示收起,上一次「还没绑定」的报错也收起', /GitHub · @dave-gh/.test(await accountRow.textContent()) && await linkNote.count() === 0 && await gitCard.locator('[data-project-git-error]').count() === 0, await gitCard.textContent())
  await details.screenshot({ path: shots.gitGithubLinked = shot('project-git-github-linked-zh-light') })
  // ── 6s 没有远端时的另外两条出路:连接已有远端(贴地址)、发布到 GitHub(绑了的建私有仓库;没绑的先说去绑定,不发请求)──
  const noRemoteGit = () => { ctx.git = { ...ctx.git, remote: null, remotes: 0, upstream: null, ahead: 0, behind: 0 } }
  const connectBtn = writeRow.locator('[data-git-action="connect-remote"]')
  const publishGithubBtn = writeRow.locator('[data-git-action="publish-github"]')
  noRemoteGit(); seen.hosting = null; seen.github = null
  await refreshGit()
  await connectBtn.waitFor()
  check('6s 没有远端、云端没开 GitHub 绑定 → 有「连接已有远端…」,没有「发布到 GitHub…」', /连接已有远端/.test(await connectBtn.textContent()) && await publishGithubBtn.count() === 0, JSON.stringify(await writeRow.locator('button').allTextContents()))
  await connectBtn.click()
  await promptInput.waitFor()
  await promptInput.fill('http://insecure.example.com/x.git')
  await promptInput.press('Enter')
  await until(async () => /这个地址用不了/.test((await gitError.textContent().catch(() => '')) || ''))
  check('6s2 地址不收 → POST git/remote 被引擎拒:本地化说明,入口还在', seen.gitRemotes.length === 1 && seen.gitRemotes[0].sessionId === 'pd-main' && /以 https:\/\/ 或 git@ 开头/.test(await gitError.textContent()) && await connectBtn.count() === 1, JSON.stringify(seen.gitRemotes))
  await connectBtn.click()
  await promptInput.waitFor()
  await promptInput.fill('git@github.com:dave/existing.git')
  await promptInput.press('Enter')
  await until(async () => (await connectBtn.count()) === 0)
  check('6s3 连接 → POST git/remote { sessionId, url };提示连上了和上游;入口收起,换成推送 / 拉取', seen.gitRemotes[1]?.url === 'git@github.com:dave/existing.git' && /已连接远端/.test(await saveNotice.textContent()) && /origin\//.test(await saveNotice.textContent())
    && await writeRow.locator('[data-git-action="push"]').count() === 1 && await writeRow.locator('[data-git-action="pull"]').count() === 1 && await gitError.count() === 0, JSON.stringify({ remotes: seen.gitRemotes, notice: await saveNotice.textContent().catch(() => '') }))
  // 发布到 GitHub
  noRemoteGit(); seen.github = { linked: false, remote: false, name: 'Demo-Project' }
  await refreshGit()
  await publishGithubBtn.waitFor()
  await details.screenshot({ path: shots.gitNoRemote = shot('project-git-noremote-zh-light') })
  await publishGithubBtn.click()
  await until(async () => /先绑定你的 GitHub 账号/.test((await gitError.textContent().catch(() => '')) || ''))
  check('6s4 没绑 GitHub 点「发布到 GitHub…」→ 不发请求,说先去绑定 + 「去绑定」', seen.gitGithubPublishes.length === 0 && await gitError.locator('[data-git-action="link-github"]').count() === 1, (await gitError.textContent().catch(() => '')) || '')
  seen.github = { linked: true, login: 'dave-gh', remote: false, name: 'Demo-Project' }
  await refreshGit()
  await until(async () => (await gitError.count()) === 0 || !/先绑定/.test((await gitError.textContent().catch(() => '')) || ''), 3000).catch(() => {})
  await sleep(400) // 等 hosting 重读回来(按钮文案不变,没有可等的 DOM 变化)
  await publishGithubBtn.click()
  await promptInput.waitFor()
  check('6s5 绑了 → 对话框预填仓库名,写明在 @dave-gh 下建私有仓库', (await promptInput.inputValue()) === 'Demo-Project' && /@dave-gh/.test(await liveDialog.textContent()) && /私有仓库/.test(await liveDialog.textContent()), await liveDialog.textContent())
  await promptInput.press('Enter')
  await until(async () => seen.gitGithubPublishes.length === 1)
  await until(async () => (await publishGithubBtn.count()) === 0)
  check('6s6 发布 → POST git/publish-github { sessionId, name };提示网页地址;摘要里是 GitHub 远端', seen.gitGithubPublishes[0]?.sessionId === 'pd-main' && seen.gitGithubPublishes[0]?.name === 'Demo-Project' && /已发布到 https:\/\/github\.com\/dave-gh\/Demo-Project/.test(await saveNotice.textContent())
    && /github\.com\/dave-gh\/Demo-Project/.test(await gitCard.textContent()), JSON.stringify({ publishes: seen.gitGithubPublishes, notice: await saveNotice.textContent().catch(() => '') }))
  check('6m Git 写动作之后仍不横向溢出', await noOverflow(profile), await overflowReport(profile))

  // ── 6u 有「远端」卡片的引擎(上下文带 remoteList / pushRemote,10-14 起):全部远端一张卡;推送键写去向;发布 / 连接 / 打开 GitHub 收进卡片 ──
  const remotesCard = profile.locator('[data-project-git-remotes]')
  const pushesBeforeRemotes = seen.gitPushes.length
  const addDialog = win.locator('[data-git-add-remote-dialog]')
  const remoteMenu = win.locator('.project-git-remote-menu')
  const pushBtn = writeRow.locator('[data-git-action="push"]')
  const ghRemote = { name: 'origin', url: 'https://github.com/dave-gh/Demo-Project.git', host: 'github', hostname: 'github.com', path: 'dave-gh/Demo-Project', web: 'https://github.com/dave-gh/Demo-Project', auth: 'github' }
  ctx.git = { ...ctx.git, remote: ghRemote.url, remotes: 1, remoteList: [ghRemote], pushRemote: 'origin', upstream: `origin/${ctx.git.branch}`, ahead: 1, behind: 0 }
  seen.hosting = { webUrl: 'https://git.forsion.example', name: 'Demo-Project' }
  seen.github = { linked: true, login: 'dave-gh', remote: true, name: 'Demo-Project' }
  await refreshGit()
  await remotesCard.locator('[data-git-remote="origin"]').waitFor()
  await until(async () => /@dave-gh/.test(await remotesCard.textContent()))
  const oneText = await remotesCard.textContent()
  check('6u 一个远端:一行(仓库路径 · GitHub · 用绑定的 @dave-gh · 推送到这里)+ 行尾「打开」;推送键「推送到 GitHub（1）」;摘要里没有远端 / 账号行,没有发布 / 连接 / 「打开 GitHub」',
    /dave-gh\/Demo-Project/.test(oneText) && /GitHub · 用绑定的 @dave-gh/.test(oneText) && /推送到这里/.test(oneText) && await remotesCard.locator('[data-git-remote-open]').count() === 1
    && /推送到 GitHub（1）/.test(await pushBtn.textContent()) && !(await gitCard.locator('.project-git-summary').textContent()).includes('github.com') && await accountRow.count() === 0
    && await writeRow.locator('[data-git-action^="publish"], [data-git-action="connect-remote"]').count() === 0 && await gitCard.locator('[data-git-open="github"]').count() === 0,
    JSON.stringify({ card: oneText, write: await writeRow.locator('button').allTextContents() }))
  await remotesCard.scrollIntoViewIfNeeded()
  await details.screenshot({ path: shots.gitRemotesOne = shot('project-git-remotes-one-zh-light') })
  // 添加第二个:对话框三条去向,缺省 Forsion Git、预填仓库名、「以后推送到这里」缺省勾上;取消勾 → 只推这一次,去向不变
  const publishesBefore = seen.gitPublishes.length
  await remotesCard.locator('[data-git-action="add-remote"]').click()
  await addDialog.waitFor()
  await until(async () => (await addDialog.locator('[data-git-add-remote]').count()) === 3)
  const targetBox = addDialog.locator('[data-git-add-remote-target] input')
  check('6u2 「添加…」→ 对话框:Forsion Git / GitHub(@dave-gh)/ 已有地址;缺省选 Forsion Git、预填 Demo-Project;「以后推送到这里」缺省勾上',
    await addDialog.locator('[data-git-add-remote="forsion"][aria-checked="true"]').count() === 1 && /@dave-gh/.test(await addDialog.locator('[data-git-add-remote="github"]').textContent())
    && (await addDialog.locator('[data-git-add-remote-value]').inputValue()) === 'Demo-Project' && await targetBox.isChecked(), await addDialog.textContent())
  await addDialog.screenshot({ path: shots.gitAddRemote = shot('project-git-add-remote-zh-light') })
  await addDialog.locator('[data-git-add-remote-target]').click()
  await addDialog.locator('[data-git-add-remote-confirm]').click()
  await until(async () => (await remotesCard.locator('[data-git-remote]').count()) === 2)
  const twoText = await remotesCard.textContent()
  check('6u3 不勾 → POST git/publish { name, target:false };卡片两行,新的叫 forsion(Forsion Git · 你的 Forsion 账号),推送去向还是 origin',
    seen.gitPublishes.length === publishesBefore + 1 && seen.gitPublishes.at(-1).name === 'Demo-Project' && seen.gitPublishes.at(-1).target === false
    && /Forsion Git · 你的 Forsion 账号/.test(twoText) && await remotesCard.locator('[data-git-remote="origin"][data-git-remote-target]').count() === 1 && /推送到 GitHub/.test(await pushBtn.textContent()),
    JSON.stringify({ publish: seen.gitPublishes.at(-1), card: twoText }))
  // 几个远端:行尾是菜单 —— 以后推送到这里 / 只推送这一次 / 打开 / 复制地址
  await remotesCard.locator('[data-git-remote-menu="forsion"]').click()
  await remoteMenu.waitFor()
  const menuActs = await remoteMenu.locator('button').evaluateAll((els) => els.map((el) => el.getAttribute('data-act')))
  check('6u4 两个远端 → 行尾菜单:以后推送到这里 / 只推送这一次 / 在 Forsion Git 打开 / 复制地址', menuActs.join('|') === 'set-target|push-once|open|copy' && /在 Forsion Git 打开/.test(await remoteMenu.textContent()), JSON.stringify(menuActs))
  await remoteMenu.locator('[data-act="set-target"]').click()
  await until(async () => seen.gitPushTargets.length === 1)
  await until(async () => /推送到 Forsion Git/.test(await pushBtn.textContent()))
  check('6u5 「以后推送到这里」→ POST git/push-target { remote: forsion }(不推);标记挪到 forsion,推送键改成「推送到 Forsion Git」',
    seen.gitPushTargets[0]?.remote === 'forsion' && seen.gitPushTargets[0]?.sessionId === 'pd-main' && await remotesCard.locator('[data-git-remote="forsion"][data-git-remote-target]').count() === 1
    && /以后推送到 forsion/.test(await saveNotice.textContent()) && seen.gitPushes.length === pushesBeforeRemotes, JSON.stringify({ targets: seen.gitPushTargets, notice: await saveNotice.textContent().catch(() => '') }))
  await remotesCard.scrollIntoViewIfNeeded()
  await details.screenshot({ path: shots.gitRemotesTwo = shot('project-git-remotes-two-zh-light') })
  await remotesCard.locator('[data-git-remote-menu="origin"]').click()
  await remoteMenu.waitFor()
  await remoteMenu.locator('[data-act="push-once"]').click()
  await until(async () => seen.gitPushes.length === pushesBeforeRemotes + 1)
  await until(async () => /已推送到 origin\//.test(await saveNotice.textContent()))
  check('6u6 「只推送这一次」→ POST git/push { remote: origin };推送去向还是 forsion', seen.gitPushes.at(-1).remote === 'origin' && await remotesCard.locator('[data-git-remote="forsion"][data-git-remote-target]').count() === 1, JSON.stringify(seen.gitPushes.at(-1)))
  // 一个远端都没有:卡片里一颗「添加远端…」,没有推送 / 拉取;贴地址 → POST git/remote { url, target },第一个就叫 origin
  ctx.git = { ...ctx.git, remote: null, remotes: 0, remoteList: [], pushRemote: null, upstream: null, ahead: 0, behind: 0 }
  await refreshGit()
  await until(async () => (await remotesCard.locator('[data-git-remote]').count()) === 0)
  check('6u9 没有远端 → 卡片说明 + 「添加远端…」;写动作行没有推送 / 拉取 / 发布 / 连接', /还没有远端/.test(await remotesCard.textContent()) && /添加远端/.test(await remotesCard.textContent())
    && await writeRow.locator('[data-git-action="push"], [data-git-action="pull"], [data-git-action^="publish"], [data-git-action="connect-remote"]').count() === 0, JSON.stringify(await writeRow.locator('button').allTextContents()))
  await remotesCard.scrollIntoViewIfNeeded()
  await details.screenshot({ path: shots.gitRemotesNone = shot('project-git-remotes-none-zh-light') })
  const remotesBefore = seen.gitRemotes.length
  await remotesCard.locator('[data-git-action="add-remote"]').click()
  await addDialog.waitFor()
  await addDialog.locator('[data-git-add-remote="url"]').click()
  await addDialog.locator('[data-git-add-remote-value]').fill('https://gitlab.com/dave/demo.git')
  check('6u10 第一个远端:对话框里没有「以后推送到这里」(只有它一个,当然推到它)', await addDialog.locator('[data-git-add-remote-target]').count() === 0, await addDialog.textContent())
  await addDialog.locator('[data-git-add-remote-confirm]').click()
  await until(async () => (await remotesCard.locator('[data-git-remote]').count()) === 1)
  check('6u11 连接 → POST git/remote { url, target:true };卡片一行 origin(gitlab.com · 用这台电脑自己的凭据),推送键「推送到 gitlab.com」',
    seen.gitRemotes.length === remotesBefore + 1 && seen.gitRemotes.at(-1).url === 'https://gitlab.com/dave/demo.git' && seen.gitRemotes.at(-1).target === true
    && /gitlab\.com · 用这台电脑自己的凭据/.test(await remotesCard.textContent()) && await remotesCard.locator('[data-git-remote="origin"][data-git-remote-target]').count() === 1 && /推送到 gitlab\.com/.test(await pushBtn.textContent()),
    JSON.stringify({ remote: seen.gitRemotes.at(-1), card: await remotesCard.textContent() }))
  // 凭据回退:带去的账号被拒、照这台电脑自己的凭据成了 → 结果里写明;两边都被拒 → 本地化说明(去向在 gitlab.com,不给「去绑定」)
  seen.pushOwnOnce = true
  await pushBtn.click()
  await until(async () => /这台电脑自己的 git 凭据/.test(await saveNotice.textContent()))
  check('6u7 推送照电脑自己的凭据成了(ownCredentials)→ 提示里写明「绑定的账号没有权限，这次用的是这台电脑自己的 git 凭据」', /已推送到 origin\//.test(await saveNotice.textContent()) && seen.gitPushes.at(-1).remote === undefined, await saveNotice.textContent())
  seen.pushDeniedOnce = true
  await pushBtn.click()
  await until(async () => /Forsion 替你带的账号/.test((await gitError.textContent().catch(() => '')) || ''))
  check('6u8 两边都被拒(credential_denied)→ 本地化说明 + git 原文;去向不在 GitHub,没有「去绑定」', /这台电脑自己的 git 凭据也不行/.test(await gitError.textContent()) && /Repository not found/.test(await gitError.locator('pre').textContent()) && await gitError.locator('[data-git-action="link-github"]').count() === 0, (await gitError.textContent().catch(() => '')) || '')
  await pushBtn.click() // 再推一次(成功)把错误条收掉,后面的截图里不带它
  await until(async () => (await gitError.count()) === 0)
  check('6u12 远端卡片之后仍不横向溢出', await noOverflow(profile), await overflowReport(profile))
  // 收尾:回到老引擎的样子(后面 8b2 看的是没有 remoteList 时的「打开 GitHub」)
  { const { remoteList: _l, pushRemote: _p, ...legacy } = ctx.git; ctx.git = { ...legacy, remote: ghRemote.url, remotes: 1, upstream: `origin/${ctx.git.branch}` } }

  // ── 6n 设置 → Git:三项都落到 PUT /agent/git-settings(文本框失焦才写,开关立即写)──
  await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'general/g-git' } }))
  let fl
  await until(async () => { fl = app.windows().find((w) => w.url().includes('window=floating')); return !!fl }, 15_000)
  await fl.locator('#git-settings-prefix').waitFor({ timeout: 30_000 })
  const prefixValue = await fl.locator('#git-settings-prefix').inputValue()
  await fl.locator('#git-settings-prefix').fill('me/')
  await fl.locator('#git-settings-instructions').click()
  await fl.locator('#git-settings-instructions').fill('用中文写提交标题')
  await sleep(900) // 打完字停一下:前缀那次保存的响应(桩里晚到 600ms)正好落在这里 —— 整份回写会把刚打的字冲掉
  await fl.locator('.git-settings-panel [role="switch"]').click()
  await until(async () => seen.gitSettingsPuts.length >= 3)
  const puts = seen.gitSettingsPuts
  check('6n 设置 → Git:前缀读出 tangu/;改前缀(失焦)/ 提交说明(失焦)/ force-with-lease(开关)各写一次', prefixValue === 'tangu/' && puts.some((p) => p.branchPrefix === 'me/') && puts.some((p) => p.commitInstructions === '用中文写提交标题') && puts.some((p) => p.forceWithLease === true), JSON.stringify(puts))
  await fl.locator('#git-settings-prefix').fill('a b')
  check('6o 非法前缀:就地提示,不发请求', /只能包含字母/.test(await fl.locator('.git-settings-panel').textContent()), await fl.locator('.git-settings-panel').textContent())
  await fl.locator('#git-settings-prefix').fill('me/')
  await sleep(300)
  await fl.screenshot({ path: shots.gitSettings = shot('settings-git-zh-light') })
  // ── 6t 设置 → Git 的「账号」:Forsion Git(不用绑定)/ GitHub(绑没绑,去账户中心)/ 提交身份(可改,写进 git-settings)──
  const accounts = fl.locator('.git-accounts-panel')
  const identityPanel = fl.locator('.git-identity-panel')
  const accountsText = await accounts.textContent()
  const levelStates = await identityPanel.locator('[data-git-identity-level]').evaluateAll((els) => els.map((el) => `${el.getAttribute('data-git-identity-level')}:${el.getAttribute('data-state')}`))
  check('6t 账号面板:Forsion Git 写明站点、@dave 和「不用另外绑定」;GitHub 还没绑定 + 「去绑定」;其他站点 = 电脑自己的凭据;被拒时换电脑自己的再试一次',
    /git\.forsion\.example · @dave/.test(accountsText) && /不用另外绑定/.test(accountsText) && /还没绑定/.test(accountsText) && await accounts.locator('[data-git-account="github-link"]').count() === 1
    && /其他站点/.test(accountsText) && /这台电脑自己的 git 凭据/.test(accountsText) && /换成这台电脑自己的凭据再试一次/.test(accountsText), accountsText)
  check('6t1 提交身份面板:四级链 git 配置 没有 / 这里填的 没有 / Forsion 账号 正在用(Dave <…>,邮箱是不公开的地址)/ git 猜的 用不到',
    levelStates.join('|') === 'git:missing|custom:missing|forsion:active|auto:unused' && /Dave <dave@noreply\.git\.forsion\.example>/.test(await identityPanel.textContent()) && /不公开的地址/.test(await identityPanel.textContent())
    && (await fl.locator('.git-settings-panel .settings-panel-head').textContent()).includes('提交与推送'), JSON.stringify({ levelStates, text: await identityPanel.textContent() }))
  const putsBeforeIdentity = seen.gitSettingsPuts.length
  await identityPanel.locator('[data-git-account="identity-edit"]').click()
  const identityForm = identityPanel.locator('[data-git-account="identity-form"]')
  await identityForm.locator('input[type="email"]').fill('not-an-email')
  check('6t2 邮箱写法不对 → 就地提示,保存键不可点', /邮箱的写法不对/.test(await identityForm.textContent()) && await identityForm.locator('[data-git-account="identity-save"]').isDisabled(), await identityForm.textContent())
  await identityForm.locator('input[type="text"]').fill('Dave Lee')
  await identityForm.locator('input[type="email"]').fill('dave@example.com')
  await identityForm.locator('[data-git-account="identity-save"]').click()
  await until(async () => (await identityPanel.locator('[data-git-identity-level="custom"][data-state="active"]').count()) === 1)
  check('6t3 保存 → PUT git-settings { identityName, identityEmail };「这里填的」那级变成正在用,Forsion 那级用不到,表单收起', seen.gitSettingsPuts.length === putsBeforeIdentity + 1 && seen.gitSettingsPuts.at(-1).identityName === 'Dave Lee' && seen.gitSettingsPuts.at(-1).identityEmail === 'dave@example.com'
    && /Dave Lee <dave@example\.com>/.test(await identityPanel.textContent()) && await identityPanel.locator('[data-git-identity-level="forsion"][data-state="unused"]').count() === 1 && await identityForm.count() === 0, JSON.stringify(seen.gitSettingsPuts.at(-1)))
  // GitHub 在浏览器里的账户中心绑:窗口回到前台时自己重读
  seen.accounts = { ...seen.accounts, github: { linked: true, login: 'dave-gh' } }
  await fl.evaluate(() => window.dispatchEvent(new Event('focus')))
  await accounts.locator('[data-git-account="github-manage"]').waitFor()
  check('6t4 绑好后窗口回到前台 → GitHub 一行变成「@dave-gh · 已绑定」+「在账户中心管理」', /@dave-gh/.test(await accounts.textContent()) && /已绑定/.test(await accounts.textContent()) && await accounts.locator('[data-git-account="github-link"]').count() === 0, await accounts.textContent())
  await accounts.scrollIntoViewIfNeeded()
  await accounts.screenshot({ path: shots.gitAccounts = shot('settings-git-accounts-zh-light') })
  await identityPanel.scrollIntoViewIfNeeded()
  await identityPanel.screenshot({ path: shots.gitIdentity = shot('settings-git-identity-zh-light') })
  await fl.close()

  // ── 7 用它开新会话:落成新对话草稿(activeId 空),右栏随之切成该 Agent 的详情 ────
  await profile.getByRole('tab', { name: 'Agent', exact: true }).click()
  await profile.locator('[data-project-executor="agent:coder"] .project-inline-actions button').first().click()
  await details.locator('> [data-agent-profile="coder"], .agent-profile-panel-title + [data-agent-profile="coder"]').first().waitFor({ timeout: 10_000 }).catch(() => {})
  const draftState = await win.evaluate(() => ({
    directAgent: !!document.querySelector('[data-tangu-details] > [data-agent-profile="coder"]'),
    projectGone: !document.querySelector('[data-tangu-details] [data-project-profile]'),
    composer: !!document.querySelector('.t2c-ta'),
    activeSession: (document.querySelector('[data-chat-surface="chat"]') || {}).getAttribute ? document.querySelector('[data-chat-surface="chat"]').getAttribute('data-session-id') : null,
  }))
  check('7 「用它开新会话」→ 主区进入新对话(无 session id)、右栏切成 coder 的 Agent 详情、没有建空会话', draftState.directAgent && draftState.projectGone && draftState.composer && !draftState.activeSession && stub.seen.runs.length === 0 && !seen.sessionsCreated, JSON.stringify(draftState))

  // ── 7c 从 Git 克隆:项目选择器菜单里多一项 → 对话框列出我的仓库 → 选一个、选位置 → 克隆并加成项目 ────────
  await win.locator('.project-selector:not(.runloc) button').first().click() // 「运行位置」胶囊也带 .project-selector,排在前面
  await win.locator('[data-project-menu-clone]').click()
  const cloneDlg = win.locator('[data-git-clone]')
  await cloneDlg.locator('.git-clone-repo').first().waitFor({ timeout: 10_000 })
  const repoRows = await cloneDlg.locator('.git-clone-repo').allTextContents()
  check('7c 菜单里的「从 Git 克隆…」→ 对话框缺省在 Forsion Git 一栏,列出我的仓库并标私有 / 公开;没选仓库和位置时克隆键不可点', repoRows.length === 2 && /dave\/notes/.test(repoRows[0]) && /私有/.test(repoRows[0]) && /公开/.test(repoRows[1])
    && await cloneDlg.locator('[data-git-clone-confirm]').isDisabled(), JSON.stringify(repoRows))
  await cloneDlg.locator('[data-git-clone-tab="github"]').click()
  await cloneDlg.locator('[data-git-clone-link]').waitFor()
  check('7c2 GitHub 一栏:没绑定 → 一句说明 + 「去绑定」,不报错', /还没绑定 GitHub 账号/.test(await cloneDlg.locator('.git-clone-list').textContent()) && await cloneDlg.locator('[data-git-clone-error]').count() === 0, await cloneDlg.locator('.git-clone-list').textContent())
  await cloneDlg.locator('[data-git-clone-tab="url"]').click()
  await cloneDlg.locator('[data-git-clone-url]').fill('git@github.com:dave/My-Notes.git')
  check('7c3 网址一栏:贴地址 → 文件夹名预填成地址最后一段(去掉 .git)', (await cloneDlg.locator('#git-clone-name').inputValue()) === 'My-Notes', await cloneDlg.locator('#git-clone-name').inputValue())
  await cloneDlg.locator('[data-git-clone-tab="forsion"]').click()
  await cloneDlg.locator('.git-clone-repo').first().click()
  // 系统的选文件夹窗口自动化不了:顶替主进程的 showOpenDialog,回临时目录
  await app.evaluate(({ dialog }, dir) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] }) }, home)
  await cloneDlg.locator('[data-git-clone-parent]').click()
  await until(async () => (await cloneDlg.locator('.git-clone-parent code').textContent()) === home)
  check('7c4 选了仓库和位置:文件夹名改成 notes,位置显示选中的文件夹,克隆键可点', (await cloneDlg.locator('#git-clone-name').inputValue()) === 'notes' && (await cloneDlg.locator('.git-clone-parent code').textContent()) === home && await cloneDlg.locator('[data-git-clone-confirm]').isEnabled(),
    JSON.stringify({ name: await cloneDlg.locator('#git-clone-name').inputValue(), parent: await cloneDlg.locator('.git-clone-parent code').textContent() }))
  await cloneDlg.screenshot({ path: shots.gitClone = shot('git-clone-dialog-zh-light') })
  seen.cloneExistsOnce = true
  await cloneDlg.locator('[data-git-clone-confirm]').click()
  await cloneDlg.locator('[data-git-clone-error]').waitFor()
  check('7c5 目标文件夹已经在了 → 本地化说明,对话框留着(可以改名再来)', /已经有同名的东西/.test(await cloneDlg.locator('[data-git-clone-error]').textContent()) && seen.gitClones.length === 1, await cloneDlg.locator('[data-git-clone-error]').textContent())
  await cloneDlg.locator('[data-git-clone-confirm]').click()
  await until(async () => (await cloneDlg.count()) === 0)
  await until(async () => !!seen.clonedSession, 8000)
  check('7c6 克隆 → POST git/clone { url, parent, name };对话框收起,在克隆出来的文件夹里开了一个新会话(= 加成了项目,同「添加项目」)', seen.gitClones.length === 2 && seen.gitClones[1].url === 'https://git.forsion.example/dave/notes.git' && seen.gitClones[1].parent === home && seen.gitClones[1].name === 'notes'
    && await cloneDlg.count() === 0 && seen.clonedSession?.project_path === path.join(home, 'notes') && seen.clonedSession?.project_name === 'notes', JSON.stringify({ clones: seen.gitClones, session: seen.clonedSession ?? null }))

  // ── 7d 多仓 Git(11-07,方案 C):碰得到 ≥2 个仓 → 先列仓库;点进去是那个仓的详情(git/repo 现读),写动作带 repo;返回回清单 ──
  const mrDir = path.join(home, 'Demo Project')
  ctx.repos = [
    { id: '.', name: 'Demo Project', label: '.', root: mrDir, group: 'project', branch: ctx.git.branch, upstream: ctx.git.upstream, ahead: 0, changes: 0, remoteHost: 'github' },
    { id: 'vendor/lib', name: 'lib', label: 'vendor/lib', root: path.join(mrDir, 'vendor', 'lib'), group: 'inside', branch: 'dev', upstream: 'origin/dev', ahead: 1, changes: 2, remoteHost: 'forsion' },
    { id: path.join(home, 'notes-site'), name: 'notes-site', label: '~/notes-site', root: path.join(home, 'notes-site'), group: 'extra', branch: 'main', upstream: null, changes: 0, noCommits: true, remoteHost: null },
  ]
  seen.repoGit = { available: true, repo: true, branch: 'dev', upstream: 'origin/dev', ahead: 1, behind: 0, staged: 0, unstaged: 2, untracked: 0, changesTotal: 2,
    changes: [{ code: ' M', path: 'src/a.ts' }, { code: ' M', path: 'src/b.ts' }], commits: [], remote: 'https://git.forsion.example/dave/lib.git', remotes: 1 }
  await openSession(win, 'Demo main', 'pd-main')
  await details.locator('[data-project-profile]').getByRole('tab', { name: 'Git', exact: true }).click()
  const repoList = details.locator('[data-project-git-repos]')
  await repoList.waitFor({ timeout: 10_000 }).catch(() => {})
  const repoCards = repoList.locator('[data-project-git-repo]')
  check('7d1 三个仓 → Git 页先列仓库(成员卡同款),额外文件夹的那个带标签;状态行写分支 · 改动 · 站名', await repoCards.count() === 3
    && /额外文件夹/.test(await repoList.locator('[data-repo-group="extra"]').textContent()) && /dev · 2 处改动 · Forsion Git/.test(await repoList.locator('[data-project-git-repo="vendor/lib"]').textContent()),
    await repoList.textContent().catch(() => ''))
  await repoList.locator('[data-project-git-repo="vendor/lib"] button').click()
  const repoCard = details.locator('[data-project-git][data-project-git-repo-id="vendor/lib"]')
  await repoCard.waitFor({ timeout: 10_000 }).catch(() => {})
  check('7d2 点进 lib → GET git/repo?repo=vendor/lib;详情顶上「← 全部仓库」+ 仓名 / 位置,摘要是 lib 的(分支 dev)', seen.repoGets.at(-1) === 'vendor/lib' && await details.locator('[data-git-back]').count() === 1
    && /lib/.test(await repoCard.locator('[data-project-git-repohead]').textContent()) && /dev/.test(await repoCard.locator('.project-git-summary').textContent()), JSON.stringify({ gets: seen.repoGets }))
  await details.screenshot({ path: shot('project-git-repo-detail-zh-light') }).catch(() => {})
  const pushesBeforeRepo = seen.gitPushes.length
  await repoCard.locator('[data-git-action="push"]').click()
  await until(async () => seen.gitPushes.length === pushesBeforeRepo + 1)
  check('7d3 lib 的推送 → POST git/push 带 repo: vendor/lib', seen.gitPushes.at(-1)?.repo === 'vendor/lib' && seen.gitPushes.at(-1)?.sessionId === 'pd-main', JSON.stringify(seen.gitPushes.at(-1)))
  await details.locator('[data-git-back]').click()
  await repoList.waitFor({ timeout: 5_000 }).catch(() => {})
  check('7d4 「← 全部仓库」回清单', await repoCards.count() === 3 && await details.locator('[data-project-git]').count() === 0)
  await details.screenshot({ path: shot('project-git-repos-zh-light') }).catch(() => {})
  delete ctx.repos

  // ── 7e 子目录模式 + 内嵌仓(新引擎带 scope / embedded):能写、只算本项目、提交键换说法;内嵌仓给三种处理 ──
  const gitBefore = ctx.git
  ctx.git = { ...ctx.git, nested: true, scope: 'apps/demo', root: path.join(home, 'mono'), embedded: ['vendor/inner/'], changesTotal: 2, unstaged: 2, staged: 0, untracked: 0,
    changes: [{ code: ' M', path: 'src/a.ts' }, { code: ' M', path: 'src/b.ts' }] }
  await openSession(win, 'Rootless chat', 'pd-rootless') // 换个会话再回来 = 重读项目上下文(同 7d)
  await openSession(win, 'Demo main', 'pd-main')
  await details.locator('[data-project-profile]').getByRole('tab', { name: 'Git', exact: true }).click()
  const subCard = details.locator('[data-project-git]')
  await subCard.locator('[data-project-git-sub="folder"]').waitFor({ timeout: 10_000 }).catch(() => {})
  check('7e1 子目录模式:有「仓库 / 位置」两行、改动后标「只算本项目」、提交键是「提交本项目的改动…」,不是只读', await subCard.locator('[data-project-git-sub="folder"]').count() === 1
    && await subCard.locator('[data-project-git-sub="only"]').count() === 1 && /提交本项目的改动/.test(await subCard.locator('[data-git-action="commit"]').textContent().catch(() => ''))
    && await subCard.locator('[data-project-git-readonly]').count() === 0, await subCard.textContent().catch(() => ''))
  check('7e2 内嵌仓 → 列出 vendor/inner/ 并给三种处理', await subCard.locator('[data-project-git-embedded]').count() >= 1 && /vendor\/inner/.test(await subCard.locator('[data-project-git-embedded]').first().textContent().catch(() => '')),
    await subCard.locator('[data-project-git-embedded]').first().textContent().catch(() => ''))
  await sleep(600) // 等切标签的过渡走完再拍(不然整块是半透明的)
  await details.screenshot({ path: shot('project-git-subdir-zh-light') }).catch(() => {})
  ctx.git = gitBefore

  // ── 8 负对照:无根会话仍是 Agent 详情 ───────────────────────────────────
  await openSession(win, 'Rootless chat', 'pd-rootless')
  await details.locator('[data-agent-profile="xyra"]').waitFor()
  check('8 无根会话 → 右栏是 Agent 详情,不是项目页', await details.locator('[data-project-profile]').count() === 0)

  // ── 8b 默认工作区也是 Project:右栏是项目页;系统工作区不可改名 → 名称只读 ─────────
  await openSession(win, 'Default chat', 'pd-default')
  await details.locator('[data-project-profile]').waitFor({ timeout: 10_000 }).catch(() => {})
  const def = await details.evaluate((el) => {
    const p = el.querySelector('[data-project-profile]'), name = p && p.querySelector('.team-profile-name')
    return p ? { path: p.getAttribute('data-project-profile'), name: name && name.value, readOnly: !!(name && name.readOnly) } : null
  })
  check('8b 默认工作区的会话 → 右栏是 PROJECT 详情(默认目录),名称只读', !!def && /[\\/]Sessions$/.test(def.path) && /默认项目/.test(def.name || '') && def.readOnly, JSON.stringify(def))
  // 默认工作区常在笔记库里:Git 页只读,不给建仓 / 提交 / 分支 / 推送(引擎 gitActions 也拒,这里钉界面那道)
  await details.locator('[data-project-profile]').getByRole('tab', { name: 'Git', exact: true }).click()
  const defGit = details.locator('[data-project-profile] [data-project-git]')
  await defGit.waitFor()
  check('8b2 默认工作区的 Git 页:只读说明在场,没有任何写动作(「打开 GitHub」只是开网页,照样在)', await defGit.locator('[data-git-action]').count() === 0 && await defGit.locator('[data-project-git-readonly="shared"]').count() === 1 && await defGit.locator('[data-git-open="github"]').count() === 1, await defGit.textContent())
  check('8b3 默认工作区没有「加入造物」(所有不在项目里的对话共用这个目录)', await details.locator('[data-project-creation]').count() === 0)

  // ── 8c/8d 默认组里的旧别名会话:面板跟会话自己的目录;别名是家目录 → Agent 详情 ────────
  await openSession(win, 'Old default chat', 'pd-alias')
  await details.locator('[data-project-profile]').waitFor({ timeout: 10_000 }).catch(() => {})
  const aliasPath = await details.evaluate((el) => { const p = el.querySelector('[data-project-profile]'); return p && p.getAttribute('data-project-profile') })
  const aliasGets = seen.ctxGets.filter((id) => id === 'pd-alias').length
  check('8c 别名会话 → 项目页显示它自己的目录(不是默认组的当前目录),且按它的 sessionId 取上下文', !!aliasPath && /[\\/]OldTangu$/.test(aliasPath) && aliasGets > 0, JSON.stringify({ aliasPath, aliasGets }))
  await openSession(win, 'Home default chat', 'pd-homealias')
  await details.locator('[data-agent-profile="xyra"]').waitFor({ timeout: 10_000 }).catch(() => {})
  check('8d 别名是家目录的会话 → 照旧 Agent 详情(引擎拒收家目录)', await details.locator('[data-project-profile]').count() === 0 && await details.locator('[data-agent-profile="xyra"]').count() > 0)

  // ── 8e 笔记库本身也是 Project(10-14):库里的会话 → 项目页,名称只读、Git 只读 ─────────
  // ⚠️前提要钉住:库已恢复、侧栏里是「智库 · vault」那个系统组。库没醒时这条会话落在普通本地组,改前也有项目页,测不出东西。
  await openSession(win, 'Vault chat', 'pd-vault')
  // 库是懒恢复的:在输入框里敲 `[[`(引用笔记)是聊天这边唤起它的真实路径(Composer2),等它进侧栏再清掉
  const ta = win.locator('.t2c-ta').first()
  await ta.click().catch(() => {})
  await win.keyboard.type('[[')
  // The background Files panel also labels its workspace containers with this key.
  // Count all matching session groups so duplicates in the sidebar still fail.
  const vaultGroup = win.locator('.t2s-group[data-workspace-key]').filter({ hasText: '智库 · vault' })
  await vaultGroup.waitFor({ timeout: 15_000 }).catch(() => {})
  await win.keyboard.press('Backspace'); await win.keyboard.press('Backspace'); await win.keyboard.press('Escape')
  await details.locator('[data-project-profile]').waitFor({ timeout: 10_000 }).catch(() => {})
  const vaultHead = await vaultGroup.count()
  const vaultKey = vaultHead === 1 ? await vaultGroup.getAttribute('data-workspace-key') : null
  const vaultProfile = await details.evaluate((el) => {
    const p = el.querySelector('[data-project-profile]'), name = p && p.querySelector('.team-profile-name')
    return p ? { path: p.getAttribute('data-project-profile'), readOnly: !!(name && name.readOnly) } : null
  })
  check('8e 笔记库(系统组「智库 · vault」)里的会话 → 右栏是 PROJECT 详情(库目录),名称只读', vaultHead === 1 && !!vaultProfile && vaultProfile.path === vaultKey && vaultProfile.readOnly, JSON.stringify({ vaultHead, vaultKey, vaultProfile }))
  await details.locator('[data-project-profile]').getByRole('tab', { name: 'Git', exact: true }).click().catch(() => {})
  check('8e2 笔记库的 Git 页只读,没有任何写动作', await details.locator('[data-project-git] [data-git-action]').count() === 0 && await details.locator('[data-project-git-readonly="shared"]').count() === 1)

  // ── 9 英文 × 暗色:回到项目会话,三个页面都不溢出 + 截图 ───────────────────
  await win.evaluate(() => { localStorage.setItem('tangu_locale', 'en'); localStorage.setItem('forsion_theme_pref', 'dark') })
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('#root', { timeout: 30_000 })
  await win.waitForSelector('.t2sw, .t2s-side', { timeout: 30_000 })
  await sleep(1000)
  await openSession(win, 'Demo main', 'pd-main')
  await showDetails()
  await profile.waitFor()
  await profile.locator('[data-project-executor]').first().waitFor()
  const enHead = await profile.evaluate((el) => ({ kind: (el.querySelector('.team-profile-identity h3') || {}).textContent, tabs: Array.from(el.querySelectorAll('.agent-section-nav [role=tab]')).map((b) => b.textContent) }))
  check('9 英文界面:标题 Project、标签 Agents / Collaboration / Settings / Git', enHead.kind === 'Project' && enHead.tabs.join(',') === 'Agents,Collaboration,Settings,Git', JSON.stringify(enHead))
  // 英文「Current conversation」标签很长:名字曾被压成 0 宽,行里只剩标签和星标。名字必须完整可见(没被截断),标签放不下就换行
  // 重载后执行者行先按 slug 画出来,显示名和「Project default」星标随后才到(Windows CI 11-25 量到 xyra、只有一个标签);
  // 等 xyra 那行的无障碍名称带上第二段状态再量,别量到半成品
  await win.waitForFunction(() => {
    const b = document.querySelector('[data-project-executor="agent:xyra"] .team-member-open')
    return !!b && /Xyra · .+ · /.test(b.getAttribute('aria-label') || '')
  }, null, { timeout: 15_000 }).catch(() => {})
  const names =await profile.locator('[data-project-executor] .team-member-open > strong > span:first-child').evaluateAll((els) => els.map((el) => ({ text: el.textContent, w: Math.round(el.getBoundingClientRect().width), need: el.scrollWidth })))
  // 标签成组换行:当前会话标签与星标在同一行(星标单独掉到第三行 = 没成组)
  const tagRows = await profile.locator('[data-project-executor="agent:xyra"] .project-executor-tag').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)))
  // 文字标签极窄时会省略号:完整状态要在悬停提示与按钮的无障碍名称里(Codex 评审)
  const xyraA11y = await profile.locator('[data-project-executor="agent:xyra"]').evaluate((el) => ({ label: el.querySelector('.team-member-open').getAttribute('aria-label'), tip: el.querySelector('.project-executor-tag.is-text').title }))
  check('9c 英文窄栏:每个执行者的名字都完整可见(标签不挤名字),标签成组换行;完整状态在 title 与 aria-label 里', names.length === 3 && names.every((n) => n.w > 0 && n.w >= n.need - 1) && tagRows.length === 2 && Math.abs(tagRows[0] - tagRows[1]) <= 2 && xyraA11y.tip === 'Current conversation' && /Xyra · Current conversation · /.test(xyraA11y.label), JSON.stringify({ names, tagRows, xyraA11y }))
  const overflowEn = []
  for (const tab of ['Agents', 'Settings', 'Git']) {
    await profile.getByRole('tab', { name: tab, exact: true }).click()
    await win.waitForTimeout(280)
    await dismissToasts(win)
    overflowEn.push([tab, await noOverflow(profile)])
    await details.screenshot({ path: shots[`en-dark-${tab}`] = shot(`project-${tab.toLowerCase()}-en-dark`) })
    if (tab === 'Settings') { // 项目记忆卡的英文 × 暗色:标题 / 说明 / 用量都是英文(条目正文是用户数据,不算)
      const card = profile.locator('[data-project-memory]')
      await card.scrollIntoViewIfNeeded()
      await win.waitForTimeout(200)
      await card.screenshot({ path: shots.memoryEnDark = shot('project-memory-en-dark') })
      const head = await card.locator('.project-card-head').textContent()
      check('9f 英文 × 暗色的项目记忆卡:标题 / 说明 / 用量是英文', /Project memory/.test(head) && /Resident: 7 entries/.test(head) && !/[一-鿿]/.test(head), head)
      const pend = card.locator('[data-project-memory-candidates]')
      const pendEn = await pend.textContent()
      const comp = card.locator('[data-project-memory-compacted]')
      if (!(await comp.evaluate((el) => el.open))) await comp.locator('summary').click()
      await comp.locator('small').waitFor({ state: 'visible' })
      await comp.scrollIntoViewIfNeeded()
      await win.waitForTimeout(200)
      await details.screenshot({ path: shots.memoryCompactedEnDark = shot('project-memory-compacted-en-dark') })
      const compEn = `${await comp.locator('summary').textContent()} ${await comp.locator('small').textContent()}`
      check('9h 英文 × 暗色的压缩记录:那一行 / 按钮 / 说明是英文', /Compacted when full \(.+ago\): 31 entries → 3\. Originals you can restore: 1/.test(compEn) && await comp.getByRole('button', { name: 'Restore', exact: true }).count() === 1 && /leave it unchanged/.test(compEn) && !/[一-鿿]/.test(compEn), compEn)
      check('9g 英文 × 暗色的待确认候选:标题 / 按钮 / 说明是英文', /Awaiting your decision: 1/.test(pendEn) && await pend.getByRole('button', { name: 'Adopt', exact: true }).count() === 1 && await pend.getByRole('button', { name: 'Dismiss', exact: true }).count() === 1 && !/[一-鿿]/.test(pendEn), pendEn)
    }
  }
  check('9a 英文 × 暗色三页都不横向溢出', overflowEn.every(([, ok]) => ok), JSON.stringify(overflowEn))
  // 停在 Git 页:暗色下提交框(生成中 → 填好)也截一张
  await profile.locator('[data-project-git-write] [data-git-action="commit"]').click()
  await profile.locator('[data-project-git-commit-form] textarea').waitFor()
  await sleep(700)
  await details.screenshot({ path: shots['en-dark-commit'] = shot('project-git-commit-en-dark') })
  const enForm = await profile.locator('[data-project-git-commit-form]').textContent()
  check('9e 英文 × 暗色的提交框:英文文案(Cancel 不是 Discard changes)、不溢出', /Commit changes/.test(enForm) && /Cancel/.test(enForm) && !/Discard/.test(enForm) && await noOverflow(profile), enForm)
  const dark = await win.evaluate(() => document.documentElement.getAttribute('data-mode'))
  check('9b 暗色确实生效(html[data-mode=dark])', dark === 'dark', String(dark))

  // 9d 凑齐中英 × 亮暗:英文 × 亮色、中文 × 暗色各截一张 Agents 页(观感自查),名字照样完整、不溢出
  const matrix = []
  for (const [loc, theme] of [['en', 'light'], ['zh', 'dark']]) {
    await win.evaluate(([l, m]) => { localStorage.setItem('tangu_locale', l); localStorage.setItem('forsion_theme_pref', m) }, [loc, theme])
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.t2sw, .t2s-side', { timeout: 30_000 })
    await sleep(1000)
    await openSession(win, 'Demo main', 'pd-main')
    await showDetails()
    await profile.locator('[data-project-executor]').first().waitFor()
    await win.waitForTimeout(300)
    await dismissToasts(win)
    const cut = await profile.locator('[data-project-executor] .team-member-open > strong > span:first-child').evaluateAll((els) => els.filter((el) => !(el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().width >= el.scrollWidth - 1)).map((el) => el.textContent))
    matrix.push({ loc, theme, mode: await win.evaluate(() => document.documentElement.getAttribute('data-mode')), cut, fits: await noOverflow(profile) })
    await details.screenshot({ path: shots[`${loc}-${theme}-Agents`] = shot(`project-agents-${loc}-${theme}`) })
  }
  check('9d 英文 × 亮色、中文 × 暗色:主题生效,名字完整,Agents 页不横向溢出', matrix.every((m) => m.mode === m.theme && !m.cut.length && m.fits), JSON.stringify(matrix))

  // 11a 要在英文 × 暗色下验(9d 停在中文 × 暗色)
  await win.evaluate(() => { localStorage.setItem('tangu_locale', 'en'); localStorage.setItem('forsion_theme_pref', 'dark') })
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('.t2sw, .t2s-side', { timeout: 30_000 })
  await sleep(1000)
  await openSession(win, 'Demo main', 'pd-main')

  // ── 11 侧栏「查看详情」/「移除工作区」/「删除 Agent」(会删东西,放最后) ───────────────────
  const projectDir = path.join(home, 'Demo Project'), trashDir = path.join(home, 'e2e-trash')
  const groupHead = (name) => win.locator('.t2s-folder-row').filter({ hasText: name }).first()
  const orbitRow = (name) => win.locator('.t2o-row').filter({ hasText: name }).first()
  const menuItem = (act) => win.locator(`.ctx-menu [data-act="${act}"]`)
  const dialog = win.locator('[data-remove-dialog] .dialog')
  const activeSession = () => win.evaluate(() => (document.querySelector('[data-chat-surface="chat"]') || {}).getAttribute?.('data-session-id') || null)
  // 11a(英文 × 暗色)移除对话框:正文、勾选项、取消 = 什么都不删
  await groupHead('Demo Project').click({ button: 'right' })
  await menuItem('ws-remove').click()
  await dialog.waitFor()
  const enDialog = await dialog.evaluate((el) => ({ title: el.querySelector('.dialog-title').textContent, msg: el.querySelector('.dialog-msg').textContent, check: !!el.querySelector('.dialog-check input[type=checkbox]:not(:checked)') }))
  await win.waitForTimeout(350) // 对话框入场动画走完再截
  await win.screenshot({ path: shots.removeDialogEn = shot('remove-project-dialog-en-dark') })
  await dialog.locator('.dialog-btn').first().click()
  await dialog.waitFor({ state: 'detached' })
  check('11a 英文:「Remove project」对话框(3 个会话、项目文件夹不删、勾选项缺省不勾);取消后什么都没删', /Remove project "Demo Project"/.test(enDialog.title) && /3 session/.test(enDialog.msg) && /folder on disk is not deleted/.test(enDialog.msg) && enDialog.check && !seen.sessionDeletes.length, JSON.stringify(enDialog))

  await win.evaluate(() => { localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light') })
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('.t2sw, .t2s-side', { timeout: 30_000 })
  await sleep(1000)
  await openSession(win, 'Rootless chat', 'pd-rootless')
  await showDetails()
  await details.locator('[data-agent-profile="xyra"]').waitFor()
  await win.locator('.dv-edge-right').click() // 收起右栏:「查看详情」得自己把它展开
  await win.waitForTimeout(400)
  const closedBefore = !(await win.locator('[data-tangu-details]').isVisible().catch(() => false))
  // 11b 项目菜单「查看详情」:右栏展开、只有一份详情、显示 Demo Project,主区会话不变,没有「当前会话」标签
  await groupHead('Demo Project').click({ button: 'right' })
  await menuItem('ws-details').click()
  const subjectProject = win.locator('[data-tangu-details][data-details-subject="project"] [data-project-profile]')
  await subjectProject.waitFor({ timeout: 10_000 }).catch(() => {})
  await subjectProject.locator('[data-project-executor]').first().waitFor({ timeout: 10_000 }).catch(() => {})
  const sp = { closedBefore, panels: await win.locator('[data-tangu-details]').count(), path: await subjectProject.getAttribute('data-project-profile').catch(() => null), active: await activeSession(), currentTags: await subjectProject.locator('.project-executor-tag').filter({ hasText: '当前会话' }).count() }
  await win.waitForTimeout(300)
  await dismissToasts(win)
  await win.screenshot({ path: shots.detailsProject = shot('details-subject-project-zh-light') })
  check('11b 右栏收起 → 项目菜单「查看详情」:右栏展开且只有一份、显示 Demo Project;主区仍是无根会话;没有「当前会话」标签', sp.closedBefore && sp.panels === 1 && /Demo Project$/.test(sp.path || '') && sp.active === 'pd-rootless' && sp.currentTags === 0, JSON.stringify(sp))
  // 11c 「回到当前会话」→ 回到跟随(无根会话 = xyra 的 Agent 详情)
  await win.locator('[data-act="details-back"]').click()
  await details.locator('[data-agent-profile="xyra"]').waitFor({ timeout: 10_000 }).catch(() => {})
  check('11c 「回到当前会话」→ 右栏回到跟随当前会话', await win.locator('[data-details-subject]').count() === 0 && await details.locator('[data-agent-profile="xyra"]').count() > 0)
  // 11d Agent 行「查看详情」→ Coder 的 Agent 详情;切会话 → 自动回到跟随
  await orbitRow('Coder').click({ button: 'right' })
  await menuItem('agent-details').click()
  const subjectAgent = win.locator('[data-tangu-details][data-details-subject="agent"] [data-agent-profile="coder"]')
  await subjectAgent.waitFor({ timeout: 10_000 }).catch(() => {})
  const agentShown = await subjectAgent.count() === 1 && (await activeSession()) === 'pd-rootless'
  await win.screenshot({ path: shots.detailsAgent = shot('details-subject-agent-zh-light') })
  await openSession(win, 'Default chat', 'pd-default')
  await win.waitForTimeout(400)
  check('11d Agent 行「查看详情」→ 右栏显示 Coder、主区不动;切会话后自动回到跟随', agentShown && await win.locator('[data-details-subject]').count() === 0 && await details.locator('[data-project-profile]').count() === 1)

  // 11e 删除 Agent(10-28 起统一卸载框):先问引擎 uninstall-preview,逐行写清去向(文件进回收站 / 私聊归档 / 团队成员位移出 / 自动化暂停);
  // 勾「一并删除这些私聊」→ DELETE ?deleteChats=1 → 引擎回 trashId → 侧栏行消失、6 秒「撤销」拿 trashId 恢复,行回来
  const agentDlg = win.locator('[data-uninstall-dialog] .dialog-overlay:not([data-lcl-exit]) .dialog')
  await orbitRow('Coder').click({ button: 'right' })
  await menuItem('agent-delete').click()
  await agentDlg.locator('[data-un-row="deleteChats"]').waitFor()
  const chatsPill = () => agentDlg.locator('[data-un-row="deleteChats"] .un-pill').textContent()
  const agentDialog = await agentDlg.evaluate((el) => ({ title: el.querySelector('.dialog-title').textContent, rows: [...el.querySelectorAll('.un-row')].map((r) => r.textContent) }))
  agentDialog.chatsBefore = await chatsPill()
  await agentDlg.locator('[data-un-row="deleteChats"] input').check()
  agentDialog.chatsAfter = await chatsPill()
  await win.waitForTimeout(350) // 对话框入场动画走完再截
  await win.screenshot({ path: shots.removeAgent = shot('remove-agent-dialog-zh-light') })
  await agentDlg.locator('.dialog-btn[data-danger]').click()
  for (let i = 0; i < 30 && !seen.agentDeletes.length; i++) await sleep(150)
  await orbitRow('Coder').waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {})
  const undo = win.locator('.ntf-action').filter({ hasText: '撤销' })
  await undo.waitFor({ timeout: 5_000 }).catch(() => {})
  const del = { ...seen.agentDeletes[0], rowGone: await orbitRow('Coder').count() === 0, undo: await undo.count() }
  await undo.click().catch(() => {})
  for (let i = 0; i < 30 && !seen.trashRestores.length; i++) await sleep(150)
  await orbitRow('Coder').waitFor({ timeout: 5_000 }).catch(() => {})
  del.restores = seen.trashRestores
  del.rowBack = await orbitRow('Coder').count() === 1
  const rowsOk = agentDialog.rows.length === 4 && /定义、记忆与 Library.*回收站 · 30 天/.test(agentDialog.rows[0]) && /团队「Duo」里的成员位.*移出团队/.test(agentDialog.rows[2]) && /用它的自动化 · 1 个.*Daily digest.*暂停/.test(agentDialog.rows[3])
  check('11e 删除 Agent:统一卸载框(四行去向、私聊缺省归档,勾上变删除);确认 → DELETE ?deleteChats=1、侧栏 Coder 行消失;「撤销」按引擎回的 trashId 恢复,行回来', /删除 Agent「Coder」/.test(agentDialog.title) && rowsOk && /历史私聊 · 2 条/.test(agentDialog.rows[1]) && agentDialog.chatsBefore === '归档（只读）' && agentDialog.chatsAfter === '删除'
    && del.slug === 'coder' && del.deleteChats && del.rowGone && del.undo === 1 && del.restores.join() === 'trash-coder-1' && del.rowBack, JSON.stringify({ agentDialog, del }))

  // 11f 移除工作区:勾「同时删除相关文件」→ 三个会话删掉、项目里的 .tangu 进废纸篓、项目文件夹本身还在
  // 右栏的「文件」标签(不在前台,但 #583 起 renderer="always" 常驻 DOM)也按工作区列项目根;它的列表得跟着会话走,
  // 不能停在挂载那一刻(11-09 main 上 Windows 探针连红两次的根因:FilesBody 只订阅了 workspaces 函数引用)
  const filesTabRow = () => win.locator('.wb-view--right .t2s-folder-row').filter({ hasText: 'Demo Project' })
  const filesTabBefore = await filesTabRow().count()
  await groupHead('Demo Project').click({ button: 'right' })
  await menuItem('ws-remove').click()
  await dialog.waitFor()
  await win.waitForTimeout(350) // 对话框入场动画走完再截
  await win.screenshot({ path: shots.removeProject = shot('remove-project-dialog-zh-light') })
  await dialog.locator('.dialog-check input').check()
  await dialog.locator('.dialog-btn[data-danger]').click()
  for (let i = 0; i < 30 && fs.existsSync(path.join(projectDir, '.tangu')); i++) await sleep(150)
  await groupHead('Demo Project').waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {})
  const gone = { deletes: [...seen.sessionDeletes].sort(), tangu: fs.existsSync(path.join(projectDir, '.tangu')), dir: fs.existsSync(projectDir), trashed: fs.readdirSync(trashDir).filter((n) => n.endsWith('.tangu')).length, head: await groupHead('Demo Project').count(), filesTabBefore, filesTab: await filesTabRow().count() }
  // 重载:会话是真从引擎删掉了,不是只在本地列表里藏起来
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('.t2sw, .t2s-side', { timeout: 30_000 })
  await groupHead('Tangu 默认项目').waitFor({ timeout: 15_000 }).catch(() => {})
  gone.afterReload = await groupHead('Demo Project').count()
  check('11f 移除工作区 + 勾选删文件:三个会话 DELETE、.tangu 进废纸篓、项目文件夹还在、侧栏组消失且重载后不回来', gone.deletes.join() === 'pd-coder,pd-main,pd-team' && !gone.tangu && gone.dir && gone.trashed === 1 && gone.head === 0 && gone.afterReload === 0, JSON.stringify(gone))
  check('11g 右栏「文件」标签(后台常驻)移除前列着 Demo Project、移除后当场去掉,不等重挂', gone.filesTabBefore >= 1 && gone.filesTab === 0, JSON.stringify({ filesTabBefore: gone.filesTabBefore, filesTab: gone.filesTab }))
  return shots
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out', 'main', 'main.js'))) { console.error('先跑 npm run build(仪器跑的是 out/ 产物)'); process.exit(1) }
  // realpath:macOS 的临时目录是 /var → /private/var 的软链。会话夹具里的 project_path 要和应用自己认的库路径逐字相同(8e),先把歧义消掉
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'forsion-projectdetails-'))
  const userData = path.join(home, 'userData')
  const vault = path.join(home, 'vault')
  const projectDir = path.join(home, 'Demo Project')
  for (const dir of [userData, `${userData}-dev`, path.join(vault, 'Sessions'), projectDir]) fs.mkdirSync(dir, { recursive: true })
  const ctx = contextFixture(projectDir)
  const seen = { memoryEdits: [], memoryForgets: [], memoryConflictOnce: false, memoryCandidates: [], memoryCandidateGoneOnce: false, memoryCandidateBusyOnce: false, memoryRestores: [], memoryRestoreGoneOnce: false, memoryPins: [], memoryUndos: [], compactedActivity: false, candidatesActivity: false, ctxGets: [], init: 0, docPuts: [], settingsPuts: [], skills: [], sessionsCreated: 0, iconPosts: [], iconGets: 0, iconDeletes: [], sessionDeletes: [], agentDeletes: [], agentTrash: {}, trashRestores: [],
    gitMessages: [], gitCommits: [], gitBranches: [], gitPushes: [], gitPulls: [], gitInits: [], gitSettingsPuts: [], gitPendings: [], gitTrusts: [], pushGate: false, hostingGets: [], hosting: null, gitPublishes: [], github: null, pushGithubUnlinkedOnce: false, gitRemotes: [], gitGithubPublishes: [], accountsGets: 0, gitPushTargets: [], pushOwnOnce: false, pushDeniedOnce: false, gitClones: [], cloneExistsOnce: false, repoGets: [], repoGit: null,
    repos: { forsion: [{ fullName: 'dave/notes', private: true, cloneUrl: 'https://git.forsion.example/dave/notes.git', updatedAt: '2026-10-10T08:00:00Z' }, { fullName: 'dave/plugin-demo', private: false, cloneUrl: 'https://git.forsion.example/dave/plugin-demo.git', updatedAt: null }], github: 'unlinked' },
    accounts: { forsionGit: { webUrl: 'https://git.forsion.example', username: 'dave' }, github: { linked: false }, identity: { name: 'Dave', email: 'dave@noreply.git.forsion.example', source: 'forsion' } } }
  let gitSettings = { branchPrefix: 'tangu/', commitInstructions: '', forceWithLease: false }
  // 有「远端」卡片的引擎(ctx.git.remoteList 在):照引擎 remoteNameFor 起名(第一个 origin,之后按站点),target 决定推送去向
  const addListedRemote = (site, url, target) => {
    if (!ctx.git.remoteList) return null
    const u = new URL(url), names = ctx.git.remoteList.map((r) => r.name)
    const host = u.hostname === 'github.com' ? 'github' : u.hostname === 'git.forsion.example' ? 'forsion' : 'other'
    const name = !names.length ? 'origin' : names.includes(site) ? `${site}-2` : site
    const repoPath = u.pathname.replace(/^\/+|\.git$/g, '')
    const remoteList = [...ctx.git.remoteList, { name, url, host, hostname: u.hostname, path: repoPath, web: `https://${u.hostname}/${repoPath}`, auth: host === 'other' ? 'local' : host }].sort((a, b) => a.name.localeCompare(b.name))
    const moves = target !== false || !names.length
    ctx.git = { ...ctx.git, remoteList, remotes: remoteList.length, remote: ctx.git.remote ?? url, pushRemote: moves ? name : ctx.git.pushRemote, ...(moves ? { upstream: `${name}/${ctx.git.branch}`, ahead: 0, behind: 0 } : {}) }
    return name
  }
  const demoIds = new Set(['pd-main', 'pd-coder', 'pd-team']) // 默认项 / 图标只属于 Demo Project;别的项目组读到的是空
  // 真实磁盘上的项目 .tangu(移除工作区勾「删除相关文件」时要进废纸篓)
  fs.mkdirSync(path.join(projectDir, '.tangu', 'skills'), { recursive: true })
  fs.writeFileSync(path.join(projectDir, '.tangu', 'AGENTS.md'), TEMPLATE, 'utf8')
  const projectIds = new Set(['pd-main', 'pd-coder', 'pd-team', 'pd-default', 'pd-alias', 'pd-vault'])
  // 同一个数组交给桩引擎(state.sessions 就是它):DELETE 从这里真删,重载后列表里才真的没有
  const sessions = sessionFixtures(projectDir, path.join(vault, 'Sessions'), path.join(home, 'OldTangu'))
  const stub = await startStubEngine({ agents: AGENTS, sessions, messages: [], handle: async ({ path: route, method, url, body }) => {
    if (route === '/agent/runs' && url.searchParams.has('sessionId')) return { runs: [] }
    if (route === '/agent/teams') return { teams: [] }
    // 后台复盘开着:会话活动的轮询(chat2/HistorianStatus,每 2.5 秒)才挂得上 —— 4q 的通知靠它
    if (route === '/agent/special/config') return { config: { historian: { enabled: true }, muse: { enabled: false } } }
    // 平时没有活动;置位后 pd-main 冒出一条「项目记忆写满被压缩」(引擎在前台 / 后台压完都会记这一行)
    // 4r 再冒出一条「留给你确认」(detail 末条截断,同引擎整串截 300 字)和第二次压缩,看通知的「查看」落点
    if (route === '/agent/special/historian/activity') return { running: false, records: [], activity: url.searchParams.get('sessionId') !== 'pd-main' ? [] : [
      ...(seen.compactedActivity ? [{ id: `act-compacted-${seen.compactedActivity === 2 ? 2 : 1}`, action: 'project_memory_compacted', detail: '31 → 3 entries, 7930 → 212 characters (Demo Project)', session_ref: 'pd-main', created_at: new Date().toISOString() }] : []),
      ...(seen.candidatesActivity ? [{ id: 'act-candidates-1', action: 'project_memory_candidates', detail: `Some fact that was dismissed elsewhere | ${ctx.memory.candidates.find((c) => c.id === 'pc-3').content.slice(0, 30)}`, session_ref: 'pd-main', created_at: new Date().toISOString() }] : []),
    ] }
    if (route.startsWith('/agent/project-context')) {
      const sid = method === 'GET' ? url.searchParams.get('sessionId') : (await body()).sessionId
      if (!projectIds.has(sid)) return { __code: 400, body: { detail: 'stub: not a project session' } }
      if (route === '/agent/project-context' && method === 'GET') { seen.ctxGets.push(sid); return ctx }
      // 这里能不能「发布到 Forsion Git」(引擎 forsionPublishInfo):缺省 null = 没登录 Forsion / 站上不发凭据
      if (route === '/agent/project-context/git/hosting' && method === 'GET') { seen.hostingGets.push(sid); return { forsionGit: seen.hosting, github: seen.github, connect: true } }
      // 多仓 Git:一个仓的现场(引擎 GET git/repo?repo=);清单外的 id → 400 unknown_repo
      if (route === '/agent/project-context/git/repo' && method === 'GET') {
        const id = url.searchParams.get('repo'); seen.repoGets.push(id)
        const info = (ctx.repos || []).find((r) => r.id === id)
        if (!info) return { __code: 400, body: { detail: 'unknown repository', error: 'unknown_repo' } }
        return { repo: info, git: id === '.' ? ctx.git : seen.repoGit }
      }
      if (route === '/agent/project-context/settings' && method === 'GET') return { settings: demoIds.has(sid) ? ctx.settings : null }
      if (route === '/agent/project-context/init' && method === 'POST') { seen.init += 1; ctx.doc = { ...ctx.doc, exists: true, content: TEMPLATE, mtimeMs: 1000, bytes: TEMPLATE.length, sources: [ctx.doc.path] }; return { createdDir: true, createdDoc: true, context: ctx } }
    }
    return undefined
  }, override: async ({ path: route, method, url, body }) => {
    // 桩对 ?archived=true 也回同一份会话表;不拦的话归档表 = 活跃表的复印件,执行者的会话数翻倍
    if (route === '/agent/sessions' && method === 'GET' && url.searchParams.get('archived') === 'true') return { sessions: [] }
    // 带 body 的写接口:override 在 handle 之前跑且能读 body(handle 的 body() 只能读一次,GET 分支已用掉 sessionId 的读取)
    // Git 写动作:按引擎(services/gitActions.ts)的口径改 ctx.git,成功带回新上下文;失败回 400 { error: code, info }
    if (route === '/agent/project-context/git/pending' && method === 'POST') { const b = await body(); seen.gitPendings.push(b); const files = (ctx.git.changes || []).map((c) => ({ code: c.code, path: c.path })); return { files, total: files.length, stagedOnly: false, token: `tok-${seen.gitPendings.length}`, identity: seen.accounts.identity } }
    if (route === '/agent/project-context/git/trust' && method === 'POST') {
      const b = await body(); seen.gitTrusts.push(b)
      ctx.git = { ...ctx.git, changesUnread: undefined, trusted: true, changes: [{ code: ' M', path: 'a.txt' }], changesTotal: 1, staged: 0, unstaged: 1, untracked: 0 }
      return { trusted: true, context: ctx }
    }
    if (route === '/agent/project-context/git/message' && method === 'POST') { const b = await body(); seen.gitMessages.push(b); await sleep(300); return { message: 'feat: add git actions to project details\n\nCommit, branch and push from the panel.' } }
    if (route === '/agent/project-context/git/commit' && method === 'POST') {
      const b = await body(); seen.gitCommits.push(b)
      // 清单指纹对不上(用户看完之后又冒出文件)→ 引擎回 changes_changed;桌面应重新拉清单、保留信息,等用户再点
      if (seen.staleOnce) { seen.staleOnce = false; return { __code: 400, body: { detail: 'changed', error: 'changes_changed' } } }
      if (seen.hookOnce) { seen.hookOnce = false; return { __code: 400, body: { detail: 'hook', error: 'hook_changed_commit', info: 'A .env' } } }
      if (seen.commitTimeoutOnce) { seen.commitTimeoutOnce = false; return { __code: 400, body: { detail: 'git commit timed out', error: 'git_timeout', info: 'timed out' } } }
      const subject = String(b.message).split('\n')[0]
      ctx.git = { ...ctx.git, staged: 0, unstaged: 0, untracked: 0, changesTotal: 0, changes: [], ahead: (ctx.git.ahead || 0) + 1, commits: [{ sha: 'c'.repeat(40), short: 'ccccccc', at: Date.now(), subject }, ...(ctx.git.commits || [])] }
      return { commit: { sha: 'c'.repeat(40), subject, stagedOnly: false }, context: ctx }
    }
    if (route === '/agent/project-context/git/branch' && method === 'POST') {
      const b = await body(); seen.gitBranches.push(b)
      if (b.name === 'bad..name') return { __code: 400, body: { detail: 'That is not a valid branch name', error: 'invalid_branch', info: "fatal: 'bad..name' is not a valid branch name" } }
      ctx.git = { ...ctx.git, branch: b.name, upstream: null, ahead: 0 }
      return { branch: b.name, context: ctx }
    }
    if (route === '/agent/project-context/git/push' && method === 'POST') {
      const b = await body(); seen.gitPushes.push(b)
      // 信任闸(引擎 gitTrust):没带 trust 的那一次回 untrusted_config,桌面要给「信任并继续」并带 trust 重发
      if (seen.pushGate && !b.trust) return { __code: 400, body: { detail: 'untrusted', error: 'untrusted_config', info: 'core.hookspath\nhooks/pre-push' } }
      // 远端在 GitHub、git 自己认证失败、Forsion 账号又没绑 GitHub(引擎 services/githubGit.ts 带的话)
      if (seen.pushGithubUnlinkedOnce) { seen.pushGithubUnlinkedOnce = false; return { __code: 400, body: { detail: 'No GitHub account is linked', error: 'github_not_linked' } } }
      if (seen.pushTimeoutOnce) { seen.pushTimeoutOnce = false; return { __code: 400, body: { detail: 'git push timed out', error: 'git_timeout', info: 'timed out' } } }
      // 凭据回退(引擎 runWithRemoteCredentials):带去的账号和电脑自己的凭据都被拒 → credential_denied;电脑自己的成了 → ownCredentials
      if (seen.pushDeniedOnce) { seen.pushDeniedOnce = false; return { __code: 400, body: { detail: 'denied', error: 'credential_denied', info: 'remote: Repository not found.' } } }
      const own = seen.pushOwnOnce; seen.pushOwnOnce = false
      // 点名远端 = 只推这一次(不动上游);不点名 = 推到推送去向(老引擎没有去向 → origin)
      const to = b.remote || ctx.git.pushRemote || 'origin'
      if (!b.remote) ctx.git = { ...ctx.git, upstream: `${to}/${ctx.git.branch}`, ahead: 0 }
      return { remote: to, branch: ctx.git.branch, target: `${to}/${ctx.git.branch}`, output: '', ...(own ? { ownCredentials: true } : {}), context: ctx }
    }
    // 以后推送到这里(引擎 gitSetPushRemote):只写当前分支的上游配置,不推
    if (route === '/agent/project-context/git/push-target' && method === 'POST') {
      const b = await body(); seen.gitPushTargets.push(b)
      ctx.git = { ...ctx.git, pushRemote: b.remote }
      return { pushTarget: { remote: b.remote, branch: ctx.git.branch }, context: ctx }
    }
    // 拉取(引擎 gitPull:fetch + 只快进)。pullNext 指定下一次的结局:分叉 / Forsion Git 还没开通;缺省 = 快进拿到落后的那几个
    if (route === '/agent/project-context/git/pull' && method === 'POST') {
      const b = await body(); seen.gitPulls.push(b)
      const next = seen.pullNext; seen.pullNext = null
      if (next === 'diverged') { ctx.git = { ...ctx.git, ahead: 1, behind: 2 }; return { __code: 400, body: { detail: 'The branch and its upstream have both moved; nothing was merged', error: 'diverged', info: `${ctx.git.branch}: 1\n${ctx.git.upstream}: 2` } } }
      // 仓库自带网络配置:引擎不肯经它带凭据,没带 trust 的那一次回 untrusted_transport
      if (seen.pullTransportGate && !b.trust) return { __code: 400, body: { detail: 'untrusted network configuration', error: 'untrusted_transport', info: 'http.proxy\nhttp.sslverify' } }
      if (next === 'needs_setup') return { __code: 400, body: { detail: 'This Forsion account has no Forsion Git account yet', error: 'forsion_git_needs_setup', info: 'https://git.forsion.example' } }
      const commits = ctx.git.behind || 0
      ctx.git = { ...ctx.git, behind: 0 }
      return { pull: { remote: 'origin', branch: ctx.git.branch, upstream: ctx.git.upstream, updated: commits > 0, commits, ahead: ctx.git.ahead || 0 }, context: ctx }
    }
    // 连接已有远端(引擎 gitConnectRemote):地址不收回 invalid_remote_url;成功 = origin 设好,远端有同名分支就记成上游
    if (route === '/agent/project-context/git/remote' && method === 'POST') {
      const b = await body(); seen.gitRemotes.push(b)
      if (!/^(https:\/\/|git@)/.test(String(b.url || ''))) return { __code: 400, body: { detail: 'That is not a remote address this app can use', error: 'invalid_remote_url' } }
      const listed = ctx.git.remoteList && addListedRemote(new URL(b.url).hostname.split('.').slice(-2)[0], b.url, b.target)
      if (listed) return { remote: { remote: listed, upstream: null, target: b.target !== false }, context: ctx }
      ctx.git = { ...ctx.git, remote: b.url, remotes: 1, upstream: `origin/${ctx.git.branch}`, ahead: 0, behind: 0 }
      return { remote: { remote: 'origin', upstream: ctx.git.upstream }, context: ctx }
    }
    // 发布到 GitHub(引擎 publishToGithub):成功 = 建了私有仓库、origin 设好并推上去了
    if (route === '/agent/project-context/git/publish-github' && method === 'POST') {
      const b = await body(); seen.gitGithubPublishes.push(b)
      const listed = addListedRemote('github', `https://github.com/dave-gh/${b.name}.git`, b.target)
      if (listed) return { publish: { url: `https://github.com/dave-gh/${b.name}`, name: b.name, remote: listed, branch: ctx.git.branch, target: `${listed}/${ctx.git.branch}`, output: '' }, context: ctx }
      ctx.git = { ...ctx.git, remote: `https://github.com/dave-gh/${b.name}.git`, remotes: 1, upstream: `origin/${ctx.git.branch}`, ahead: 0, behind: 0 }
      return { publish: { url: `https://github.com/dave-gh/${b.name}`, name: b.name, remote: 'origin', branch: ctx.git.branch, target: ctx.git.upstream, output: '' }, context: ctx }
    }
    // 发布到 Forsion Git(引擎 publishToForsionGit):名字不合规回 invalid_repo_name;成功 = origin 设好并推上去了
    if (route === '/agent/project-context/git/publish' && method === 'POST') {
      const b = await body(); seen.gitPublishes.push(b)
      if (!/^[A-Za-z0-9._-]+$/.test(String(b.name || ''))) return { __code: 400, body: { detail: 'That is not a valid repository name', error: 'invalid_repo_name', info: String(b.name || '') } }
      const listed = addListedRemote('forsion', `https://git.forsion.example/dave/${b.name}.git`, b.target)
      if (listed) return { publish: { url: `https://git.forsion.example/dave/${b.name}`, name: b.name, remote: listed, branch: ctx.git.branch, target: `${listed}/${ctx.git.branch}`, output: '' }, context: ctx }
      ctx.git = { ...ctx.git, remote: `git.forsion.example/dave/${b.name}`, remotes: 1, upstream: `origin/${ctx.git.branch}`, ahead: 0, behind: 0 }
      return { publish: { url: `https://git.forsion.example/dave/${b.name}`, name: b.name, remote: 'origin', branch: ctx.git.branch, target: `origin/${ctx.git.branch}`, output: '' }, context: ctx }
    }
    if (route === '/agent/project-context/git/init' && method === 'POST') {
      const b = await body(); seen.gitInits.push(b)
      ctx.git = { available: true, repo: true, nested: false, branch: 'main', detached: false, upstream: null, ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 2, changesTotal: 2, changes: [{ code: '??', path: '.gitignore' }, { code: '??', path: 'index.html' }], commits: [], remote: null }
      return { createdGitignore: true, context: ctx }
    }
    if (route === '/agent/git-settings' && method === 'GET') return { settings: gitSettings, defaults: { branchPrefix: 'tangu/', commitInstructions: '', forceWithLease: false }, writable: true }
    // 克隆对话框(引擎 services/gitClone.ts):我的仓库 + 克隆到 <parent>/<name>
    if (route === '/agent/git/repos' && method === 'GET') {
      const list = seen.repos[url.searchParams.get('host')]
      return list === 'unlinked' ? { __code: 400, body: { detail: 'No GitHub account is linked to this Forsion account', error: 'github_not_linked' } } : { repos: list ?? null }
    }
    if (route === '/agent/git/clone' && method === 'POST') {
      const b = await body(); seen.gitClones.push(b)
      const dest = path.join(b.parent, b.name)
      if (seen.cloneExistsOnce) { seen.cloneExistsOnce = false; return { __code: 400, body: { detail: 'There is already something with that name in this folder', error: 'target_exists', info: dest } } }
      fs.mkdirSync(dest, { recursive: true })
      return { path: dest, name: b.name }
    }
    // 「设置 → Git」的「账号」(引擎 GET /agent/git-accounts):Forsion Git 站点、GitHub 绑没绑、提交身份
    if (route === '/agent/git-accounts' && method === 'GET') { seen.accountsGets += 1; return seen.accounts }
    if (route === '/agent/git-settings' && method === 'PUT') {
      const b = await body(); seen.gitSettingsPuts.push(b); gitSettings = { ...gitSettings, ...b }
      // 提交身份:填了 = custom;清掉(null)= 回到由 Forsion 账号推出来的
      if ('identityName' in b || 'identityEmail' in b) seen.accounts = { ...seen.accounts, identity: b.identityName ? { name: b.identityName, email: b.identityEmail, source: 'custom' } : { name: 'Dave', email: 'dave@noreply.git.forsion.example', source: 'forsion' } }
      // 前缀的响应故意晚到:用户这时已经在写提交说明,回写整份设置会把正在打的字冲掉(6n 靠它把竞态钉成必现)
      if ('branchPrefix' in b) await sleep(600)
      return { settings: gitSettings }
    }
    // 删一条项目记忆:同引擎,带版本;版本对不上(或被要求演一次冲突)→ 409,什么都不删
    if (route === '/agent/project-context/memory' && method === 'PATCH') {
      const b = await body(); seen.memoryEdits.push(b)
      if (b.expectedVersion !== ctx.memory.version) return { __code: 409, body: { detail: 'Memory changed since it was read', code: 'MEMORY_VERSION_CONFLICT' } }
      const entries = ctx.memory.entries.map((e) => (e.id === b.id ? { ...e, content: b.fact, updatedAt: Date.now() } : e))
      ctx.memory = { ...ctx.memory, version: `ve${seen.memoryEdits.length}`, entries, chars: entries.reduce((n, e) => n + e.content.length, 0) }
      return { memory: ctx.memory }
    }
    if (route === '/agent/project-context/memory' && method === 'DELETE') {
      const b = await body(); seen.memoryForgets.push(b)
      if (seen.memoryConflictOnce) { seen.memoryConflictOnce = false; ctx.memory = { ...ctx.memory, version: 'v-changed' }; return { __code: 409, body: { detail: 'Memory changed since it was read', code: 'MEMORY_VERSION_CONFLICT' } } }
      if (b.expectedVersion !== ctx.memory.version) return { __code: 409, body: { detail: 'Memory changed since it was read', code: 'MEMORY_VERSION_CONFLICT' } }
      const entries = ctx.memory.entries.filter((e) => e.id !== b.id)
      ctx.memory = { ...ctx.memory, version: `v${seen.memoryForgets.length + 1}`, entries, chars: entries.reduce((n, e) => n + e.content.length, 0) }
      return { memory: ctx.memory }
    }
    // 对一条待确认候选点头 / 丢弃:采纳 → 进 entries;那条不在(或被要求演一次)→ 404,什么都不动
    if (route === '/agent/project-context/memory/candidate' && method === 'POST') {
      const b = await body(); seen.memoryCandidates.push(b)
      const item = (ctx.memory.candidates || []).find((c) => c.id === b.id)
      if (seen.memoryCandidateBusyOnce) { seen.memoryCandidateBusyOnce = false; return { __code: 409, body: { detail: 'Memory directory is locked by another writer.', code: 'MEMORY_BUSY', error: 'MEMORY_BUSY' } } }
      if (seen.memoryCandidateGoneOnce || !item) { seen.memoryCandidateGoneOnce = false; return { __code: 404, body: { detail: 'This candidate is no longer waiting.', code: 'MEMORY_NOT_FOUND', error: 'MEMORY_NOT_FOUND' } } }
      const entries = b.action === 'adopt' ? [...ctx.memory.entries, { id: `pm-${b.id}`, content: item.content, updatedAt: Date.now() }] : ctx.memory.entries
      ctx.memory = { ...ctx.memory, version: `vc${seen.memoryCandidates.length}`, entries, chars: entries.reduce((n, e) => n + e.content.length, 0), candidates: ctx.memory.candidates.filter((c) => c.id !== b.id) }
      return { memory: ctx.memory }
    }
    // 分层(11-09):钉住 / 取消钉住常驻一条(带版本);整理记录整次撤销 → 挪出去的回到常驻
    if (route === '/agent/project-context/memory/pin' && method === 'POST') {
      const b = await body(); seen.memoryPins.push(b)
      if (b.expectedVersion && b.expectedVersion !== ctx.memory.version) return { __code: 409, body: { detail: 'Memory changed since it was read', code: 'MEMORY_VERSION_CONFLICT' } }
      const entries = ctx.memory.entries.map((e) => (e.id === b.id ? { ...e, pinned: !!b.pinned, by: e.by || 'user' } : e))
      ctx.memory = { ...ctx.memory, version: `vp${seen.memoryPins.length}`, entries }
      return { memory: ctx.memory }
    }
    if (route === '/agent/project-context/memory/organize/undo' && method === 'POST') {
      const b = await body(); seen.memoryUndos.push(b)
      const back = (ctx.memory.topics || []).flatMap((tp) => tp.entries).concat(ctx.memory.archive?.entries || []).map((e) => ({ id: `pm-${e.id}`, content: e.text, updatedAt: Date.now(), by: e.by }))
      const entries = [...ctx.memory.entries, ...back]
      ctx.memory = { ...ctx.memory, version: `vu${seen.memoryUndos.length}`, entries, chars: entries.reduce((n, e) => n + e.content.length, 0), topics: [], archive: null, organizeHistory: ctx.memory.organizeHistory.map((r) => (r.id === b.id ? { ...r, undoneAt: Date.now() } : r)) }
      return { memory: ctx.memory, changed: [] }
    }
    if (route === '/agent/project-context/memory/restore' && method === 'POST') {
      const b = await body(); seen.memoryRestores.push(b)
      const item = (ctx.memory.compacted?.removed || []).find((r) => r.id === b.id)
      if (seen.memoryRestoreGoneOnce || !item) { seen.memoryRestoreGoneOnce = false; return { __code: 404, body: { detail: 'That sentence is no longer in the compaction record.', code: 'MEMORY_NOT_FOUND', error: 'MEMORY_NOT_FOUND' } } }
      const entries = [...ctx.memory.entries, { id: `pm-${b.id}`, content: item.content, updatedAt: Date.now() }]
      ctx.memory = { ...ctx.memory, version: `vr${seen.memoryRestores.length}`, entries, chars: entries.reduce((n, e) => n + e.content.length, 0), compacted: { ...ctx.memory.compacted, removed: ctx.memory.compacted.removed.filter((r) => r.id !== b.id) } }
      return { memory: ctx.memory }
    }
    if (route === '/agent/project-context/doc' && method === 'PUT') { const b = await body(); seen.docPuts.push(b); ctx.doc = { ...ctx.doc, exists: true, content: b.content, mtimeMs: 2000 }; return { path: ctx.doc.path, mtimeMs: 2000 } }
    // 同引擎:PUT settings 不改 icon,保留现值
    if (route === '/agent/project-context/settings' && method === 'PUT') { const b = await body(); seen.settingsPuts.push(b); const { icon: _ignored, ...rest } = b.settings || {}; ctx.settings = ctx.settings?.icon ? { ...rest, icon: ctx.settings.icon } : rest; return { settings: ctx.settings } }
    if (route === '/agent/project-context/skills' && method === 'POST') { const b = await body(); seen.skills.push(b); const skill = { id: `local:${b.slug}`, name: b.name, description: b.description, path: path.join(projectDir, '.tangu', 'skills', b.slug), legacy: false }; ctx.skills.push(skill); return { skill } }
    if (route === '/agent/project-context/icon' && method === 'POST') { const b = await body(); seen.iconPosts.push(b); ctx.settings = { ...(ctx.settings || {}), icon: typeof b.emoji === 'string' ? b.emoji : 'icon.png' }; return { settings: ctx.settings } }
    if (route === '/agent/project-context/icon' && method === 'DELETE') { seen.iconDeletes.push(url.searchParams.get('sessionId')); const { icon: _drop, ...rest } = ctx.settings || {}; ctx.settings = Object.keys(rest).length ? rest : null; return { settings: ctx.settings } }
    if (route === '/agent/project-context/icon' && method === 'GET') {
      seen.iconGets += 1
      return demoIds.has(url.searchParams.get('sessionId')) && ctx.settings?.icon === 'icon.png' ? { __buffer: ICON_PNG, contentType: 'image/png' } : { __code: 404, body: { detail: 'no icon image' } }
    }
    if (route === '/agent/sessions' && method === 'POST') {
      seen.sessionsCreated += 1
      // 克隆出来的文件夹加成项目(7c):回一条落在那个文件夹里的会话,不进会话清单 —— 公共假引擎会照第一条会话(Demo Project)克隆一条,
      // 那样后面数 Demo Project 会话数的用例(11a / 11f)会被它带偏
      const b = await body().catch(() => null)
      if (b?.project_path && seen.gitClones.some((c) => path.join(c.parent, c.name) === b.project_path)) {
        seen.clonedSession = b
        return { session: { ...sessions[0], id: 'pd-cloned', title: 'New Chat', project_path: b.project_path, project_name: b.project_name, agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: b.project_path } } }
      }
    }
    if (/^\/agent\/sessions\/[^/]+$/.test(route) && method === 'DELETE') { const id = route.split('/')[3]; seen.sessionDeletes.push(id); const i = sessions.findIndex((x) => x.id === id); if (i >= 0) sessions.splice(i, 1); return { ok: true } }
    // 删 Agent(10-28 起整份进引擎回收站):?deleteChats=1 = 私聊一起删;回 trashId,桌面的「撤销」拿它 POST /agent/trash/<id>/restore
    if (/^\/agent\/agents\/[^/]+$/.test(route) && method === 'DELETE') {
      const slug = route.split('/')[3], i = AGENTS.findIndex((a) => a.slug === slug)
      seen.agentDeletes.push({ slug, deleteChats: url.searchParams.get('deleteChats') === '1' })
      if (i >= 0) seen.agentTrash[`trash-${slug}-1`] = AGENTS.splice(i, 1)[0]
      return { ok: true, trashId: `trash-${slug}-1` }
    }
    if (/^\/agent\/trash\/[^/]+\/restore$/.test(route) && method === 'POST') {
      const id = decodeURIComponent(route.split('/')[3]), def = seen.agentTrash[id]
      seen.trashRestores.push(id)
      if (def) { AGENTS.push(def); delete seen.agentTrash[id] }
      return { ok: true, slug: def?.slug }
    }
    // 卸载框的预览(引擎 services/agentUninstall,形状同 AgentUninstallPreview):两条私聊、一个团队成员位、一个自动化 → 四行都画出来
    if (/^\/agent\/agents\/[^/]+\/uninstall-preview$/.test(route) && method === 'GET') {
      const slug = route.split('/')[3]
      return { slug, name: AGENTS.find((a) => a.slug === slug)?.name || slug, blocked: null, size: 4096, chats: 2, cloud: false, teams: [{ slug: 'duo', name: 'Duo', dissolve: false }], automations: [{ id: 'auto-1', desc: 'Daily digest' }] }
    }
    return undefined
  } })
  for (const dir of [userData, `${userData}-dev`]) {
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }), 'utf8')
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }), 'utf8')
  }
  let app
  let shots = null
  try {
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT, ...NO_RESTORE], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, FORSION_E2E_TRASH_DIR: path.join(home, 'e2e-trash') } })
  } catch (e) {
    console.error('隔离 Electron 启动失败;保留现有应用实例。')
    try { stub.close() } catch { /* ignore */ }
    throw e
  }
  const errors = []
  try {
    const win = await app.firstWindow()
    win.on('pageerror', (e) => { errors.push(String(e && e.stack || e).slice(0, 400)); console.error('[renderer pageerror]', String(e && e.stack || e).slice(0, 600)) })
    win.on('console', (m) => { if (m.type() === 'error') console.error('[renderer console.error]', m.text().slice(0, 600)) })
    shots = await run(app, win, stub, seen, home, ctx)
    check('10 渲染进程零 pageerror', errors.length === 0, errors.join(' || ').slice(0, 300))
  } catch (e) {
    if (e instanceof StopEarly) console.error(`STOP  ${e.message}`)
    else { console.error(e); check('runner 未捕获异常', false, String((e && e.message) || e)) }
    try { await (await app.firstWindow()).screenshot({ path: path.join(home, 'failure.png') }) } catch { /* ignore */ }
  } finally {
    await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  console.log('ARTIFACTS ' + home)
  if (shots) console.log('SHOTS ' + JSON.stringify(shots))
  process.exit(failed.length ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
