/**
 * 插件拓展(manifest `extends`,2026-12-05+,第 1 期第 1 步「地基」)的真 Electron 冒烟 —— `npm run check:addons`。
 * 第 7 步的总检查在这上面接着加。
 *
 * 真 Electron(构建产物 out/)× 真闪卡插件(Forsion-Instrumentality-Project/forsion-plugin-flashcards,拷进临时目录,
 * main.js 开头加一行计数)× 一个普通的探针插件(右键菜单)× 一个最小拓展包(extends 闪卡)× 隔离 TANGU_HOME /
 * user-data-dir(不碰 ~/.forsion-dev 和安装版;不改 HOME,带 --use-mock-keychain,不起沙箱 / 舞台子进程,所以不会弹系统钥匙串框;
 * 窗口照台架惯例静默,不抢前台)。
 *
 * 关着(O*):应用正常起来;闪卡、探针照常装、照常 setup 一次;拓展包被列成不兼容(blocked api)、代码一行没读没跑;
 *   命令面板跑闪卡的命令打开它的视图(复习台);翻面评分让闪卡经 ctx.app.writeFile 写一次卡组文件;
 *   命令面板跑探针的命令弹插件右键菜单、点一项、菜单收起;设置 › 插件里拓展那张卡挂着「不兼容」;主窗口没有提到插件的报错。
 *   带 --baseline <另一个 desktop 目录>(先在那边 npm run build,比如 main 的检出)时,同一份夹具先在那边跑一遍,
 *   插件列表(id / blocked / 版本 / 有没有代码)、设置页插件卡(id / 是否挡下 / 开关 / 文字)、setup 次数、主窗口报错逐项比对。
 * 开着(从没有保存拓展开关的旧配置升级,N*):拓展排在闪卡之后装上;ctx.base 认得闪卡,`ctx.base.commands.before / after` 接得上,
 *   ctx.account 上没有 request;复习台开着时停用 / 重新启用拓展,闪卡 setup 次数不变、复习台还是原来那个(同一个元素);
 *   停用闪卡 → 拓展跟着停(先问一句、点名拓展),重新启用 → 闪卡先起、拓展跟着起;
 *   设置 › 插件 › 已安装插件里「插件拓展」那一行在、开着,拨掉后开关灭、说明末尾换成「已更改，重启 Forsion 后生效。」、配置落盘;
 *   重启(同一份配置,界面切英文):拓展被挡下(拨掉的生效了),那一行英文在,拨开提示 "Restart Forsion to apply."。
 * 第 3 步「听事 + 读数据」(L*):拓展点名听 activity:review / achievement:review / file:**\/*.deck.md;复习台里把 5 张卡翻面评「简单」
 *   做完一轮 → 闪卡按批记一次活动(活动日志里也正好一行)、每张卡记一次成就、每张卡写一次卡组文件,拓展收到的恰好是这些;
 *   听到活动时拓展读原插件的数据:ctx.base.files 找到卡组、ctx.app.readFile 读得到卡片;它是手放进插件文件夹的(不是本机做的),
 *   ctx.base.data.read 被拒(addon-data-denied:not-local,报错不当空)。关着那半(LO)做同一轮:闪卡照样记了那一行活动,拓展什么都没收到。
 *   L6:走真流程在造物里建一个拓展项目、点「在 Forsion 中加载」(productsCreate → productsUpdate devLoad),这个本机做的拓展
 *   读得到闪卡另存的那份 JSON(主进程只读口 plugins:data-peek),那份文件逐字节不变。
 * 界面(第 4 步,UO* / U*,另起两次:同一份夹具关着一次、开着一次):真闪卡复习台加按钮、整块重画 ≥20 次恰好一个、
 *   重新挂的次数 = 重画次数(页面里自己数)、逐帧没有闪;on() / text();样式只在视图里;React 画的视图(夹具自带 React);
 *   打包过的首方插件(本地备份,Forsion-Instrumentality-Project/forsion-plugin-local-backup);菜单按文字认、界面实时切英文后
 *   不加到别的菜单上;停用后界面和关着那次相同。亮 / 暗两张复习台截图。草稿 PR #1034 的 check:view-anchors 并在这里。
 *
 * 命令(第 2 步,C*;O9 是它关着那半的负对照):拓展在闪卡的「打开复习台」前面问一句、后面接一步;另一个只有 manifest 的拓展
 *   (没有 main.js)把这条命令改名、换默认键、把「从当前笔记生成卡组」藏起来。开着:命令面板里看到的是改过的样子,命令面板和
 *   新默认键各跑一次,前后两步各跑一次;停用接前后步的拓展 → 再跑不经过它;停用改样子的拓展 → 标题、默认键、藏起来的那条都回到原样。
 *   关着(O9):命令面板里那条命令是原名、没有拓展给的键、藏起来的那条在;跑一次也没有经过拓展。
 * 设置页(第 5 步,S* / SO;2026-12-05):关着那半 SO = 闪卡详情页里没有「拓展」一节、卡上没有「N 个拓展」。
 *   开着那半(在 N8 之后):闪卡卡上「3 个拓展」;详情页「拓展」一节三行、它碰了什么(读挂接表);一行里关掉 / 打开;「只跑原版」停两个、
 *   开关不动、关掉回来;Alt+↑ 和拖动排序、落盘;别的窗口熔断写下的停住记录 → 设置里「已暂停 · 连续出错」、看报错、重新启用;
 *   真的连错三次(接在「打开复习台」后面那一步抛错)→ 只停它、重新启用回来;探针(没有拓展)的空状态;拓展自己的页说它叠在谁上面;
 *   亮 / 暗 / 青绿三张截图。界面那次(开着)再加 S12 / S13:两个界面拓展真连错三次(on() 回调、菜单项)被停 →
 *   复习台的按钮和样式、React 视图的挂件、菜单里加的项都没了,原插件不重起;设置里点「重新启用」→ 全回来。
 *
 * Tangu 写拓展(第 6 步,T* / TO*,2026-12-05;另起两次:同一份夹具关着一次、开着一次):真闪卡 + 三个拓展 ——
 *   朗读按钮是真模型台架(addonwrite)写出来的原样产物(fixtures/addon-read-aloud,来历见 SOURCE.md),走造物真流程装上
 *   (productsCreate → productsEnsure → productsUpdate devLoad);导出到 Anki、复习轮次直接取技能 references/addons.md
 *   「Complete examples」例子 2 / 3 的代码(文档里的例子坏了这里就红)。开着(T):复习台头部恰好一个「朗读」、点了读的是此刻显示的字
 *   (翻面前题面、翻面后题面 + 答案;speechSynthesis.speak 截住不出声)、评完重画后仍恰好一个;复习一张就关掉 → 闪卡记一次活动、
 *   轮次拓展不记;再开做完剩下那张 → 正好记一条;「导出卡组到 Anki」→ 两张卡的正面 / 背面和卡组逐字对上。
 *   关着(TO):三个都挡下、头部没有拓展的东西、做完一轮不记、没有导出命令。
 *
 * 原插件换版(第 7 步,V* / VO*,2026-12-06;`--only upgrade`,另起两次:同一份夹具关着一次、开着一次):闪卡的几个版本从原件现生成
 *   (命令改名 + 只改标题 / 头部类名改名 / 清单里去掉声明过的活动),换版 = 改写插件文件后在设置里点「重新加载」(和商店升级同一个函数)。
 *   开着(V):命令改名只停挂在它上面的拓展、只改标题放行、收件箱恰好一封、退回旧版自动恢复(检查第 6 条);类名改名后连着 3 次打开
 *   复习台才判没对上、只标那一条(可有可无的标「1 处没对上」,必需的整个拓展暂停)、翻面后才出现的评分区不算错(第 11 条);去掉声明的
 *   活动:那一条标没对上,原插件再记一次就复原、那一次的事件送到,退回旧版也复原;菜单里拓展加的那一项连错三次只停它(第 5 条
 *   菜单那一路);叠在 Forsion Extend 上的、写了账号声明的拓展 ctx.account 都没有 request,普通插件有(第 13 条)。
 *   关着(VO):同样的换版和操作,拓展都挡下、什么都没发生。细节见 upgradeHalf 上面的注释。
 *   第 2 期第 2 步(V17 / V18,2026-12-08):开着那次在旧版上用真流程做一个本机的拓展(造物 → 在 Forsion 中加载),它在「打开复习台」
 *   后面读闪卡另存的 JSON(settings.limit);换到 cmd 那一版时把那份 JSON 改成新格式(settings.dailyLimit)—— 设置里那一行「数据格式变了 ·
 *   等你确认」、读被拒(data-changed)、它接在后面那一步照跑;点「仍然启用」后读得到(V17)。这一次换版只收到一封汇总信,分类带名字(V18;
 *   V4 改成「恰好一封,是汇总」,之后同一次运行里再换版照第 1 期按原插件发)。
 *   第 2 期第 1 步(V15 / V16,2026-12-08):同一轮换版里读主窗 localStorage —— 闪卡「拓展面」按版本的快照(两版都在、比得出改名、
 *   退回旧版挪到最新、最多 3 版、这一版记过的活动名并进来)和每个拓展「上次体检」的原插件版本 + 整体状态。
 *
 *   第 2 期第 4 步(V25–V32,2026-12-09;`--only samples`,也在 upgrade 里跑):拓展自带的样例 —— 见 samplesSection 上面那段说明。
 *   第 2 期第 5 步(AD1–AD7,2026-12-09;`--only adapters`,整套也跑):适配拓展(叠在两个插件上)—— 见 adaptersSection 上面那段说明。
 *
 *   引擎晚起时的汇总信(LT1–LT3,12-11;`--only letter`,整套也跑):见 letterSection 上面那段说明。
 *
 * 用法:npm run build && node scripts/addon-smoke.electron.cjs [--only defaults|off|on|ui|tangu|upgrade|preswap|samples|adapters|rebase|letter] [--baseline ../../<main 检出>/desktop] [--root <desktop 目录>] [--nc=switch-on|ui-off|upgrade-noop|adapter-flat] [--keep]
 *   负对照:--nc=switch-on 让「关着」那半的夹具其实把开关写成开 —— O2 / O3 / O7 / O9 / LO / SO 必须红(证明关着那半认得出拓展在跑)。
 *   --nc=switch-on 时 T 段只跑关着那次(其实写成开),TO1–TO4 必须红;换版那段也只跑关着那次(其实写成开),VO1–VO6 必须红。
 *   --nc=upgrade-noop(隐含 --only upgrade):「新版」只升版本号、什么都没改,菜单项只错两次,两个看账号的拓展去掉 extends ——
 *   V2–V18 必须红(证明换版那几条判的是真的改动、不是版本号;noop 时那份 JSON 也不改格式),V1 照绿。
 *   结尾打一行 `IDS: …`(这次实际跑过的用例 id,按出现顺序),result.json 的 ids 同一份。
 *   --nc=ui-off 让界面那次「开着」其实写成关 —— U1–U11 必须红(证明界面检查认得出拓展在不在);S12 / S13 要拓展在跑,这时不跑(打一行 SKIP)。
 *   产物:<tmp>/forsion-addon-smoke/<nc|main>/result.json 与截图。
 */
const fs = require('fs')
const os = require('os')
const http = require('http')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : null }
const ROOT = path.resolve(arg('root') || path.join(__dirname, '..'))
const BASELINE = arg('baseline') ? path.resolve(arg('baseline')) : null
// 第 7 步总检查(13 条对照表、单测、旧版):lib/addon-final-table.cjs。另加的参数:--only units|old、--old <拓展进 main 之前的 desktop 目录>、
//   --nc=drop-case=<id 或 unit:测试名里的字>(汇总器的负对照,不算 NC:各段照常跑)、--from-result <result.json>(只重新汇总)
const final = require('./lib/addon-final-table.cjs')
const { runAdapterStep, AdapterStepFailure } = require('./lib/addon-adapter-steps.cjs')
const OLD = arg('old') ? path.resolve(arg('old')) : null
const NC = (process.argv.find((a) => a.startsWith('--nc=') && !a.startsWith('--nc=drop-case=')) || '').slice(5) || null
/** --nc=upgrade-noop 只跟换版那一段有关:隐含 --only upgrade(别的段在这个负对照下没有该红的)。 */
const ONLY = arg('only') || (NC === 'upgrade-noop' ? 'upgrade' : NC === 'adapter-flat' ? 'adapters' : null) // --nc=adapter-flat 隐含 --only adapters
const KEEP = process.argv.includes('--keep')
const REPO = path.resolve(__dirname, '../..')
const PLUGIN_SRC = process.env.FLASHCARDS_PLUGIN || [
  path.join(REPO, 'Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  path.join(REPO, '../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  path.join(REPO, '../../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
].find((p) => fs.existsSync(path.join(p, 'manifest.json')))
const OUT = path.join(os.tmpdir(), 'forsion-addon-smoke', NC || (final.DROP ? 'drop-case' : 'main'))
fs.mkdirSync(OUT, { recursive: true })

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail: detail == null ? undefined : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail != null ? '  | ' + String(detail).slice(0, 300) : ''}`)
}
/** 用例 id = 名字的第一个词(O1、SO、T3、VO2 …)。 */
const waitFor = async (fn, timeout = 10000, step = 200) => {
  const end = Date.now() + timeout
  for (;;) {
    try { if (await fn()) return true } catch { /* 再等 */ }
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, step))
  }
}

const ADDON = 'addon-smoke'
/** 只有 manifest、没有 main.js 的拓展:改闪卡命令的样子(第 2 步「不写代码」那扇门)。 */
const OVERLAY_ADDON = 'addon-smoke-overlay'
/** 第 5 步:第二个拓展(排序、只跑原版停两个、熔断只停责任拓展)。 */
const ADDON2 = 'addon-smoke-2'
const OPEN_CMD = 'amadeus:flashcards:flashcards-open'
const NOTE_CMD = 'amadeus:flashcards:flashcards-from-note'
const RENAMED = { zh: '打开复习台(拓展改名)', en: 'Open review desk (renamed by add-on)' }
/** 命令面板里「打开复习台」是闪卡自己的样子:闪卡给的标题(「记忆闪卡:打开复习台」)、没有拓展给的 ⌘⇧F9。 */
const originalOpen = (r) => !!r && /打开复习台$/.test(r.title) && !r.title.includes('拓展改名') && !/F9/.test(r.hotkey)
const PROBE = 'smoke-probe'
const VIEW_HOST = '[data-plugin-view-host][data-guide-owner="flashcards"]'
/** 闪卡视图的根:1.3.1 起叫 .forsion-flashcards(1.3.0 叫 .fc-root,和随包日历插件的根撞名,日历的 .fc-root .fc-btn 压扁过评分按钮)。
 *  台架从闪卡仓的检出拷插件,新旧两版都要认。 */
const FC_ROOT = ':is(.forsion-flashcards, .fc-root)'
/** 各插件 setup 时记一笔(主窗口那一份 globalThis;设置浮窗是另一个进程,各记各的)。 */
/** 闪卡那一份另加:数「打开复习台」的原动作真跑了几次(包住它交给 registerCommand 的 run,行为不变),C2–C4 / O9 用。 */
const OPEN_RUNS = `;(() => { const s = globalThis.__addonSmoke; const reg = ctx.registerCommand; if (reg) ctx.registerCommand = (c) => reg.call(ctx, c && c.id === 'flashcards-open' ? { ...c, run: (...a) => { s.openRuns = (s.openRuns || 0) + 1; return c.run(...a) } } : c) })();\n`
const COUNTER = (id) => `;(() => { const s = globalThis.__addonSmoke || (globalThis.__addonSmoke = { up: {}, down: {}, order: [] }); s.up[${JSON.stringify(id)}] = (s.up[${JSON.stringify(id)}] || 0) + 1; s.order.push('up:' + ${JSON.stringify(id)}) })();\n`

function writeFixture(home) {
  const plugins = path.join(home, 'plugins')
  // 真闪卡:原样拷,main.js 开头加一行计数(只为数 setup 次数,不改它的行为)
  const fc = path.join(plugins, 'flashcards')
  fs.mkdirSync(fc, { recursive: true })
  for (const f of ['manifest.json', 'icon.png', 'README.md', 'CHANGELOG.md']) {
    if (fs.existsSync(path.join(PLUGIN_SRC, f))) fs.copyFileSync(path.join(PLUGIN_SRC, f), path.join(fc, f))
  }
  fs.writeFileSync(path.join(fc, 'main.js'), COUNTER('flashcards') + OPEN_RUNS + fs.readFileSync(path.join(PLUGIN_SRC, 'main.js'), 'utf8'))
  for (const d of ['skills', 'spaces']) if (fs.existsSync(path.join(PLUGIN_SRC, d))) fs.cpSync(path.join(PLUGIN_SRC, d), path.join(fc, d), { recursive: true })
  // 探针:普通插件,一条命令弹插件右键菜单
  const probe = path.join(plugins, PROBE)
  fs.mkdirSync(probe, { recursive: true })
  fs.writeFileSync(path.join(probe, 'manifest.json'), JSON.stringify({ id: PROBE, name: 'Smoke probe', version: '1.0.0', apiVersion: 1, main: 'main.js', description: 'addon-smoke fixture' }))
  fs.writeFileSync(path.join(probe, 'main.js'), `${COUNTER(PROBE)}
const s = globalThis.__addonSmoke
ctx.registerCommand({ id: 'smoke-menu', title: 'Smoke probe menu', run() {
  s.menuOpened = (s.menuOpened || 0) + 1
  ctx.ui.contextMenu(260, 220, [{ label: 'Smoke probe item', run() { s.menuRan = (s.menuRan || 0) + 1 } }])
} })
`)
  // 最小拓展包:叠在闪卡上;setup 时记下 ctx.base / ctx.account 的样子
  const addon = path.join(plugins, ADDON)
  fs.mkdirSync(addon, { recursive: true })
  fs.writeFileSync(path.join(addon, 'manifest.json'), JSON.stringify({ id: ADDON, name: 'Add-on smoke', version: '0.0.1', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards' }, description: 'addon-smoke fixture' }))
  fs.writeFileSync(path.join(addon, 'main.js'), `${COUNTER(ADDON)}
const s = globalThis.__addonSmoke
const info = { hasBase: !!ctx.base, packageId: ctx.base && ctx.base.packageId, baseId: ctx.base && ctx.base.id, version: ctx.base && ctx.base.version,
  hasAccount: !!ctx.account, accountRequest: !!(ctx.account && 'request' in ctx.account) }
const cmd = s.cmd || (s.cmd = { before: 0, after: 0, receipts: [] })
try {
  ctx.base.commands.before('flashcards-open', () => { cmd.before++ })
  ctx.base.commands.after('flashcards-open', (args, receipt) => { cmd.after++; cmd.receipts.push(receipt === undefined ? 'undefined' : typeof receipt) })
  info.code = 'ok'
} catch (e) { info.code = e && e.code; info.message = String(e && e.message) }
s.addon = info
// 第 3 步:点名听三路;听到「复习完一轮」时读原插件的数据
s.heard = []
const note = (as) => (e) => s.heard.push({ as, route: e.route, name: e.name, detail: e.detail, count: e.count })
try {
  ctx.base.on('activity:review', async (e) => {
    note('activity:review')(e)
    const r = s.read = {}
    try { r.decks = await ctx.base.files('**/*.deck.md'); r.hasCard = !!r.decks[0] && String(await ctx.app.readFile(r.decks[0])).includes('Question 1') } catch (err) { r.filesError = String(err && err.message) }
    try { await ctx.base.data.read(); r.data = 'read' } catch (err) { r.data = (err && err.code) + ':' + (err && err.reason) }
  })
  ctx.base.on('achievement:review', note('achievement:review'))
  ctx.base.on('file:**/*.deck.md', note('file:**/*.deck.md'))
  info.listen = 'ok'
} catch (e) { info.listen = String(e && e.message) }
// 第 5 步:再接一步在「打开复习台」后面;globalThis.__addonSmokeBoom 开着时异步抛错(S11 真的连错三次)
try { ctx.base.commands.after('flashcards-open', async () => { s.afterRan = (s.afterRan || 0) + 1; if (globalThis.__addonSmokeBoom) throw new Error('smoke boom') }); s.addonAfter = 'ok' } catch (e) { s.addonAfter = e && e.code || String(e) }
return () => { s.down[${JSON.stringify(ADDON)}] = (s.down[${JSON.stringify(ADDON)}] || 0) + 1; s.order.push('down:${ADDON}') }
`)
  // 第二个拓展(第 5 步:排序、只跑原版停两个、熔断只停责任拓展)
  const addon2 = path.join(plugins, ADDON2)
  fs.mkdirSync(addon2, { recursive: true })
  fs.writeFileSync(path.join(addon2, 'manifest.json'), JSON.stringify({ id: ADDON2, name: 'Add-on smoke two', version: '0.0.1', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards' }, description: 'addon-smoke fixture' }))
  fs.writeFileSync(path.join(addon2, 'main.js'), `${COUNTER(ADDON2)}
const s = globalThis.__addonSmoke
try { ctx.base.commands.after('flashcards-from-note', () => {}); s.addon2After = 'ok' } catch (e) { s.addon2After = e && e.code || String(e) }
return () => { s.down[${JSON.stringify(ADDON2)}] = (s.down[${JSON.stringify(ADDON2)}] || 0) + 1; s.order.push('down:${ADDON2}') }
`)
  // 只有 manifest 的拓展:改名、换默认键、藏一条(没有 main.js,不写 main)
  const overlay = path.join(plugins, OVERLAY_ADDON)
  fs.mkdirSync(overlay, { recursive: true })
  fs.writeFileSync(path.join(overlay, 'manifest.json'), JSON.stringify({
    id: OVERLAY_ADDON, name: 'Add-on overlay smoke', version: '0.0.1', apiVersion: 2, extends: { id: 'flashcards' }, description: 'addon-smoke fixture (no code)',
    overlay: { commands: { 'flashcards-open': { title: RENAMED, hotkey: 'Mod+Shift+F9' }, 'flashcards-from-note': { hidden: true } } },
  }))
  // 智库:一个卡组(闪卡评分时把进度写回这个文件)
  const vault = path.join(home, 'vault')
  const work = path.join(vault, 'Plugins', 'flashcards')
  fs.mkdirSync(work, { recursive: true })
  const deckRel = 'Plugins/flashcards/Smoke.deck.md'
  const lines = ['---', 'deck: Smoke', 'fsrs: {}', '---', '']
  for (let i = 1; i <= 5; i++) lines.push(`<!-- card:c${i} -->`, `Q: Question ${i}`, `A: Answer ${i}`, '')
  fs.writeFileSync(path.join(vault, deckRel), lines.join('\n'))
  fs.writeFileSync(path.join(work, '.deck-index.json'), JSON.stringify({ decks: [{ path: deckRel, name: 'Smoke', cards: 5, due: 0, fresh: 5, nextDue: null, touched: Date.now() }] }, null, 2))
  // 闪卡另存的那份 JSON(第 3 步 L6:本机做的拓展读它)。多一个闪卡不认的键不影响它(它只认 lastNudgeDate,要提醒时才存)
  fs.mkdirSync(path.join(home, 'plugins-data'), { recursive: true })
  fs.writeFileSync(path.join(home, 'plugins-data', 'flashcards.json'), JSON.stringify({ smoke: 'base-json' }))
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  return { vault, deck: path.join(vault, deckRel), udDev }
}

function writeShellConfig(udDev, stubUrl, addonsOn, extra = {}) {
  fs.writeFileSync(path.join(udDev, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stubUrl, token: 'addon-smoke', pluginAddonsEnabled: addonsOn, ...extra }))
}

function launchDesktop(root, home, stub, lang, extraEnv) {
  return electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, `--lang=${lang}`, '--use-mock-keychain', root],
    cwd: root,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, ...extraEnv },
  })
}

async function readyDesktop(app) {
  const win = await app.firstWindow({ timeout: 90000 })
  const errors = []
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await win.waitForSelector('#root', { timeout: 40_000 })
  const onboarded = await skipOnboarding(win)
  await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
  await win.waitForTimeout(1500)
  return { app, win, errors, onboarded }
}

async function launch(root, home, stub, lang = 'zh-CN', extraEnv = {}) {
  return readyDesktop(await launchDesktop(root, home, stub, lang, extraEnv))
}

const smoke = (win) => win.evaluate(() => JSON.parse(JSON.stringify(globalThis.__addonSmoke || { up: {}, down: {}, order: [] })))
const listPlugins = (win) => win.evaluate(async () => (await window.amadeus.listPlugins()).map((p) => ({
  id: p.id, dir: p.dir, version: p.version, blocked: p.blocked ?? null, blockedReason: p.blockedReason ?? null, hasCode: !!p.code, extends: p.extends ?? null,
})).sort((a, b) => a.id.localeCompare(b.id)))

/** 命令面板跑一条命令(按标题搜),等 `until` 成立;面板偶尔第一下没接住键,重试两次。 */
async function runPalette(win, query, until) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await win.keyboard.press('Meta+K')
    await win.waitForTimeout(500)
    await win.keyboard.type(query, { delay: 20 })
    await win.waitForTimeout(700)
    await win.keyboard.press('Enter')
    if (await waitFor(until, 8000)) return true
    await win.keyboard.press('Escape').catch(() => {})
    await win.waitForTimeout(800)
  }
  return false
}

/** 命令面板里闪卡的那几行(按关键词 flashcards 搜):engine id → { 标题, 键 }。读完关掉面板。 */
async function paletteRows(win) {
  await win.keyboard.press('Escape').catch(() => {})
  let rows = null
  for (let attempt = 0; attempt < 3 && !rows; attempt++) {
    await win.keyboard.press('Meta+K')
    await win.waitForTimeout(500)
    await win.keyboard.type('flashcards', { delay: 20 })
    await win.waitForTimeout(700)
    const got = await win.evaluate(() => Object.fromEntries([...document.querySelectorAll('.cmd-item[data-command-id^="amadeus:flashcards:"]')].map((el) => [
      el.getAttribute('data-command-id'),
      { title: el.querySelector('.cmd-title-text')?.textContent ?? '', hotkey: el.querySelector('.cmd-hotkey')?.textContent ?? '' },
    ])))
    await win.keyboard.press('Escape').catch(() => {})
    await win.waitForTimeout(300)
    if (got[OPEN_CMD]) rows = got
  }
  return rows || {}
}

async function openSettings(app, win, tab) {
  await win.evaluate((tab) => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab, n: Date.now() } }), tab)
  let fl
  await waitFor(async () => { fl = app.windows().find((p) => p.url().includes('window=floating')); return !!fl }, 10000)
  if (!fl) throw new Error('settings floating window missing')
  return fl
}

async function pluginCards(fl) {
  await fl.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
  await fl.waitForSelector('[data-plugin-id="flashcards"]', { timeout: 30000 })
  await fl.waitForTimeout(500)
  return fl.evaluate(() => [...document.querySelectorAll('.plugin-card[data-plugin-id]')].map((el) => ({
    id: el.getAttribute('data-plugin-id'),
    blocked: el.classList.contains('plugin-card--blocked'),
    switch: el.querySelector('[data-plugin-switch]')?.getAttribute('aria-checked') ?? null,
    text: (el.innerText || '').replace(/\s+/g, ' ').trim(),
  })).sort((a, b) => a.id.localeCompare(b.id)))
}

/** 复习台里把卡一张张翻面、评「简单」(4:下次在几天后,不在本节重现),直到这一轮做完(复习台不再有翻面按钮)。返回评了几张。 */
async function reviewRound(win, max = 8) {
  let rated = 0
  for (; rated < max; rated++) {
    // 限定在闪卡的视图宿主里:同窗还挂着旧日历(根也叫 .fc-root)时,FC_ROOT.first() 可能落在日历的根上
    const flip = win.locator(`${VIEW_HOST} ${FC_ROOT} .fc-flip .fc-btn`)
    if (!(await waitFor(async () => (await flip.count()) > 0, rated ? 4000 : 15000))) break
    await flip.first().click()
    await win.waitForSelector(`${VIEW_HOST} ${FC_ROOT} .fc-rate`, { timeout: 5000 }).catch(() => {})
    await win.locator(`${VIEW_HOST} ${FC_ROOT}`).first().press('4')
    await win.waitForTimeout(400)
  }
  return rated
}
/** 活动日志(TANGU_HOME/activity/*.log)里闪卡记的 review 行。 */
const reviewLines = (home) => {
  const dir = path.join(home, 'activity')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n')).filter((l) => / plugin:flashcards:review(\s|$)/.test(l))
}

/** 报错里跟插件有关的(一行一条,去掉数字,便于和基线比)。 */
const norm = (e) => e.replace(/\d+/g, '#').replace(/\s+/g, ' ').slice(0, 200)

// ───────────────────────────── 关着 ─────────────────────────────
async function offHalf(root, label, addonsOn = NC === 'switch-on') { // 第 7 步旧版那次会传 true(旧版不认这个键)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  const fx = writeFixture(home)
  const stub = await startStubEngine({ sessions: [], messages: [] })
  writeShellConfig(fx.udDev, stub.url, addonsOn) // 负对照:「关着」那半其实写成开
  const snap = { label, root }
  let app
  try {
    const run = await launch(root, home, stub)
    app = run.app
    const { win } = run
    snap.onboarded = run.onboarded
    snap.list = await listPlugins(win)
    snap.smoke0 = await smoke(win)
    snap.palette = await paletteRows(win) // O9:拓展的改法没生效
    // 复习台(命令面板跑闪卡命令 → 插件视图)
    snap.viewOpened = await runPalette(win, '打开复习台', async () => (await win.locator(`${VIEW_HOST} ${FC_ROOT} .fc-hdr`).count()) === 1)
    // 翻面 + 评分 → 闪卡经 ctx.app.writeFile 写回卡组文件
    const before = fs.readFileSync(fx.deck, 'utf8')
    snap.rated = await reviewRound(win) // 做完一轮(第 3 步:闪卡记一次活动;关着时拓展什么都收不到)
    snap.flipped = snap.rated > 0
    snap.wrote = await waitFor(() => fs.readFileSync(fx.deck, 'utf8') !== before, 10000)
    await waitFor(() => reviewLines(home).length > 0, 5000)
    snap.reviewLines = reviewLines(home).length
    snap.reviewCount = (reviewLines(home)[0] || '').match(/ count=(\d+)/)?.[1] ?? null // 这一行记的是几张(= 评成功、落了盘的张数)
    // 插件右键菜单(探针命令 → ctx.ui.contextMenu → 点一项)
    snap.menuShown = await runPalette(win, 'Smoke probe menu', async () => (await win.locator('.plugin-menu', { hasText: 'Smoke probe item' }).count()) > 0)
    if (snap.menuShown) await win.locator('.plugin-menu', { hasText: 'Smoke probe item' }).getByText('Smoke probe item').click()
    snap.menuClosed = snap.menuShown && await waitFor(async () => (await win.locator('.plugin-menu').count()) === 0, 3000)
    snap.smoke1 = await smoke(win)
    await win.screenshot({ path: path.join(OUT, `${label}-off-main.png`) }).catch(() => {})
    const fl = await openSettings(app, win, 'amadeus-plugins')
    snap.cards = await pluginCards(fl)
    await fl.screenshot({ path: path.join(OUT, `${label}-off-plugins.png`) }).catch(() => {})
    // 第 5 步的负对照:关着时闪卡详情页没有「拓展」一节、没有顶部提示,卡上没有「N 个拓展」
    snap.countLines = await fl.locator('[data-plugin-addons-count]').count()
    await fl.locator('.plugin-card[data-plugin-id="flashcards"] b').first().click()
    snap.detailShown = await waitFor(async () => (await fl.locator('[data-plugin-detail="flashcards"]').count()) === 1, 8000)
    await fl.waitForTimeout(400)
    snap.addonsSection = await fl.locator('[data-plugin-addons], [data-plugin-addons-notice], [data-plugin-addon-of]').count()
    await fl.screenshot({ path: path.join(OUT, `${label}-off-detail.png`) }).catch(() => {})
    snap.errors = [...new Set(run.errors.map(norm))]
  } finally {
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  return snap
}

function judgeOff(s) {
  const by = (id) => s.list.find((p) => p.id === id)
  check('O1 开关关着:应用起来、过了首启引导、工作区画出来', s.onboarded)
  const fc = by('flashcards'), probe = by(PROBE), ad = by(ADDON)
  check('O2 闪卡、探针照常装(没挡、发了代码);拓展包列成不兼容(blocked api)、代码一行没读',
    fc && !fc.blocked && fc.hasCode && probe && !probe.blocked && probe.hasCode && ad && ad.blocked === 'api' && !ad.hasCode,
    JSON.stringify({ flashcards: fc && [fc.blocked, fc.hasCode], probe: probe && [probe.blocked, probe.hasCode], addon: ad && [ad.blocked, ad.hasCode, ad.blockedReason] }))
  check('O3 主窗口:闪卡、探针各 setup 一次,拓展的代码没跑', s.smoke0.up.flashcards === 1 && s.smoke0.up[PROBE] === 1 && !s.smoke0.up[ADDON] && !s.smoke1.addon,
    JSON.stringify(s.smoke1.up))
  check('O4 命令面板跑闪卡命令 → 复习台(插件视图)打开', s.viewOpened)
  check('O5 翻面评分 → 闪卡经 ctx.app.writeFile 写回卡组文件', s.flipped && s.wrote, JSON.stringify({ flipped: s.flipped, wrote: s.wrote }))
  check('O6 命令面板跑探针命令 → 插件右键菜单弹出、点一项回调跑了一次、菜单收起', s.menuShown && s.smoke1.menuRan === 1 && s.menuClosed, JSON.stringify({ shown: s.menuShown, ran: s.smoke1.menuRan, closed: s.menuClosed }))
  const card = s.cards.find((c) => c.id === ADDON)
  check('O7 设置 › 插件:拓展那张卡挡下、写着与当前应用不兼容;闪卡那张开着', card && card.blocked && /不兼容|incompatible/.test(card.text) && s.cards.find((c) => c.id === 'flashcards')?.switch === 'true',
    card && card.text)
  check('SO 关着(负对照):闪卡详情页里没有「拓展」一节和提示,插件卡上没有「N 个拓展」', s.detailShown && s.addonsSection === 0 && s.countLines === 0,
    JSON.stringify({ detail: s.detailShown, section: s.addonsSection, countLines: s.countLines }))
  const pluginErrors = s.errors.filter((e) => /plugin|插件|addon|flashcard|smoke|extends/i.test(e))
  check('O8 主窗口没有跟插件有关的报错', pluginErrors.length === 0, pluginErrors.join(' / ') || `(其余报错 ${s.errors.length} 条)`)
  const ov = by(OVERLAY_ADDON), open = s.palette[OPEN_CMD]
  check('O9 关着(命令拓展的负对照):只有 manifest 的拓展也列成不兼容;命令面板里「打开复习台」是原名、没有拓展给的键,「从当前笔记生成卡组」还在;跑过一次也没经过拓展',
    ov && ov.blocked === 'api' && !ov.hasCode && originalOpen(open) && !!s.palette[NOTE_CMD] && s.smoke1.openRuns >= 1 && !s.smoke1.cmd,
    JSON.stringify({ overlayAddon: ov && [ov.blocked, ov.hasCode], palette: s.palette, openRuns: s.smoke1.openRuns, cmd: s.smoke1.cmd ?? null }))
  check('LO 关着(第 3 步的负对照):同样做完一轮复习,闪卡照样记了一行活动,拓展没起来、什么都没收到也没读',
    s.rated === 5 && s.reviewLines === 1 && s.reviewCount === '5' && !s.smoke1.heard && !s.smoke1.read, JSON.stringify({ rated: s.rated, reviewLines: s.reviewLines, reviewCount: s.reviewCount, heard: s.smoke1.heard, read: s.smoke1.read }))
}

function compareBaseline(base, cur) {
  // B1 compares id, directory, version, blocked state and code presence in list order.
  const strip = (list) => list.map(({ extends: _e, blockedReason: _r, ...rest }) => rest)
  const baseline = strip(base.list), current = strip(cur.list)
  // The log truncates details at 300 characters. Show the first difference, not the common prefix.
  let index = 0
  while (index < baseline.length && JSON.stringify(baseline[index]) === JSON.stringify(current[index])) index++
  const same = index === baseline.length && index === current.length
  check('B1 关着:插件列表(id / 目录 / 版本 / 挡没挡 / 有没有代码)和基线逐项相同', same,
    same ? `${index} plugins` : JSON.stringify({ index, base: baseline[index] ?? null, cur: current[index] ?? null }))
  check('B2 关着:设置页插件卡(id / 挡没挡 / 开关 / 文字)和基线逐项相同', JSON.stringify(base.cards) === JSON.stringify(cur.cards),
    JSON.stringify({ base: base.cards, cur: cur.cards }).slice(0, 600))
  check('B3 关着:主窗口各插件 setup 次数、菜单 / 写文件结果和基线相同',
    JSON.stringify([base.smoke1.up, base.smoke1.menuRan, base.menuClosed, base.wrote, base.viewOpened]) === JSON.stringify([cur.smoke1.up, cur.smoke1.menuRan, cur.menuClosed, cur.wrote, cur.viewOpened]),
    JSON.stringify({ base: base.smoke1.up, cur: cur.smoke1.up }))
  const fresh = cur.errors.filter((e) => !base.errors.includes(e))
  check('B4 关着:主窗口没有基线里没有的报错', fresh.length === 0, fresh.join(' / ') || `(两边都有的 ${cur.errors.length} 条)`)
}

// ───────────────────────────── 开着 ─────────────────────────────
async function bootDefaults(root) {
  const cases = [
    { id: 'DF1', shell: undefined, enabled: true, name: 'new desktop defaults to on' },
    { id: 'DF2', shell: '{"mode":"managed","pluginAddonsEnabled":true}', enabled: true, name: 'a previously enabled choice stays on' },
    { id: 'DF3', shell: '{truncated', enabled: false, name: 'damaged desktop configuration is preserved and add-ons stay off' },
  ]
  for (const scenario of cases) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addons-defaults-'))
    const userdata = path.join(home, 'userdata')
    const config = path.join(`${userdata}-dev`, 'tangu-desktop-config.json')
    let app
    try {
      if (scenario.shell !== undefined) {
        fs.mkdirSync(path.dirname(config), { recursive: true })
        fs.writeFileSync(config, scenario.shell)
      }
      const engineConfig = path.join(home, 'config.json')
      const localUrl = 'http://127.0.0.1:1'
      if (!scenario.enabled) {
        fs.writeFileSync(engineConfig, JSON.stringify({ cloud: { url: localUrl, token: 'legacy-fixture' } }))
      }
      app = await electron.launch({
        args: [`--user-data-dir=${userdata}`, '--use-mock-keychain', root],
        cwd: root,
        env: { ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: localUrl, TANGU_BACKEND_URL: localUrl },
      })
      const win = await app.firstWindow({ timeout: 90000 })
      await win.waitForFunction(() => !!window.tangu?.pluginAddonsEnabled)
      const values = await win.evaluate(async () => ({
        boot: window.tangu.pluginAddonsEnabled(),
        saved: (await window.tangu.getConfig()).pluginAddonsEnabled,
      }))
      check(`${scenario.id} ${scenario.name}`, values.boot === scenario.enabled && values.saved === scenario.enabled
        && (scenario.shell === undefined ? !fs.existsSync(config) : fs.readFileSync(config, 'utf8') === scenario.shell), JSON.stringify(values))
      if (!scenario.enabled) {
        const failed = await win.evaluate(() => window.tangu.setConfig({ pluginAddonsEnabled: true }).then(() => false, () => true))
        check('DF4 a failed read cannot be turned into a new preference', failed && fs.readFileSync(config, 'utf8') === scenario.shell)
        const auth = path.join(home, 'auth.json')
        check('DF6 legacy engine credentials migrate even when the desktop config is unreadable',
          fs.existsSync(auth) && JSON.parse(fs.readFileSync(auth, 'utf8')).token === 'legacy-fixture'
          && !('token' in JSON.parse(fs.readFileSync(engineConfig, 'utf8')).cloud))
      }
    } finally {
      if (app) await app.close().catch(() => {})
      if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
    }
  }
}

async function onHalf(root) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  const fx = writeFixture(home)
  const stub = await startStubEngine({ sessions: [], messages: [] })
  writeShellConfig(fx.udDev, stub.url, undefined)
  let app
  try {
    let run = await launch(root, home, stub)
    app = run.app
    let win = run.win
    const list = await listPlugins(win)
    const ad = list.find((p) => p.id === ADDON)
    check('N1 开关开着:拓展包装上(没挡、发了代码),extends 原样带出', ad && !ad.blocked && ad.hasCode && JSON.stringify(ad.extends) === JSON.stringify([{ id: 'flashcards' }]), JSON.stringify(ad))
    let s = await smoke(win)
    const iFc = s.order.indexOf('up:flashcards'), iAd = s.order.indexOf(`up:${ADDON}`)
    check('N2 拓展排在闪卡之后装上;两者各 setup 一次', iFc >= 0 && iAd > iFc && s.up.flashcards === 1 && s.up[ADDON] === 1, JSON.stringify(s.order))
    check('N3 ctx.base 认得闪卡(包名 / 运行身份 / 版本);ctx.base.commands.before / after 接得上;ctx.account 上没有 request',
      s.addon && s.addon.hasBase && s.addon.packageId === 'flashcards' && s.addon.baseId === 'flashcards' && s.addon.version && s.addon.code === 'ok' && !s.addon.accountRequest,
      JSON.stringify(s.addon))
    // ── 命令(第 2 步)──
    const ov = list.find((p) => p.id === OVERLAY_ADDON)
    let pal = await paletteRows(win)
    check('C1 只有 manifest 的拓展装上(代码为空);命令面板里「打开复习台」改了名、默认键换成 ⌘⇧F9,「从当前笔记生成卡组」藏起来了',
      ov && !ov.blocked && !ov.hasCode && pal[OPEN_CMD]?.title === RENAMED.zh && /F9/.test(pal[OPEN_CMD]?.hotkey || '') && !pal[NOTE_CMD],
      JSON.stringify({ overlayAddon: ov && [ov.blocked, ov.hasCode], palette: pal }))
    const viewOpen = async () => (await win.locator(`${VIEW_HOST} ${FC_ROOT}`).count()) === 1
    const byPalette = await runPalette(win, RENAMED.zh, viewOpen)
    const afterPalette = await waitFor(async () => (await smoke(win)).cmd?.after === 1, 5000)
    s = await smoke(win)
    check('C2 命令面板按新名字跑:复习台打开,前面问了一句、原动作跑一次、后面接了一步(回执交到后面那一步)',
      byPalette && afterPalette && s.cmd.before === 1 && s.openRuns === 1 && s.cmd.after === 1 && s.cmd.receipts[0] === 'undefined', JSON.stringify({ ...s.cmd, openRuns: s.openRuns }))
    await win.keyboard.press('Meta+Shift+F9')
    const afterKey = await waitFor(async () => (await smoke(win)).cmd?.after === 2, 5000)
    s = await smoke(win)
    check('C3 按新默认键 ⌘⇧F9 跑同一条命令:原动作和前后两步再各跑一次', afterKey && s.cmd.before === 2 && s.openRuns === 2 && s.cmd.after === 2, JSON.stringify({ ...s.cmd, openRuns: s.openRuns }))
    // 复习台开着,给它的元素做个记号:拓展开关之后还是同一个元素 = 标签页没被关掉重开
    const opened = await runPalette(win, '打开复习台', async () => (await win.locator(`${VIEW_HOST} ${FC_ROOT}`).count()) === 1)
    if (opened) await win.evaluate((sel) => { document.querySelector(sel).dataset.smokeMark = 'kept' }, VIEW_HOST)
    const kept = () => win.evaluate((sel) => document.querySelector(sel)?.dataset.smokeMark === 'kept', VIEW_HOST)
    check('N4 复习台打开', opened)

    // 第 3 步:做完一轮复习 → 拓展听到的恰好是闪卡经宿主做成的那些事,听到活动时读到原插件的数据
    const rated = await reviewRound(win)
    const gotRead = await waitFor(async () => { const r = (await smoke(win)).read; return !!r && !!r.data }, 10000)
    await win.waitForTimeout(800) // 最后一张卡的成就 / 写文件那两封信也到齐
    s = await smoke(win)
    const by = (as) => (s.heard || []).filter((h) => h.as === as)
    const acts = by('activity:review'), achs = by('achievement:review'), files = by('file:**/*.deck.md')
    check('L1 点名听三路都登记上了(ctx.base.on 不抛)', s.addon && s.addon.listen === 'ok', s.addon && s.addon.listen)
    check(`L2 做完一轮(${rated} 张):活动「review」恰好收到一次(按批记、detail 是消毒后的 count),活动日志里也正好一行`,
      rated === 5 && acts.length === 1 && acts[0].route === 'activity' && acts[0].name === 'review' && acts[0].detail && acts[0].detail.count === '5' && reviewLines(home).length === 1 && / count=5(\s|$)/.test(reviewLines(home)[0]),
      JSON.stringify({ rated, acts, logLines: reviewLines(home).length }))
    check('L3 成就「review」每张卡一次(每次涨 1,点了名的只收 review);卡组文件每张卡写一次,名字是库内路径',
      achs.length === rated && achs.every((h) => h.name === 'review' && h.count === 1) && files.length === rated && files.every((h) => h.name === 'Plugins/flashcards/Smoke.deck.md') ,
      JSON.stringify({ achs: achs.length, files: files.length, total: (s.heard || []).length, names: [...new Set(files.map((h) => h.name))] }))
    check('L4 听到活动时读原插件的数据:ctx.base.files 找到卡组、读得到卡片;不是本机做的 → 另存的 JSON 被拒(addon-data-denied:not-local)',
      gotRead && s.read && JSON.stringify(s.read.decks) === JSON.stringify(['Plugins/flashcards/Smoke.deck.md']) && s.read.hasCard === true && s.read.data === 'addon-data-denied:not-local',
      JSON.stringify(s.read))
    check('L5 复习台还是原来那个,闪卡没重起', await kept() && s.up.flashcards === 1, JSON.stringify({ up: s.up, kept: await kept() }))

    const fl = await openSettings(app, win, 'amadeus-plugins')
    const dialogs = []
    fl.on('dialog', (d) => { dialogs.push(d.message()); void d.accept() })
    await pluginCards(fl)
    const sw = (id) => fl.locator(`.plugin-card[data-plugin-id="${id}"] [data-plugin-switch]`)
    // 拓展停用 → 只有它停
    await sw(ADDON).click()
    const addonDown = await waitFor(async () => (await smoke(win)).down[ADDON] === 1)
    s = await smoke(win)
    check('N5 停用拓展:它停了;闪卡 setup 次数不变、复习台还是原来那个', addonDown && s.up.flashcards === 1 && await kept(), JSON.stringify({ up: s.up, down: s.down, kept: await kept() }))
    const s4 = await smoke(win)
    const cmdBefore = JSON.stringify(s4.cmd)
    await win.bringToFront().catch(() => {})
    await win.keyboard.press('Meta+Shift+F9') // 改样子的拓展还开着,新默认键还在
    const ranAgain = await waitFor(async () => (await smoke(win)).openRuns === s4.openRuns + 1, 5000)
    await win.waitForTimeout(800)
    const cmdAfter = JSON.stringify((await smoke(win)).cmd)
    check('C4 停用接前后步的拓展后再跑这条命令:原动作照跑一次,不再经过它(前后两步的次数不变)', ranAgain && cmdBefore === cmdAfter && s4.cmd?.before >= 2,
      `${cmdBefore} → ${cmdAfter}, openRuns ${s4.openRuns} → ${(await smoke(win)).openRuns}`)
    // 拓展重新启用 → 只有它起
    await sw(ADDON).click()
    const addonUp = await waitFor(async () => (await smoke(win)).up[ADDON] === 2)
    s = await smoke(win)
    check('N6 重新启用拓展:它起了;闪卡 setup 次数不变、复习台还是原来那个', addonUp && s.up.flashcards === 1 && await kept(), JSON.stringify({ up: s.up, kept: await kept() }))
    await sw(OVERLAY_ADDON).click()
    await win.bringToFront().catch(() => {})
    let back = false
    await waitFor(async () => { pal = await paletteRows(win); back = originalOpen(pal[OPEN_CMD]) && !!pal[NOTE_CMD]; return back }, 10000, 800)
    s = await smoke(win)
    check('C5 停用改样子的拓展:「打开复习台」回到原名、没有拓展给的键、藏起来的那条回来了;闪卡 setup 次数不变',
      back && s.up.flashcards === 1, JSON.stringify({ palette: pal, up: s.up }))
    // 停用闪卡 → 先问(点名拓展),拓展跟着停
    await sw('flashcards').click()
    const followDown = await waitFor(async () => (await smoke(win)).down[ADDON] === 2)
    check('N7 停用闪卡:先问一句并点名拓展,拓展跟着停', followDown && dialogs.some((m) => m.includes('Add-on smoke')), JSON.stringify({ dialogs, down: (await smoke(win)).down }))
    // 重新启用闪卡 → 闪卡先起、拓展跟着起
    await sw('flashcards').click()
    const followUp = await waitFor(async () => { const x = await smoke(win); return x.up.flashcards === 2 && x.up[ADDON] === 3 })
    s = await smoke(win)
    const tail = s.order.filter((e) => e.startsWith('up:flashcards') || e === `up:${ADDON}`).slice(-2)
    check('N8 重新启用闪卡:闪卡先起、拓展跟着起', followUp && JSON.stringify(tail) === JSON.stringify(['up:flashcards', `up:${ADDON}`]), JSON.stringify(s.order))
    await settingsSection(app, win, fl)
    await fl.close().catch(() => {})

    // 第 3 步 L6:本机做的拓展(造物里的开发副本)读得到闪卡另存的那份 JSON,读完文件逐字节不变
    const jsonFile = path.join(home, 'plugins-data', 'flashcards.json')
    const jsonBefore = fs.readFileSync(jsonFile, 'utf8')
    let local = null, localErr = null
    try {
      const made = await win.evaluate(() => window.tangu.productsCreate('addon-local'))
      fs.writeFileSync(path.join(made.dir, 'manifest.json'), JSON.stringify({ id: 'addon-local', name: 'Add-on local', version: '0.0.1', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards' } }))
      fs.writeFileSync(path.join(made.dir, 'main.js'), `const s = globalThis.__addonSmoke; s.local = { up: (s.local && s.local.up || 0) + 1 }
ctx.base.data.read().then((d) => { s.local.data = d && d.smoke }, (e) => { s.local.data = 'error:' + (e && e.code) + ':' + (e && e.reason) })
`)
      const prod = await win.evaluate((dir) => window.tangu.productsEnsure(dir), made.dir)
      await win.evaluate((id) => window.tangu.productsUpdate(id, { devLoad: true }), prod.id)
      await waitFor(async () => { const l = (await smoke(win)).local; return !!l && l.data !== undefined }, 20000)
      local = (await smoke(win)).local
    } catch (e) { localErr = String(e && e.message) }
    check('L6 本机做的拓展(造物里建项目、在 Forsion 中加载)读得到闪卡另存的那份 JSON;读完那份文件逐字节不变',
      local && local.data === 'base-json' && fs.readFileSync(jsonFile, 'utf8') === jsonBefore, JSON.stringify({ local, localErr }))

    // 设置 › 插件 › 已安装插件:那一行(中文)在、开着;拨掉 → 提示重启生效、配置落盘
    await win.evaluate(() => window.tangu.setConfig({ closeAction: 'quit' }))
    const diskConfigPath = path.join(fx.udDev, 'tangu-desktop-config.json')
    check('DF5 saving an unrelated preference leaves the upgraded add-on default implicit',
      !('pluginAddonsEnabled' in JSON.parse(fs.readFileSync(diskConfigPath, 'utf8'))))
    const adv = await openSettings(app, win, 'amadeus-plugins/pl-forsion')
    const row = adv.locator('[data-setting-anchor="plugin-addons"]')
    const rowOk = await waitFor(async () => (await row.count()) === 1, 10000)
    const zhText = rowOk ? (await row.innerText()).replace(/\s+/g, ' ') : ''
    const zhOn = rowOk ? await row.locator('[data-plugin-addons-switch]').getAttribute('aria-checked') : null
    // 没拨过:说明末尾是「重启 Forsion 后生效。」;拨过之后换成「已更改，重启 Forsion 后生效。」(不叠两遍)
    const noteBefore = /重启 Forsion 后生效/.test(zhText) && !zhText.includes('已更改')
    if (rowOk) await row.locator('[data-plugin-addons-switch]').click()
    const restartZh = noteBefore && await waitFor(async () => { const x = await row.innerText(); return x.includes('已更改，重启 Forsion 后生效') && x.split('重启 Forsion 后生效').length === 2 }, 5000)
    const zhAfter = rowOk ? await row.locator('[data-plugin-addons-switch]').getAttribute('aria-checked') : null
    const saved = await win.evaluate(async () => (await window.tangu.getConfig()).pluginAddonsEnabled)
    const currentBoot = await win.evaluate(() => window.tangu.pluginAddonsEnabled())
    check('N9 设置 › 插件 › 已安装插件:开关默认开，关闭提示重启，当前会话仍开着',
      rowOk && zhText.includes('插件拓展') && !zhText.includes('开发中') && zhOn === 'true'
      && restartZh && zhAfter === 'false' && saved === false && currentBoot === true
      && JSON.parse(fs.readFileSync(diskConfigPath, 'utf8')).pluginAddonsEnabled === false,
      JSON.stringify({ zhText, zhOn, zhAfter, restartZh, saved, currentBoot }))
    await adv.waitForTimeout(600)
    await adv.screenshot({ path: path.join(OUT, 'addon-setting-zh.png') }).catch(() => {})
    // 界面语言手选成英文(落在同一份配置里),重启
    await win.evaluate(() => localStorage.setItem('tangu_locale', 'en'))
    await app.close().catch(() => {})
    app = null
    run = await launch(root, home, stub, 'en-US')
    app = run.app
    win = run.win
    const list2 = await listPlugins(win)
    const ad2 = list2.find((p) => p.id === ADDON)
    s = await smoke(win)
    check('N10 重启后拨掉的生效:拓展挡下(blocked api)、代码没跑;闪卡照常', ad2 && ad2.blocked === 'api' && !ad2.hasCode && s.up.flashcards === 1 && !s.up[ADDON], JSON.stringify({ addon: ad2, up: s.up }))
    const adv2 = await openSettings(app, win, 'amadeus-plugins/pl-forsion')
    const row2 = adv2.locator('[data-setting-anchor="plugin-addons"]')
    const row2Ok = await waitFor(async () => (await row2.count()) === 1, 10000)
    const enText = row2Ok ? (await row2.innerText()).replace(/\s+/g, ' ') : ''
    const enOff = row2Ok ? await row2.locator('[data-plugin-addons-switch]').getAttribute('aria-checked') : null
    const noteBeforeEn = enText.includes('Takes effect after you restart Forsion.') && !enText.includes('Restart Forsion to apply.')
    if (row2Ok) await row2.locator('[data-plugin-addons-switch]').click()
    const restartEn = noteBeforeEn && await waitFor(async () => { const x = await row2.innerText(); return x.includes('Changed. Restart Forsion to apply.') && !x.includes('Takes effect after you restart Forsion.') }, 5000)
    const enAfter = row2Ok ? await row2.locator('[data-plugin-addons-switch]').getAttribute('aria-checked') : null
    check('N11 英文界面:「Plugin add-ons」一行在、关着、说明是英文;拨开提示 "Restart Forsion to apply."',
      row2Ok && enText.includes('Plugin add-ons') && !/[一-鿿]/.test(enText) && enOff === 'false' && restartEn && enAfter === 'true', JSON.stringify({ enText, enOff, enAfter, restartEn }))
    await adv2.waitForTimeout(600)
    await adv2.screenshot({ path: path.join(OUT, 'addon-setting-en.png') }).catch(() => {})
  } finally {
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
}

// ───────────────────────────── 第 5 步:设置页 ─────────────────────────────
const KEY = 'forsion.pluginAddons.v1' // 只跑原版、排序
const HOLD_PREFIX = 'forsion.pluginAddons.hold.' // 熔断停住:一个拓展一条
/** 第 2 期第 1 步(addons/surface.ts):原插件「拓展面」按版本的快照、拓展上次体检的记录。 */
const SURFACE_KEY = 'forsion.pluginAddons.surface.v1.flashcards'
const CHECKED_PREFIX = 'forsion.pluginAddons.checked.v1.'
/** 在 N8 之后跑:闪卡上挂着 ADDON(接命令前后 + 听事)、ADDON2、OVERLAY_ADDON(C5 停用了,开关关着)。 */
async function settingsSection(app, win, fl) {
  const up = async (id) => (await smoke(win)).up[id] || 0
  const down = async (id) => (await smoke(win)).down[id] || 0
  const row = (id) => fl.locator(`[data-setting-anchor="plugin-addon:${id}"]`)
  const rowSwitch = (id) => row(id).locator('[data-plugin-switch]')
  const rowText = async (id) => ((await row(id).innerText().catch(() => '')) || '').replace(/\s+/g, ' ')
  const faded = async (id) => /plugin-addon-row--faded/.test((await row(id).getAttribute('class').catch(() => '')) || '')
  // S1 原插件卡上「3 个拓展」
  await pluginCards(fl)
  const countLine = fl.locator('.plugin-card[data-plugin-id="flashcards"] [data-plugin-addons-count]')
  const countText = (await countLine.count()) ? (await countLine.innerText()).trim() : ''
  check('S1 原插件卡上一行「3 个拓展」;拓展自己的卡上没有', countText === '3 个拓展'
    && (await fl.locator(`.plugin-card[data-plugin-id="${ADDON}"] [data-plugin-addons-count]`).count()) === 0, countText)
  // 拓展自己的详情页:说它叠在谁上面,没有「拓展」一节
  await fl.locator(`.plugin-card[data-plugin-id="${ADDON}"] b`).first().click()
  await waitFor(async () => (await fl.locator(`[data-plugin-detail="${ADDON}"]`).count()) === 1, 8000)
  const ofText = (await fl.locator('[data-plugin-addon-of]').innerText().catch(() => '')).trim()
  check('S2 拓展自己的页:写明是「记忆闪卡」的拓展,没有「拓展」一节', ofText.includes('记忆闪卡') && (await fl.locator('[data-plugin-addons]').count()) === 0, ofText)
  await fl.locator('[data-plugin-back]').click()
  // 探针(没有拓展)的空状态
  await waitFor(async () => (await fl.locator(`.plugin-card[data-plugin-id="${PROBE}"]`).count()) === 1, 8000)
  await fl.locator(`.plugin-card[data-plugin-id="${PROBE}"] b`).first().click()
  const emptyOk = await waitFor(async () => (await fl.locator(`[data-plugin-addons="${PROBE}"] [data-setting-anchor="plugin-addons-empty"]`).count()) === 1, 8000)
  const emptyText = emptyOk ? (await fl.locator(`[data-plugin-addons="${PROBE}"]`).innerText()).replace(/\s+/g, ' ') : ''
  check('S3 没有拓展的插件:「拓展」一节是空状态', emptyOk && emptyText.includes('还没有拓展') && !(await fl.locator('[data-addon-original-only]').count()), emptyText)
  await fl.locator('[data-plugin-back]').click()
  // 闪卡详情页
  await waitFor(async () => (await fl.locator('.plugin-card[data-plugin-id="flashcards"]').count()) === 1, 8000)
  await fl.locator('.plugin-card[data-plugin-id="flashcards"] b').first().click()
  const sectionOk = await waitFor(async () => (await row(ADDON).count()) === 1 && (await row(ADDON2).count()) === 1 && (await row(OVERLAY_ADDON).count()) === 1, 8000)
  const overview = sectionOk ? (await fl.locator('[data-setting-anchor="plugin-addons-original-only"]').innerText()).replace(/\s+/g, ' ') : ''
  const t1 = await rowText(ADDON), t2 = await rowText(ADDON2), t3 = await rowText(OVERLAY_ADDON)
  check('S4 闪卡详情页「拓展」一节:总览「原版 x · 3 个拓展」+ 只跑原版;每行名字、来源「我做的」;开着的开关开着、C5 停用的那个写「关着」;正常时没有状态标签',
    sectionOk && /原版 \S+ · 3 个拓展/.test(overview) && overview.includes('只跑原版') && t1.includes('Add-on smoke') && t1.includes('我做的') && t2.includes('Add-on smoke two')
      && t3.includes('Add-on overlay smoke') && t3.includes('关着') && await rowSwitch(ADDON).getAttribute('aria-checked') === 'true' && await rowSwitch(OVERLAY_ADDON).getAttribute('aria-checked') === 'false'
      && (await fl.locator('[data-plugin-addons] [data-addon-state]').count()) === 0,
    JSON.stringify({ overview, t1, t2, t3 }))
  // 它碰了什么:直接读挂接表(第 2 步的命令前后、第 3 步的听事都登记在里面)
  const touched = (await fl.locator(`[data-addon-touched="${ADDON}"]`).innerText().catch(() => '')).trim()
  const touched2 = (await fl.locator(`[data-addon-touched="${ADDON2}"]`).innerText().catch(() => '')).trim()
  check('S5 它碰了什么(读挂接表):拓展一「打开复习台」前面问一句、后面多做一步、听它记下「完成一轮复习」(闪卡 manifest 里的说明)、听成就、听写卡组;拓展二「从当前笔记生成卡组」后面多做一步;不露出信号的原名',
    /接在命令「[^」]*打开复习台」前面问一句/.test(touched) && /接在命令「[^」]*打开复习台」后面多做一步/.test(touched) && touched.includes('听它记下「完成一轮复习」')
      && touched.includes('听成就「review」') && touched.includes('听它写「**/*.deck.md」') && !/activity:|achievement:|file:/.test(touched)
      && /接在命令「[^」]*从当前笔记生成卡组」后面多做一步/.test(touched2),
    JSON.stringify({ touched, touched2 }))
  await fl.waitForTimeout(400)
  await fl.screenshot({ path: path.join(OUT, 'on-addons-light.png') }).catch(() => {})
  // 一行里关掉 / 打开:只有它停 / 起,原插件不重跑
  const fcUp = await up('flashcards'), d1 = await down(ADDON), u1 = await up(ADDON)
  await rowSwitch(ADDON).click()
  const offOk = await waitFor(async () => (await down(ADDON)) === d1 + 1)
  const offText = await rowText(ADDON)
  await rowSwitch(ADDON).click()
  const onOk = await waitFor(async () => (await up(ADDON)) === u1 + 1)
  check('S6 在「拓展」一节里关掉拓展:它停了、那一行写「关着」;再打开:它起了;闪卡没重跑',
    offOk && offText.includes('关着') && onOk && (await up('flashcards')) === fcUp, JSON.stringify({ offOk, offText, onOk, fc: await up('flashcards') }))
  // 只跑原版:开着的两个都停(主窗经 storage 事件跟上),开关一个不动;关掉两个都回来
  const da = await down(ADDON), db = await down(ADDON2), ua = await up(ADDON), ub = await up(ADDON2)
  await fl.locator('[data-addon-original-only]').click()
  const onlyDown = await waitFor(async () => (await down(ADDON)) === da + 1 && (await down(ADDON2)) === db + 1)
  const switchesKept = await rowSwitch(ADDON).getAttribute('aria-checked') === 'true' && await rowSwitch(ADDON2).getAttribute('aria-checked') === 'true'
    && await rowSwitch(OVERLAY_ADDON).getAttribute('aria-checked') === 'false'
  const fadedBoth = await faded(ADDON) && await faded(ADDON2)
  await fl.waitForTimeout(300)
  await fl.screenshot({ path: path.join(OUT, 'on-addons-original-only.png') }).catch(() => {})
  await fl.locator('[data-addon-original-only]').click()
  const onlyUp = await waitFor(async () => (await up(ADDON)) === ua + 1 && (await up(ADDON2)) === ub + 1)
  const overlayStillOff = (await up(OVERLAY_ADDON)) === 0 || await rowSwitch(OVERLAY_ADDON).getAttribute('aria-checked') === 'false'
  check('S7 只跑原版:开着的两个拓展都停了(主窗里也停了)、三个开关都没动、两行变灰;关掉:两个都回来,关着的那个还关着;闪卡没重跑',
    onlyDown && switchesKept && fadedBoth && onlyUp && overlayStillOff && !(await faded(ADDON)) && (await up('flashcards')) === fcUp,
    JSON.stringify({ onlyDown, switchesKept, fadedBoth, onlyUp, overlayStillOff }))
  // 排序:Alt+↑ 把第二行挪到第一行;再拖回去。顺序落盘(各窗口共用)
  const order = () => fl.evaluate(() => [...document.querySelectorAll('[data-setting-anchor^="plugin-addon:"]')].map((el) => el.getAttribute('data-setting-anchor').slice('plugin-addon:'.length)))
  const o0 = await order()
  const second = o0[1]
  const swapped = [o0[1], o0[0], ...o0.slice(2)]
  await fl.locator(`[data-addon-grip="${second}"]`).focus()
  await fl.keyboard.press('Alt+ArrowUp')
  const keyed = await waitFor(async () => JSON.stringify(await order()) === JSON.stringify(swapped), 4000)
  const savedKeyed = await win.evaluate((k) => JSON.parse(localStorage.getItem(k) || '{}').order?.flashcards, KEY)
  await fl.locator(`[data-addon-grip="${second}"]`).dragTo(row(o0[0]), { targetPosition: { x: 40, y: 40 } })
  const dragged = await waitFor(async () => JSON.stringify(await order()) === JSON.stringify(o0), 4000)
  check('S8 排序:Alt+↑ 挪到前面、拖动挪回去;顺序存进各窗口共用的记录', o0.length === 3 && keyed && dragged && JSON.stringify(savedKeyed) === JSON.stringify(swapped),
    JSON.stringify({ o0, keyed, dragged, savedKeyed, now: await order() }))
  // 熔断停住的样子:主窗写下停住记录(熔断写的就是这一份)并按 storage 事件对齐 → 主窗里它停了;设置里标签、提示、看报错、重新启用
  const dh = await down(ADDON), uh = await up(ADDON), d2 = await down(ADDON2)
  await win.evaluate(([k]) => {
    localStorage.setItem(k, JSON.stringify({ reason: 'faulted', version: '0.0.1', at: Date.now(), errors: ['smoke boom (1)', 'smoke boom (2)', 'smoke boom (3)'] }))
    window.dispatchEvent(new StorageEvent('storage', { key: k })) // 写的那个窗口自己收不到 storage 事件:替主窗补一次(熔断时它自己当场对齐)
  }, [`${HOLD_PREFIX}${ADDON}`])
  const heldDown = await waitFor(async () => (await down(ADDON)) === dh + 1)
  const badgeOk = await waitFor(async () => (await row(ADDON).locator('[data-addon-state="faulted"]').count()) === 1, 6000)
  const badgeText = badgeOk ? (await row(ADDON).locator('[data-addon-state="faulted"]').innerText()).trim() : ''
  const heldSwitch = await rowSwitch(ADDON).getAttribute('aria-checked')
  const notice = (await fl.locator('[data-plugin-addons-notice]').innerText().catch(() => '')).replace(/\s+/g, ' ')
  await fl.locator(`[data-addon-show-errors="${ADDON}"]`).click().catch(() => {})
  const errorsShown = (await fl.locator(`[data-addon-errors="${ADDON}"]`).innerText().catch(() => '')).includes('smoke boom (3)')
  await fl.waitForTimeout(300)
  await fl.screenshot({ path: path.join(OUT, 'on-addons-faulted-light.png') }).catch(() => {})
  check('S9 停住记录(各窗口共用)→ 主窗里拓展停了、另一个照常;设置里「已暂停 · 连续出错」、开关仍开着、顶部提示、看报错',
    heldDown && (await down(ADDON2)) === d2 && badgeText === '已暂停 · 连续出错' && heldSwitch === 'true' && notice.includes('1 分钟内出错 3 次') && notice.includes('记忆闪卡本身不受影响') && errorsShown,
    JSON.stringify({ heldDown, badgeText, heldSwitch, notice, errorsShown }))
  await fl.locator(`[data-addon-reenable="${ADDON}"]`).click()
  const reup = await waitFor(async () => (await up(ADDON)) === uh + 1)
  const cleared = await waitFor(async () => (await row(ADDON).locator('[data-addon-state]').count()) === 0 && (await fl.locator('[data-plugin-addons-notice]').count()) === 0, 4000)
  check('S10 点「重新启用」:主窗里它起来了,标签和提示没了', reup && cleared, JSON.stringify({ reup, cleared }))
  // S11 真的连错三次:拓展接在「打开复习台」后面那一步抛错(第 2 步派发时经 attribution 记账)→ 熔断只停它;重新启用回来
  const fc0 = await up('flashcards'), a0 = await down(ADDON), b0 = await down(ADDON2), ra = await up(ADDON)
  const ran0 = (await smoke(win)).afterRan || 0
  await win.evaluate(() => { globalThis.__addonSmokeBoom = true })
  await win.bringToFront().catch(() => {})
  const runs = []
  for (let i = 0; i < 3; i++) runs.push(await runPalette(win, '打开复习台', async () => ((await smoke(win)).afterRan || 0) >= ran0 + i + 1))
  const tripped = await waitFor(async () => (await down(ADDON)) === a0 + 1, 8000)
  const badge = await waitFor(async () => (await row(ADDON).locator('[data-addon-state="faulted"]').count()) === 1, 6000)
  const lastErr = (await rowText(ADDON))
  await win.evaluate(() => { globalThis.__addonSmokeBoom = false })
  const sideOk = (await down(ADDON2)) === b0 && (await up('flashcards')) === fc0 && await rowSwitch(ADDON).getAttribute('aria-checked') === 'true'
  await fl.locator(`[data-addon-reenable="${ADDON}"]`).click().catch(() => {})
  const backUp = await waitFor(async () => (await up(ADDON)) === ra + 1, 8000)
  const badgeGone = await waitFor(async () => (await row(ADDON).locator('[data-addon-state]').count()) === 0, 4000)
  check('S11 真的连错三次(接在「打开复习台」后面那一步抛错):只停责任拓展(另一个、闪卡照常,开关没动),设置里标签和最近的错出现;点「重新启用」它回来、标签没了',
    runs.every(Boolean) && tripped && badge && lastErr.includes('smoke boom') && sideOk && backUp && badgeGone,
    JSON.stringify({ runs, tripped, badge, lastErr, sideOk, backUp, badgeGone, afterRan: (await smoke(win)).afterRan - ran0 }))
  // 暗色、青绿(非缺省主题色)两张
  for (const [name, set] of [['dark', { mode: 'dark' }], ['teal', { mode: 'light', skin: 'teal' }]]) {
    await fl.evaluate((x) => { const el = document.documentElement; el.dataset.mode = x.mode; el.classList.toggle('dark', x.mode === 'dark'); if (x.skin) el.dataset.skin = x.skin }, set) // 明暗 = data-mode + .dark(theme/loader.ts)
    await fl.waitForTimeout(400)
    await fl.screenshot({ path: path.join(OUT, `on-addons-${name}.png`) }).catch(() => {})
  }
}

// ───────────────────────── 界面(第 4 步:锚点 · 菜单 · 样式) ─────────────────────────
// 方案第五节第 10 / 11 / 12 条在真应用里的那半(单测在 addons/view.test.ts、menu.test.ts、viewAnchors.test.ts):
//   U*  开关开着:真闪卡复习台加一个按钮,闪卡整块重画 ≥20 次按钮始终恰好一个、重新挂的次数 = 重画次数(页面里自己数,
//       不读宿主的计数)、逐帧采样没有一帧不是一个;on() 听得到「显示答案」并用 text() 读到那张卡;样式只在闪卡视图里生效;
//       React 画的视图(夹具自带 React)条件渲染 / 带 key 重排 20 次不报错、两个挂件始终各一个;打包过的首方插件(本地备份)
//       视图里挂一条说明;菜单按文字认(中英),界面实时切英文后仍加在对的菜单上、不加到别的菜单上;停用拓展后
//       文档里没有拓展的节点和样式、菜单原样、复习台的结构和视图根上的监听与开关关着那次相同。
//   UO* 开关关着(同一份夹具):拓展一行代码没跑,复习台重画后没有任何拓展节点、没有拓展样式、菜单原样。
//   负对照 --nc=ui-off:「开着」那次其实写成关 —— U1–U11 必须红(证明这些检查认得出拓展在不在)。
const UI_FC = 'addon-ui-fc', UI_REACT = 'addon-ui-react', UI_LB = 'addon-ui-lb', UI_BASE = 'ui-base'
const UI_ADDONS = [UI_FC, UI_REACT, UI_LB]
const LB_SRC = process.env.LOCAL_BACKUP_PLUGIN || [
  path.join(REPO, 'Forsion-Instrumentality-Project/forsion-plugin-local-backup'),
  path.join(REPO, '../Forsion-Instrumentality-Project/forsion-plugin-local-backup'),
  path.join(REPO, '../../Forsion-Instrumentality-Project/forsion-plugin-local-backup'),
].find((p) => fs.existsSync(path.join(p, 'manifest.json')))
const FLIPS = 10, REFRESHES = 10, REACT_STEPS = 20

/** 夹具自带的 React 视图 + 两个菜单(一个条目是 { zh, en },一个是插件自己按语言给的纯文字),esbuild 现打进 main.js。 */
function bundleUiBase(root) {
  const esbuild = require('esbuild')
  const src = `
import React from 'react'
import { createRoot } from 'react-dom/client'
const h = React.createElement
const lang = () => ((document.documentElement.lang || '').startsWith('en') ? 'en' : 'zh')
function Board() {
  const [n, setN] = React.useState(0)
  const items = n % 2 ? ['a', 'b', 'c'] : ['c', 'a', 'b']
  return h('div', { className: 'ub-root', style: { padding: 16 } },
    h('div', { className: 'ub-toolbar', style: { display: 'flex', gap: 8, alignItems: 'center' } },
      n % 3 === 0 ? h('b', null, 'count ' + n) : null,
      h('button', { className: 'ub-next', onClick: () => setN(n + 1) }, 'Next'),
      h('span', { className: 'ub-n' }, 'n=' + n)),
    h('ul', { className: 'ub-list' }, ...items.map((k) => h('li', { key: k }, k + n))),
    n % 4 === 3 ? null : h('p', { className: 'ub-tail' }, 'tail'))
}
ctx.registerView({ id: 'board', title: 'UI board', mount(el) { const r = createRoot(el); r.render(h(Board)); return () => queueMicrotask(() => r.unmount()) } })
ctx.registerCommand({ id: 'ui-base-open', title: 'UI base board', run: () => ctx.openView('board') })
ctx.registerCommand({ id: 'ui-base-deck-menu', title: 'UI base deck menu', run: () => ctx.ui.contextMenu(260, 220, [
  { label: { zh: '重命名', en: 'Rename' }, run() {} }, { label: { zh: '导出卡组', en: 'Export deck' }, run() {} }, { label: { zh: '删除', en: 'Delete' }, run() {} }]) })
ctx.registerCommand({ id: 'ui-base-card-menu', title: 'UI base card menu', run: () => ctx.ui.contextMenu(260, 220, lang() === 'zh'
  ? [{ label: '编辑', run() {} }, { label: '暂停', run() {} }, { label: '删除', run() {} }]
  : [{ label: 'Edit', run() {} }, { label: 'Suspend', run() {} }, { label: 'Delete', run() {} }]) })
`
  const r = esbuild.buildSync({
    stdin: { contents: src, resolveDir: root, loader: 'js' }, bundle: true, format: 'iife', write: false, target: 'chrome120',
    define: { 'process.env.NODE_ENV': '"production"' }, nodePaths: [path.join(root, 'node_modules')], logLevel: 'silent',
  })
  return r.outputFiles[0].text
}

function writeUiFixture(home, root) {
  const fx = writeFixture(home)
  // 卡组换成 25 张(翻 10 张 + 刷新 10 次)
  const lines = ['---', 'deck: Smoke', 'fsrs: {}', '---', '']
  for (let i = 1; i <= 25; i++) lines.push(`<!-- card:c${i} -->`, `Q: Question ${i}`, `A: Answer ${i}`, '')
  fs.writeFileSync(fx.deck, lines.join('\n'))
  const work = path.dirname(fx.deck)
  fs.writeFileSync(path.join(work, '.deck-index.json'), JSON.stringify({ decks: [{ path: 'Plugins/flashcards/Smoke.deck.md', name: 'Smoke', cards: 25, due: 0, fresh: 25, nextDue: null, touched: Date.now() }] }, null, 2))
  const plugins = path.join(home, 'plugins')
  const put = (id, manifest, code) => {
    const dir = path.join(plugins, id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, version: '0.1.0', main: 'main.js', description: 'addon-smoke fixture', ...manifest }))
    fs.writeFileSync(path.join(dir, 'main.js'), COUNTER(id) + code)
  }
  put(UI_BASE, { name: 'UI base', apiVersion: 1 }, bundleUiBase(root))
  // 打包过的首方插件:本地备份(main.js 是 esbuild 打的 IIFE),原样拷
  const lb = path.join(plugins, 'local-backup')
  fs.mkdirSync(lb, { recursive: true })
  for (const f of ['manifest.json', 'main.js']) fs.copyFileSync(path.join(LB_SRC, f), path.join(lb, f))
  if (fs.existsSync(path.join(LB_SRC, 'spaces'))) fs.cpSync(path.join(LB_SRC, 'spaces'), path.join(lb, 'spaces'), { recursive: true })
  const head = `const s = globalThis.__addonSmoke; s.ui = s.ui || { clicks: [], anki: 0, card: 0, speak: 0 }\n`
  put(UI_FC, { name: 'UI add-on (flashcards)', apiVersion: 2, extends: { id: 'flashcards' } }, `${head}
const v = ctx.base.view('review')
const btn = document.createElement('button')
btn.className = 'fc-btn ghost sm'
btn.dataset.addonSpeak = ''
btn.textContent = '朗读'
btn.addEventListener('click', () => { s.ui.speak++ })
v.insert('.fc-hdr', btn, { id: 'speak' })
v.on('.fc-flip .fc-btn', 'click', () => { s.ui.clicks.push(v.text('.fc-card .fc-face')) }, { id: 'flip' })
ctx.base.style('.fc-btn { scroll-margin-top: 7px } [data-addon-speak] { margin-left: 4px }')
v.on('.fc-flip .fc-btn', 'click', () => { if (globalThis.__uiBoom) throw new Error('ui boom') }, { id: 'boom' }) // 第 5 步 S12:开着时抛错,熔断用
`)
  put(UI_REACT, { name: 'UI add-on (React view)', apiVersion: 2, extends: { id: UI_BASE } }, `${head}
const mk = (cls, text) => { const b = document.createElement('button'); b.className = cls; b.textContent = text; return b }
ctx.base.view('board').insert('.ub-toolbar', mk('addon-react-speak', 'Speak'), { id: 'speak', position: 'start' })
ctx.base.view('board').insert('.ub-list', mk('addon-react-tail', 'Tail'), { id: 'tail' })
ctx.base.menu({ has: { zh: '导出卡组', en: 'Export deck' } }).add({ id: 'anki', label: { zh: '导出到 Anki', en: 'Export to Anki' }, run() { s.ui.anki++ } })
ctx.base.menu({ has: { zh: '暂停', en: 'Suspend' } }).add({ id: 'card', label: 'Card+', run() { s.ui.card++ } })
ctx.base.view('board').on('.ub-next', 'click', () => { if (globalThis.__uiBoom) throw new Error('ui boom') }, { id: 'boom' }) // 第 5 步 S12:同上
`)
  put(UI_LB, { name: 'UI add-on (local backup)', apiVersion: 2, extends: { id: 'local-backup' } }, `${head}
const note = document.createElement('div')
note.className = 'addon-lb-note'
note.textContent = 'Note from an add-on'
ctx.base.view('main').insert('.lb-view', note, { id: 'note', position: 'start' })
ctx.base.style('.addon-lb-note { padding: 8px 28px; font-size: 12px }')
`)
  return fx
}

const FC_HOST = '[data-plugin-view-host][data-guide-owner="flashcards"]'
const RB_HOST = `[data-plugin-view-host][data-guide-owner="${UI_BASE}"]`
const LB_HOST = '[data-plugin-view-host][data-guide-owner="local-backup"]'

/** 页面里自己数(不读宿主的计数):闪卡根(FC_ROOT)的 innerHTML 赋值次数、拓展容器被放进视图的次数、逐帧按钮数。 */
const installCounters = (win) => win.evaluate((sel) => {
  const host = document.querySelector(sel)
  const log = { sets: 0, reattach: 0, frames: 0, badFrames: 0, nextFrame: 0, nextFrameBad: 0, sampling: true }
  const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')
  Object.defineProperty(Element.prototype, 'innerHTML', {
    configurable: true,
    get() { return desc.get.call(this) },
    set(v) {
      if (this.classList && (this.classList.contains('forsion-flashcards') || this.classList.contains('fc-root')) && host.contains(this)) {
        log.sets++
        requestAnimationFrame(() => { log.nextFrame++; if (host.querySelectorAll('[data-addon-speak]').length !== 1) log.nextFrameBad++ })
      }
      desc.set.call(this, v)
    },
  })
  new MutationObserver((recs) => {
    for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && n.getAttribute('data-forsion-addon') === 'addon-ui-fc/speak') log.reattach++
  }).observe(host, { childList: true, subtree: true })
  const tick = () => { if (!log.sampling) return; log.frames++; if (host.querySelectorAll('[data-addon-speak]').length !== 1) log.badFrames++; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  window.__uiCounters = log
}, FC_HOST)

/** 结构骨架:标签 + 类名(不含文字、不含拓展的容器),比「界面和原来相同」用。 */
const skeleton = (win, sel) => win.evaluate((s) => {
  const host = document.querySelector(s)
  if (!host) return null
  const walk = (el) => el.hasAttribute('data-forsion-addon') ? '' : `<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).sort().join('.') : ''}>${[...el.children].map(walk).join('')}`
  return [...host.children].map(walk).join('')
}, sel)

async function hostListenerTypes(win, sel) {
  const cdp = await win.context().newCDPSession(win)
  try {
    const { result } = await cdp.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)})` })
    if (!result.objectId) return null
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })
    return listeners.map((l) => `${l.type}:${l.useCapture ? 'capture' : 'bubble'}`).sort()
  } finally { await cdp.detach().catch(() => {}) }
}

/** 翻 FLIPS 张(翻面 → 评分)再刷新 REFRESHES 次;每一步之后记一次按钮数。 */
async function driveReview(win) {
  const steps = []
  const faces = []
  const count = () => win.evaluate((sel) => { const h = document.querySelector(sel); return { all: h.querySelectorAll('[data-addon-speak]').length, inHdr: h.querySelectorAll('.fc-hdr > [data-forsion-addon] > [data-addon-speak]').length } }, FC_HOST)
  for (let i = 0; i < FLIPS; i++) {
    if (!(await waitFor(async () => (await win.locator(`${FC_HOST} .fc-flip .fc-btn`).count()) > 0, 10000))) break
    faces.push(((await win.locator(`${FC_HOST} .fc-card .fc-face`).first().textContent()) || '').trim())
    await win.locator(`${FC_HOST} .fc-flip .fc-btn`).first().click()
    await win.waitForSelector(`${FC_HOST} .fc-rate`, { timeout: 5000 }).catch(() => {})
    steps.push(await count())
    await win.locator(`${FC_HOST} ${FC_ROOT}`).first().press('3')
    await waitFor(async () => (await win.locator(`${FC_HOST} .fc-rate`).count()) === 0, 8000)
    await win.waitForTimeout(150)
    steps.push(await count())
  }
  for (let i = 0; i < REFRESHES; i++) {
    if (!(await waitFor(async () => (await win.locator(`${FC_HOST} [data-refresh]`).count()) > 0, 5000))) break
    await win.locator(`${FC_HOST} [data-refresh]`).first().click()
    await win.waitForTimeout(250)
    steps.push(await count())
  }
  return { steps, faces }
}

const menuTexts = (win) => win.evaluate(() => [...document.querySelectorAll('.plugin-menu [role^="menuitem"]')].map((b) => (b.textContent || '').trim()))
async function openMenu(win, title) {
  await win.keyboard.press('Escape').catch(() => {})
  const ok = await runPalette(win, title, async () => (await win.locator('.plugin-menu').count()) > 0)
  const texts = ok ? await menuTexts(win) : null
  return texts
}
const closeMenu = async (win) => { await win.keyboard.press('Escape').catch(() => {}); await waitFor(async () => (await win.locator('.plugin-menu').count()) === 0, 3000) }

async function uiHalf(root, addonsOn, label) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  writeUiFixture(home, root)
  const stub = await startStubEngine({ sessions: [], messages: [] })
  writeShellConfig(path.join(home, 'userdata-dev'), stub.url, addonsOn)
  const snap = { label, addonsOn }
  let app
  try {
    const run = await launch(root, home, stub)
    app = run.app
    const { win } = run
    snap.list = (await listPlugins(win)).filter((p) => UI_ADDONS.includes(p.id) || [UI_BASE, 'local-backup', 'flashcards'].includes(p.id))
    // ── 闪卡复习台
    snap.reviewOpened = await runPalette(win, '打开复习台', async () => (await win.locator(`${FC_HOST} ${FC_ROOT} .fc-hdr`).count()) === 1)
    await win.waitForTimeout(400)
    snap.firstCount = await win.evaluate((sel) => document.querySelector(sel)?.querySelectorAll('.fc-hdr > [data-forsion-addon] > [data-addon-speak]').length ?? -1, FC_HOST)
    await installCounters(win)
    const drive = await driveReview(win)
    snap.steps = drive.steps
    snap.faces = drive.faces
    await win.waitForTimeout(300)
    snap.counters = await win.evaluate(() => { const l = window.__uiCounters; l.sampling = false; return { ...l } })
    snap.smoke = await smoke(win)
    snap.style = await win.evaluate((sel) => {
      const inside = document.querySelector(`${sel} .fc-btn`)
      const probe = document.createElement('button'); probe.className = 'fc-btn'; document.body.append(probe)
      const out = { inside: inside ? getComputedStyle(inside).scrollMarginTop : null, outside: getComputedStyle(probe).scrollMarginTop,
        tags: [...document.querySelectorAll('style[data-forsion-addon-style]')].map((t) => ({ owner: t.getAttribute('data-forsion-addon-style'), scoped: /^@scope \(/.test(t.textContent || '') })) }
      probe.remove()
      return out
    }, FC_HOST)
    snap.reviewSkeleton = await skeleton(win, FC_HOST)
    snap.reviewListeners = await hostListenerTypes(win, FC_HOST)
    await win.screenshot({ path: path.join(OUT, `ui-${label}-review-light.png`) }).catch(() => {})
    if (addonsOn) {
      // 暗色:应用自己的明暗偏好 + 重载(顺带验「视图关掉再开」:重载后复习台重新挂上,仍恰好一个)
      const reloadAs = async (mode) => {
        await win.evaluate((m) => { localStorage.setItem('forsion_theme_pref', m); localStorage.setItem('forsion_theme', m) }, mode)
        await win.reload()
        await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
        await win.waitForTimeout(1200)
        // 重载后布局还原,复习台那个标签可能在后面:点它到前面(没有就命令面板再开)
        const tab = win.locator('.dv-tab', { hasText: '记忆闪卡' }).first()
        if (await tab.count()) await tab.click().catch(() => {})
        if (!(await win.locator(`${FC_HOST} ${FC_ROOT} .fc-hdr`).isVisible().catch(() => false))) await runPalette(win, '打开复习台', async () => (await win.locator(`${FC_HOST} ${FC_ROOT} .fc-hdr`).count()) === 1)
        await win.waitForTimeout(600)
        // 闪卡重载后弹的「今天有 N 张卡到期」通知会盖住头部右侧(朗读按钮所在),截图前关掉
        for (const b of await win.locator('.ntf-close').all()) await b.click().catch(() => {})
        await win.waitForTimeout(400)
        return win.evaluate((sel) => ({ toasts: document.querySelectorAll('.ntf-close').length, n: document.querySelector(sel)?.querySelectorAll('.fc-hdr > [data-forsion-addon] > [data-addon-speak]').length ?? -1,
          visible: !!document.querySelector(sel)?.offsetParent, bg: getComputedStyle(document.body).backgroundColor }), FC_HOST)
      }
      snap.dark = await reloadAs('dark')
      await win.screenshot({ path: path.join(OUT, `ui-${label}-review-dark.png`) }).catch(() => {})
      snap.light = await reloadAs('light')
    }
    // ── React 画的视图
    snap.boardOpened = await runPalette(win, 'UI base board', async () => (await win.locator(`${RB_HOST} .ub-root`).count()) === 1)
    await win.waitForTimeout(300)
    snap.boardSteps = []
    const boardCount = () => win.evaluate((sel) => {
      const h = document.querySelector(sel)
      const tb = h.querySelector('.ub-toolbar'), ul = h.querySelector('.ub-list')
      return { speak: h.querySelectorAll('.addon-react-speak').length, tail: h.querySelectorAll('.addon-react-tail').length,
        speakFirst: tb?.firstElementChild?.getAttribute('data-forsion-addon') === 'addon-ui-react/speak',
        tailLast: ul?.lastElementChild?.getAttribute('data-forsion-addon') === 'addon-ui-react/tail', n: h.querySelector('.ub-n')?.textContent }
    }, RB_HOST)
    if (snap.boardOpened) {
      snap.boardSteps.push(await boardCount())
      for (let i = 0; i < REACT_STEPS; i++) {
        await win.locator(`${RB_HOST} .ub-next`).first().click()
        await win.waitForTimeout(80)
        snap.boardSteps.push(await boardCount())
      }
    }
    await win.waitForTimeout(300)
    snap.boardErrors = [...new Set(run.errors.map(norm))].filter((e) => /NotFoundError|removeChild|insertBefore|Minified React error/i.test(e))
    // ── 菜单(中文)
    snap.menus = {}
    snap.menus.deckZh = await openMenu(win, 'UI base deck menu')
    if (snap.menus.deckZh?.includes('导出到 Anki')) await win.locator('.plugin-menu').getByText('导出到 Anki').click()
    else await closeMenu(win)
    snap.menus.cardZh = await openMenu(win, 'UI base card menu')
    await closeMenu(win)
    // 界面实时切英文(设置浮窗写语言 → 广播给主窗口,和用户在设置里切语言同一条路)
    const fl = await openSettings(app, win, 'amadeus-plugins')
    await fl.evaluate(() => { localStorage.setItem('tangu_locale', 'en'); window.tangu.broadcastUi({ prefs: { tangu_locale: 'en' } }) })
    snap.switchedEn = await waitFor(() => win.evaluate(() => document.documentElement.lang === 'en'), 8000)
    await fl.close().catch(() => {})
    await win.waitForTimeout(500)
    snap.menus.deckEn = await openMenu(win, 'UI base deck menu')
    await closeMenu(win)
    snap.menus.cardEn = await openMenu(win, 'UI base card menu')
    await closeMenu(win)
    snap.smokeMenus = await smoke(win)
    // ── 打包过的首方插件(本地备份)
    snap.lbOpened = await runPalette(win, 'Open Local backup', async () => (await win.locator(`${LB_HOST} .lb-view`).count()) === 1)
    await win.waitForTimeout(800)
    snap.lb = await win.evaluate((sel) => {
      const h = document.querySelector(sel)
      const v = h?.querySelector('.lb-view')
      const note = v?.querySelector('.addon-lb-note')
      return { notes: h ? h.querySelectorAll('.addon-lb-note').length : -1, first: v?.firstElementChild?.getAttribute('data-forsion-addon') ?? null,
        padding: note ? getComputedStyle(note).paddingLeft : null, painted: v ? v.children.length : 0 }
    }, LB_HOST)
    await win.screenshot({ path: path.join(OUT, `ui-${label}-local-backup.png`) }).catch(() => {})
    // ── 第 5 步 S12 / S13:停住的界面拓展(见 pauseRound)
    if (addonsOn && snap.list.some((p) => p.id === UI_FC && !p.blocked)) snap.pause = await pauseRound(app, win)
    // ── 停用拓展(设置 › 插件),之后界面和关着那次相同
    if (addonsOn && snap.list.some((p) => p.id === UI_FC && !p.blocked)) {
      const st = await openSettings(app, win, 'amadeus-plugins')
      st.on('dialog', (d) => { void d.accept() })
      await pluginCards(st)
      for (const id of UI_ADDONS) {
        await st.locator(`.plugin-card[data-plugin-id="${id}"] [data-plugin-switch]`).click()
        await waitFor(async () => (await st.locator(`.plugin-card[data-plugin-id="${id}"] [data-plugin-switch]`).getAttribute('aria-checked')) === 'false', 5000)
      }
      await st.close().catch(() => {})
      await win.waitForTimeout(800)
      snap.after = await win.evaluate(() => ({ nodes: document.querySelectorAll('[data-forsion-addon]').length, styles: document.querySelectorAll('style[data-forsion-addon-style]').length }))
      snap.afterMenu = await openMenu(win, 'UI base deck menu')
      await closeMenu(win)
      // 回到复习台,刷新一次,比结构和视图根上的监听
      await runPalette(win, 'Open review desk', async () => (await win.locator(`${FC_HOST} ${FC_ROOT} .fc-hdr`).count()) === 1)
        || await runPalette(win, '打开复习台', async () => (await win.locator(`${FC_HOST} ${FC_ROOT} .fc-hdr`).count()) === 1)
      if (await win.locator(`${FC_HOST} [data-refresh]`).count()) { await win.locator(`${FC_HOST} [data-refresh]`).first().click(); await win.waitForTimeout(300) }
      snap.afterSkeleton = await skeleton(win, FC_HOST)
      snap.afterListeners = await hostListenerTypes(win, FC_HOST)
      snap.afterStyle = await win.evaluate((sel) => { const b = document.querySelector(`${sel} .fc-btn`); return b ? getComputedStyle(b).scrollMarginTop : null }, FC_HOST)
    }
    snap.errors = [...new Set(run.errors.map(norm))]
  } finally {
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  return snap
}

function judgeUiOff(s) {
  const ad = (id) => s.list.find((p) => p.id === id)
  check('UO1 开关关着:三个界面拓展都挡下、代码没跑;闪卡 / React 夹具 / 本地备份照常装',
    UI_ADDONS.every((id) => ad(id)?.blocked === 'api' && !ad(id).hasCode) && ['flashcards', UI_BASE, 'local-backup'].every((id) => ad(id) && !ad(id).blocked),
    JSON.stringify(s.list.map((p) => [p.id, p.blocked])))
  check('UO2 关着:复习台重画 ≥20 次,全程没有拓展的节点、没有拓展的样式;本地备份视图里也没有',
    s.reviewOpened && s.counters.sets >= 20 && s.steps.every((x) => x.all === 0) && s.style.tags.length === 0 && s.style.inside === '0px' && s.lb.notes === 0,
    JSON.stringify({ sets: s.counters.sets, steps: s.steps.length, tags: s.style.tags, inside: s.style.inside, lb: s.lb }))
  check('UO3 关着:菜单原样(中文 / 切英文后都没有拓展加的项)', s.menus.deckZh && !s.menus.deckZh.some((t) => /Anki|Card\+/.test(t)) && s.menus.cardEn && !s.menus.cardEn.some((t) => /Anki|Card\+/.test(t)),
    JSON.stringify(s.menus))
}

function judgeUiOn(s, off) {
  const ad = (id) => s.list.find((p) => p.id === id)
  check('U1 开着:三个界面拓展装上;复习台打开时头部恰好一个「朗读」;重载(视图关掉再开、换成暗色)后仍恰好一个',
    UI_ADDONS.every((id) => ad(id) && !ad(id).blocked && ad(id).hasCode) && s.reviewOpened && s.firstCount === 1 && s.dark?.n === 1 && s.dark.visible && s.light?.n === 1,
    JSON.stringify({ list: s.list.map((p) => [p.id, p.blocked]), first: s.firstCount, dark: s.dark, light: s.light }))
  const one = s.steps.length >= FLIPS * 2 + REFRESHES && s.steps.every((x) => x.all === 1 && x.inHdr === 1)
  check(`U2 检查第 10 条:闪卡整块重画 ${s.counters.sets} 次(≥20),每一步之后按钮恰好一个、就在 .fc-hdr 里`, s.counters.sets >= 20 && one,
    JSON.stringify(s.steps.find((x) => x.all !== 1 || x.inHdr !== 1) || { steps: s.steps.length }))
  check('U3 检查第 10 条:页面里自己数,拓展容器被放回的次数 = 重画次数(没有打转)', s.counters.reattach === s.counters.sets && s.counters.sets > 0,
    `reattach=${s.counters.reattach} redraws=${s.counters.sets}`)
  check('U4 逐帧采样:按钮数 ≠ 1 的帧 = 0;每次重画后的下一帧都恰好一个', s.counters.badFrames === 0 && s.counters.nextFrameBad === 0 && s.counters.frames > 0,
    `frames=${s.counters.frames} bad=${s.counters.badFrames} nextFrame=${s.counters.nextFrame}/${s.counters.sets} bad=${s.counters.nextFrameBad}`)
  const clicks = s.smoke.ui?.clicks || []
  check('U5 on() 每次点「显示答案」都听到,回调里 text() 读到的正是那张卡的正面(拓展自己的按钮不算进去)',
    clicks.length === s.faces.length && s.faces.length === FLIPS && clicks.every((t, i) => (t || '').trim() === s.faces[i] && /^Question \d+$/.test(s.faces[i])),
    `${clicks.length} 次 例 ${JSON.stringify(clicks.slice(0, 2))} / ${JSON.stringify(s.faces.slice(0, 2))}`)
  check('U6 样式只在闪卡视图里生效(里面 7px、外面 0px),包在 @scope 里,一个拓展一段', s.style.inside === '7px' && s.style.outside === '0px'
    && s.style.tags.filter((t) => t.owner === UI_FC).length === 1 && s.style.tags.every((t) => t.scoped), JSON.stringify(s.style))
  const bs = s.boardSteps
  check(`U7 React 画的视图:条件渲染 / 带 key 重排 ${REACT_STEPS} 次,两个挂件始终各一个、位置不变(toolbar 开头 / 列表末尾)`,
    s.boardOpened && bs.length === REACT_STEPS + 1 && bs.every((x) => x.speak === 1 && x.tail === 1 && x.speakFirst && x.tailLast) && bs[bs.length - 1].n === `n=${REACT_STEPS}`,
    JSON.stringify(bs.find((x) => !(x.speak === 1 && x.tail === 1 && x.speakFirst && x.tailLast)) || bs[bs.length - 1]))
  // 视图关掉时夹具把 root.unmount() 推到微任务,宿主已经先清空了视图根 —— 关着那次也有同一条 removeChild,和拓展无关(另记跟进);
  // 这里只认:那 20 步里一条都没有,整次运行里没有关着那次没有的
  const reactish = (list) => (list || []).filter((e) => /NotFoundError|removeChild|insertBefore|Minified React error/i.test(e))
  const fresh = off ? reactish(s.errors).filter((e) => !reactish(off.errors).includes(e)) : reactish(s.errors)
  check('U8 React 视图:那 20 步里没有 removeChild / insertBefore / React 报错;整次运行没有关着那次没有的',
    s.boardErrors.length === 0 && fresh.length === 0, JSON.stringify({ during: s.boardErrors, fresh, offToo: off ? reactish(off.errors).length : null }).slice(0, 400))
  const m = s.menus
  check('U9 菜单(中文):「导出卡组」那个菜单加了「导出到 Anki」(点了跑一次),「暂停」那个菜单加了 Card+;互不串',
    m.deckZh?.includes('导出到 Anki') && !m.deckZh.includes('Card+') && m.cardZh?.includes('Card+') && !m.cardZh.includes('导出到 Anki') && s.smokeMenus.ui?.anki === 1,
    JSON.stringify({ deckZh: m.deckZh, cardZh: m.cardZh, anki: s.smokeMenus.ui?.anki }))
  check('U10 检查第 12 条:界面实时切英文后,条目是 { zh, en } 的那个菜单仍加「Export to Anki」;插件自己按语言给纯文字的那个不加;没有加到别的菜单上',
    s.switchedEn && m.deckEn?.includes('Export to Anki') && !m.deckEn.includes('Card+') && m.cardEn && !m.cardEn.includes('Card+') && !m.cardEn.some((t) => /Anki/.test(t)),
    JSON.stringify({ switched: s.switchedEn, deckEn: m.deckEn, cardEn: m.cardEn }))
  check('U11 打包过的首方插件(本地备份):说明挂在 .lb-view 开头恰好一个,拓展的样式生效', s.lbOpened && s.lb.notes === 1 && s.lb.first === `${UI_LB}/note` && s.lb.padding === '28px',
    JSON.stringify(s.lb))
  if (!s.after) { check('U12 停用拓展后界面和关着那次相同', false, '没走到停用那一步'); return }
  check('U12 停用三个拓展后:文档里没有拓展的节点和样式,菜单原样,闪卡按钮的样式回到 0px',
    s.after.nodes === 0 && s.after.styles === 0 && s.afterMenu && !s.afterMenu.some((t) => /Anki|Card\+/.test(t)) && s.afterStyle === '0px',
    JSON.stringify({ after: s.after, menu: s.afterMenu, style: s.afterStyle }))
  if (off) {
    check('U13 停用后复习台的结构(标签 + 类名)和视图根上的监听,与开关关着那次相同',
      s.afterSkeleton === off.reviewSkeleton && JSON.stringify(s.afterListeners) === JSON.stringify(off.reviewListeners),
      JSON.stringify({ skel: s.afterSkeleton === off.reviewSkeleton, on: s.afterListeners, off: off.reviewListeners }).slice(0, 400))
  }
}

// ── 第 5 步 S12 / S13(界面那次开着时):两个界面拓展真连错三次(on() 回调抛错,经 attribution 记账)被宿主停住 →
//    复习台的按钮和样式、React 视图的两个挂件、菜单里加的项都没了,原插件不重起;设置里点「重新启用」→ 全回来。
async function pauseRound(app, win) {
  const r = {}
  const sm = () => smoke(win)
  const downOf = async (id) => (await sm()).down[id] || 0
  const upOf = async (id) => (await sm()).up[id] || 0
  const ids = ['flashcards', UI_BASE, 'local-backup', UI_LB]
  const kept0 = JSON.stringify(await Promise.all(ids.map(async (id) => [await upOf(id), await downOf(id)])))
  // 界面拓展的夹具不返回卸载函数(down 不涨):被停住看熔断写下的停住记录(各窗口共用的那一条)
  const heldBy = (id) => win.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null')?.reason ?? null, `${HOLD_PREFIX}${id}`)
  const u0 = { fc: await upOf(UI_FC), react: await upOf(UI_REACT) }
  const openReview = async () => (await runPalette(win, 'Open review desk', async () => win.locator(`${FC_HOST} ${FC_ROOT} .fc-hdr`).isVisible().catch(() => false)))
    || runPalette(win, '打开复习台', async () => win.locator(`${FC_HOST} ${FC_ROOT} .fc-hdr`).isVisible().catch(() => false))
  const openBoard = () => runPalette(win, 'UI base board', async () => win.locator(`${RB_HOST} .ub-next`).isVisible().catch(() => false))
  const fcState = () => win.evaluate(([sel, owner]) => {
    const h = document.querySelector(sel), b = h?.querySelector('.fc-btn')
    return { speak: h ? h.querySelectorAll('.fc-hdr > [data-forsion-addon] > [data-addon-speak]').length : -1, nodes: document.querySelectorAll(`[data-forsion-addon^="${owner}/"]`).length,
      style: b ? getComputedStyle(b).scrollMarginTop : null, tags: document.querySelectorAll(`style[data-forsion-addon-style="${owner}"]:not([media])`).length }
  }, [FC_HOST, UI_FC])
  const boardState = () => win.evaluate((sel) => { const h = document.querySelector(sel); return { speak: h ? h.querySelectorAll('.addon-react-speak').length : -1, tail: h ? h.querySelectorAll('.addon-react-tail').length : -1 } }, RB_HOST)
  await win.bringToFront().catch(() => {})
  await win.evaluate(() => { globalThis.__uiBoom = true })
  // 复习台:点三次「显示答案」→ UI_FC 的 boom 回调抛三次
  r.reviewOpen = await openReview()
  for (let i = 0; i < 3; i++) {
    if (!(await waitFor(async () => (await win.locator(`${FC_HOST} .fc-flip .fc-btn`).count()) > 0, 8000))) break
    await win.locator(`${FC_HOST} .fc-flip .fc-btn`).first().click()
    await win.waitForSelector(`${FC_HOST} .fc-rate`, { timeout: 5000 }).catch(() => {})
    await win.locator(`${FC_HOST} ${FC_ROOT}`).first().press('3')
    await waitFor(async () => (await win.locator(`${FC_HOST} .fc-rate`).count()) === 0, 8000)
    await win.waitForTimeout(150)
  }
  r.fcTripped = await waitFor(async () => (await heldBy(UI_FC)) === 'faulted', 8000)
  await win.waitForTimeout(400)
  r.goneFc = await fcState()
  // React 视图:点三次「下一个」→ UI_REACT 的 boom 回调抛三次
  r.boardOpen = await openBoard()
  for (let i = 0; i < 3; i++) { await win.locator(`${RB_HOST} .ub-next`).first().click().catch(() => {}); await win.waitForTimeout(120) }
  r.reactTripped = await waitFor(async () => (await heldBy(UI_REACT)) === 'faulted', 8000)
  await win.evaluate(() => { globalThis.__uiBoom = false })
  await win.waitForTimeout(400)
  // 熔断各通知一次(错误样式,不会自己消失):记下文字后关掉,免得挡住后面的点击
  r.toasts = await win.evaluate(() => [...document.querySelectorAll('.ntf')].map((n) => (n.textContent || '').replace(/\s+/g, ' ').trim()))
  r.goneBoard = await boardState()
  r.goneMenu = await openMenu(win, 'UI base deck menu')
  await closeMenu(win)
  await win.screenshot({ path: path.join(OUT, 'ui-on-paused-board.png') }).catch(() => {})
  for (const b of await win.locator('.ntf-close').all()) await b.click().catch(() => {})
  r.baseKept = JSON.stringify(await Promise.all(ids.map(async (id) => [await upOf(id), await downOf(id)]))) === kept0
  // 设置 › 插件:两个原插件的详情页里各自一行「已暂停 · 连续出错」→ 点「重新启用」
  const st = await openSettings(app, win, 'amadeus-plugins')
  await pluginCards(st)
  r.badges = {}
  for (const [base, id] of [['flashcards', UI_FC], [UI_BASE, UI_REACT]]) {
    await st.locator(`.plugin-card[data-plugin-id="${base}"] b`).first().click()
    const row = st.locator(`[data-setting-anchor="plugin-addon:${id}"]`)
    r.badges[id] = await waitFor(async () => (await row.locator('[data-addon-state="faulted"]').count()) === 1, 8000)
    r.badges[`${id}:switch`] = await row.locator('[data-plugin-switch]').getAttribute('aria-checked').catch(() => null)
    if (id === UI_FC) await st.screenshot({ path: path.join(OUT, 'ui-on-paused-settings.png') }).catch(() => {})
    await st.locator(`[data-addon-reenable="${id}"]`).click().catch(() => {})
    r.badges[`${id}:cleared`] = await waitFor(async () => (await row.locator('[data-addon-state]').count()) === 0, 6000)
    await st.locator('[data-plugin-back]').click()
    await waitFor(async () => (await st.locator('.plugin-card[data-plugin-id="flashcards"]').count()) === 1, 8000)
  }
  await st.close().catch(() => {})
  r.reup = await waitFor(async () => (await upOf(UI_FC)) === u0.fc + 1 && (await upOf(UI_REACT)) === u0.react + 1, 8000)
  r.holdsCleared = (await heldBy(UI_FC)) === null && (await heldBy(UI_REACT)) === null
  await win.bringToFront().catch(() => {})
  await win.waitForTimeout(400)
  r.backBoard = (await openBoard()) && await waitFor(async () => { const b = await boardState(); return b.speak === 1 && b.tail === 1 }, 6000) ? await boardState() : await boardState()
  r.backMenu = await openMenu(win, 'UI base deck menu')
  await closeMenu(win)
  await openReview()
  await waitFor(async () => (await fcState()).speak === 1, 6000)
  r.backFc = await fcState()
  r.baseKeptAfter = JSON.stringify(await Promise.all(ids.map(async (id) => [await upOf(id), await downOf(id)]))) === kept0
  await win.keyboard.press('Escape').catch(() => {})
  for (const b of await win.locator('.ntf-close').all()) await b.click().catch(() => {})
  await win.waitForTimeout(300)
  await win.screenshot({ path: path.join(OUT, 'ui-on-reenabled-review.png') }).catch(() => {})
  return r
}

function judgeUiPause(s) {
  if (!s.addonsOn) { console.log('SKIP  S12 / S13 要界面拓展在跑(这次开关写成关),不跑'); return }
  const p = s.pause
  if (!p) { check('S12 停住的界面拓展:锚点、菜单项、样式都不生效', false, '没走到这一步'); check('S13 点「重新启用」后界面上加的都回来', false, '没走到这一步'); return }
  check('S12 两个界面拓展真连错三次(on() 回调抛错)被停、各通知一次:复习台的按钮和样式、React 视图的两个挂件、菜单里加的「Export to Anki」都没了;原插件和别的拓展没重起;设置里两行都是「已暂停 · 连续出错」、开关仍开着',
    p.reviewOpen && p.fcTripped && p.reactTripped && p.goneFc.speak === 0 && p.goneFc.nodes === 0 && p.goneFc.style === '0px' && p.goneFc.tags === 0
      && p.boardOpen && p.goneBoard.speak === 0 && p.goneBoard.tail === 0 && Array.isArray(p.goneMenu) && !p.goneMenu.includes('Export to Anki') && p.baseKept
      && p.badges[UI_FC] && p.badges[UI_REACT] && p.badges[`${UI_FC}:switch`] === 'true' && p.badges[`${UI_REACT}:switch`] === 'true'
      && p.toasts.some((x) => x.includes('UI add-on (flashcards)') && /paused/i.test(x)) && p.toasts.some((x) => x.includes('UI add-on (React view)') && /paused/i.test(x)),
    JSON.stringify({ fc: p.goneFc, board: p.goneBoard, menu: p.goneMenu, tripped: [p.fcTripped, p.reactTripped], baseKept: p.baseKept, badges: p.badges, toasts: p.toasts }))
  check('S13 在设置里点「重新启用」:两个拓展起来,复习台按钮恰好一个、样式回到 7px,React 视图两个挂件各一个,菜单里「Export to Anki」回来;原插件仍没重起',
    p.reup && p.holdsCleared && p.badges[`${UI_FC}:cleared`] && p.badges[`${UI_REACT}:cleared`] && p.backFc.speak === 1 && p.backFc.style === '7px' && p.backFc.tags === 1
      && p.backBoard.speak === 1 && p.backBoard.tail === 1 && Array.isArray(p.backMenu) && p.backMenu.includes('Export to Anki') && p.baseKeptAfter,
    JSON.stringify({ reup: p.reup, fc: p.backFc, board: p.backBoard, menu: p.backMenu, baseKept: p.baseKeptAfter }))
}

// ───────────────────────────── 第 6 步:Tangu 写的拓展 + 技能里的例子(T* / TO*)─────────────────────────────
/** 真模型台架写出来的朗读拓展(原样,来历见 fixtures/addon-read-aloud/SOURCE.md)。 */
const READ_ALOUD = path.join(__dirname, 'fixtures', 'addon-read-aloud')
/** 技能 references/addons.md「Complete examples」里的例子 2 / 3:直接从文档里取代码,文档里的例子坏了这里就红。 */
const ADDON_DOC = path.join(__dirname, '../../tangu-agent/skills/forsion-plugin/references/addons.md')
function docExample(heading) {
  const doc = fs.readFileSync(ADDON_DOC, 'utf8')
  const at = doc.indexOf(heading)
  if (at < 0) throw new Error(`references/addons.md 里没有「${heading}」`)
  const m = /```js\r?\n([\s\S]*?)\r?\n```/.exec(doc.slice(at))
  const id = m && /"id": "([a-z0-9-]+)"/.exec(m[1])
  if (!m || !id) throw new Error(`「${heading}」下面没有带 manifest 注释的 js 代码块`)
  return { id: id[1], code: m[1] }
}
/** 两张真卡(第二张的答案有两行:导出成 Anki 时换成 <br>)。 */
const T_CARDS = [['¿Dónde está la biblioteca?', 'Where is the library?'], ['Hasta mañana', 'See you tomorrow\n(literally: until tomorrow)']]
const T_DECK = 'Plugins/flashcards/Spanish.deck.md'
function writeTanguFixture(home) {
  const plugins = path.join(home, 'plugins')
  const fc = path.join(plugins, 'flashcards')
  fs.mkdirSync(fc, { recursive: true })
  for (const f of ['manifest.json', 'main.js', 'icon.png', 'README.md', 'CHANGELOG.md']) {
    if (fs.existsSync(path.join(PLUGIN_SRC, f))) fs.copyFileSync(path.join(PLUGIN_SRC, f), path.join(fc, f))
  }
  for (const d of ['skills', 'spaces']) if (fs.existsSync(path.join(PLUGIN_SRC, d))) fs.cpSync(path.join(PLUGIN_SRC, d), path.join(fc, d), { recursive: true })
  const examples = [docExample('### 2. Export to Anki'), docExample('### 3. Note each finished review round')]
  for (const ex of examples) {
    fs.mkdirSync(path.join(plugins, ex.id), { recursive: true })
    fs.writeFileSync(path.join(plugins, ex.id, 'manifest.json'), JSON.stringify({ id: ex.id, name: ex.id, version: '0.1.0', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards' } }))
    fs.writeFileSync(path.join(plugins, ex.id, 'main.js'), ex.code + '\n')
  }
  const vault = path.join(home, 'vault')
  fs.mkdirSync(path.join(vault, 'Plugins', 'flashcards'), { recursive: true })
  const lines = ['---', 'deck: Spanish', 'fsrs: {}', '---', '']
  T_CARDS.forEach(([q, a], i) => lines.push(`<!-- card:s${i + 1} -->`, `Q: ${q}`, `A: ${a}`, ''))
  fs.writeFileSync(path.join(vault, T_DECK), lines.join('\n'))
  fs.writeFileSync(path.join(vault, 'Plugins', 'flashcards', '.deck-index.json'), JSON.stringify({ decks: [{ path: T_DECK, name: 'Spanish', cards: 2, due: 0, fresh: 2, nextDue: null, touched: Date.now() }] }, null, 2))
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  return { vault, udDev, anki: examples[0].id, rounds: examples[1].id }
}
const T_HDR_ADDON = `${FC_HOST} .fc-hdr > [data-forsion-addon]`
/** 复习台头部拓展加的东西:几个、文字。 */
const hdrAddons = (win) => win.evaluate((sel) => [...document.querySelectorAll(sel)].map((el) => (el.textContent || '').trim()), T_HDR_ADDON)
/** 翻面、评「简单」一张(评完闪卡整块重画)。 */
async function gradeOne(win) {
  const flip = win.locator(`${FC_HOST} .fc-flip .fc-btn`)
  if (!(await waitFor(async () => (await flip.count()) > 0, 10000))) return false
  await flip.first().click()
  await win.waitForSelector(`${FC_HOST} .fc-rate`, { timeout: 5000 }).catch(() => {})
  await win.locator(`${FC_HOST} ${FC_ROOT}`).first().press('4')
  return waitFor(async () => (await win.locator(`${FC_HOST} .fc-rate`).count()) === 0, 8000)
}
const closeReviewTab = (win) => win.evaluate(() => [...document.querySelectorAll('.wb-tab')]
  .find((t) => /记忆闪卡|Flashcards/.test(t.querySelector('.wb-tab-name')?.textContent || ''))?.querySelector('.wb-tab-close')?.click())
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }

async function tanguHalf(root, addonsOn, label) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  const fx = writeTanguFixture(home)
  const stub = await startStubEngine({ sessions: [], messages: [] })
  writeShellConfig(fx.udDev, stub.url, addonsOn)
  // 判哪一套看 label(on = 开着那套断言);addonsOn 只管配置里写什么 —— 负对照 --nc=switch-on 写成开、仍按关着那套判
  const expectOn = label === 'on'
  const P = expectOn ? 'T' : 'TO'
  const roundsFile = path.join(home, 'plugins-data', `${fx.rounds}.json`)
  const ankiFile = path.join(fx.vault, 'Plugins', fx.anki, 'Spanish.anki.txt')
  let app
  try {
    const run = await launch(root, home, stub)
    app = run.app
    const { win } = run
    // 朗读拓展走造物的真流程:建作品(文件夹名照台架里模型起的「闪卡朗读」)→ 拷进模型写的两个文件 → 在 Forsion 中加载
    const made = await win.evaluate(() => window.tangu.productsCreate('闪卡朗读'))
    for (const f of ['manifest.json', 'main.js']) fs.copyFileSync(path.join(READ_ALOUD, f), path.join(made.dir, f))
    const prod = await win.evaluate((dir) => window.tangu.productsEnsure(dir), made.dir)
    await win.evaluate((id) => window.tangu.productsUpdate(id, { devLoad: true }), prod.id)
    const ids = ['flashcards-read-aloud', fx.anki, fx.rounds]
    let list = []
    await waitFor(async () => { list = await listPlugins(win); return ids.every((id) => list.some((p) => p.id === id)) }, 20000)
    const mine = ids.map((id) => list.find((p) => p.id === id) || { id, missing: true })
    if (expectOn) check(`${P}1 三个拓展都装上(没挡、发了代码):Tangu 写的朗读(造物里「在 Forsion 中加载」)、技能例子里的 Anki 导出与复习轮次`,
      mine.every((p) => !p.missing && !p.blocked && p.hasCode), JSON.stringify(mine))
    else check(`${P}1 开关关着:三个拓展都列成不兼容(blocked api),代码没发`, mine.every((p) => !p.missing && p.blocked === 'api' && !p.hasCode), JSON.stringify(mine))

    const opened = await runPalette(win, '打开复习台', async () => (await win.locator(`${FC_HOST} ${FC_ROOT} .fc-hdr`).count()) === 1)
    await win.waitForTimeout(800)
    const first = await hdrAddons(win)
    if (expectOn) {
      check(`${P}2 复习台头部恰好一个拓展加的按钮,写着「朗读」`, opened && first.length === 1 && first[0] === '朗读', JSON.stringify({ opened, first }))
      // 截住朗读(不真出声):点一下读题面;翻面后再点读题面 + 答案
      await win.evaluate(() => { window.__spoken = []; window.speechSynthesis.speak = (u) => { window.__spoken.push(u.text) } })
      // 闪卡打开时弹的「今天有 N 张卡到期」通知盖在头部右侧(按钮所在):先关掉,不强点
      for (const x of await win.locator('.ntf-close').all()) await x.click().catch(() => {})
      await win.waitForTimeout(400)
      const btn = win.locator(`${T_HDR_ADDON} button`)
      const q = ((await win.locator(`${FC_HOST} .fc-card .fc-face`).first().textContent()) || '').trim()
      await btn.first().click()
      await win.locator(`${FC_HOST} .fc-flip .fc-btn`).first().click()
      await win.waitForSelector(`${FC_HOST} .fc-rate`, { timeout: 5000 }).catch(() => {})
      const a = ((await win.locator(`${FC_HOST} .fc-divider + .fc-face`).first().textContent().catch(() => '')) || '').trim()
      // 翻面后照样用真鼠标点(按坐标发鼠标事件,先做命中检查)。以前点不中:宿主看图器的样式是全局的
      // `.iv { position: fixed; inset: 0; z-index: 10000 }`,撞上闪卡评分按钮里同名的 `.iv` 小字,翻面后四个 .iv 各自铺满整个窗口,
      // 点哪儿都落在「简单 4」上。看图器的规则收进它自己的根(components/imageViewer.css)之后才点得中;点不中时把截走点击的元素记进 detail。
      const blocked = await btn.first().click({ timeout: 5000 }).then(() => null,
        (e) => { const msg = String((e && e.message) || e); return (msg.split('\n').find((l) => /intercepts pointer events/.test(l)) || msg.split('\n')[0]).trim() })
      const spoken = await win.evaluate(() => window.__spoken)
      await win.screenshot({ path: path.join(OUT, 'tangu-flipped.png') }).catch(() => {}) // 翻面后的四个评分按钮(间隔小字在按钮里)
      check(`${P}3 翻面后真鼠标点「朗读」:点得中,读的是卡片此刻显示的字(翻面前只有题面,翻面后题面 + 答案)`,
        !blocked && !!q && !!a && spoken.length === 2 && spoken[0] === q && spoken[1].includes(q) && spoken[1].includes(a), JSON.stringify({ q, a, spoken, blocked }))
      // 评分也用真鼠标点,点第三个(3 = 记得):以前按下总落在最后一个按钮「简单 4」的 .iv 上,按住时闪卡给按钮加 transform,
      // 那层 .iv 缩回按钮里,松手落到别的 .iv 上,click 就落到两个按钮共同的父级 —— 没反应;点「简单」本身测不出来。
      // 记下按下 / 点击各落在哪(元素 + 所在评分按钮),再看卡组文件里存的是不是 3(新卡评 3 = 正好一天后到期;评简单是好几天后)。
      await win.evaluate((sel) => {
        window.__rateHits = []
        const host = document.querySelector(sel)
        for (const type of ['mousedown', 'click']) host.addEventListener(type, (e) => {
          const el = e.target instanceof Element ? e.target : null
          const b = el && el.closest('.fc-rate .fc-btn')
          window.__rateHits.push({ type, target: el ? `${el.tagName.toLowerCase()}.${el.className}` : String(e.target), btn: b ? (b.firstChild && b.firstChild.textContent || '').trim() : null })
        }, true)
      }, FC_HOST)
      const good = win.locator(`${FC_HOST} .fc-rate .fc-btn`).nth(2)
      const goodLabel = ((await good.locator('span').first().textContent().catch(() => '')) || '').trim()
      const box = await good.boundingBox()
      if (box) await win.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      const rated = await waitFor(async () => (await win.locator(`${FC_HOST} .fc-rate`).count()) === 0, 8000)
      const deckFile = path.join(fx.vault, T_DECK)
      const savedFsrs = () => { try { return JSON.parse((fs.readFileSync(deckFile, 'utf8').match(/^fsrs: (.*)$/m) || [])[1] || '{}') } catch { return {} } }
      await waitFor(() => Object.keys(savedFsrs()).length > 0, 5000)
      const saved = Object.entries(savedFsrs()).map(([id, s]) => ({ id, state: s.state, days: (Date.parse(s.due) - Date.parse(s.last)) / 86400000 }))
      const hits = await win.evaluate(() => window.__rateHits)
      const clicks = hits.filter((h) => h.type === 'click')
      check(`${P}3b 翻面后真鼠标点评分第三个(3):按下和点击都落在这个按钮上,这张评完,卡组里存的是 3(一天后到期)`,
        rated && / 3$/.test(goodLabel) && hits.length === 2 && hits.every((h) => h.btn === goodLabel) && clicks.length === 1
          && saved.length === 1 && saved[0].state === 2 && saved[0].days === 1,
        JSON.stringify({ goodLabel, hits, rated, saved }))
      // 评完这张,闪卡整块重画:按钮还是恰好一个
      await win.waitForTimeout(500)
      const after = await hdrAddons(win)
      check(`${P}4 评完一张、复习台重画之后,按钮还在、仍恰好一个`, after.length === 1 && after[0] === '朗读', JSON.stringify(after))
      await win.screenshot({ path: path.join(OUT, 'tangu-read-aloud.png') }).catch(() => {})
      // 复习了一张就关掉复习台:闪卡照样记一次 review 活动,复习轮次拓展不记
      await closeReviewTab(win)
      const line = await waitFor(() => reviewLines(home).length === 1, 10000)
      await win.waitForTimeout(1500)
      const midway = readJson(roundsFile)
      check(`${P}5 复习了一张就关掉复习台:闪卡记了一次 review 活动,复习轮次拓展一条都没记`,
        line && (!midway || (midway.rounds || []).length === 0), JSON.stringify({ lines: reviewLines(home), midway }))
      // 再打开,把剩下那张做完:这一轮记一条(1 张)
      await runPalette(win, '打开复习台', async () => (await win.locator(`${FC_HOST} ${FC_ROOT} .fc-hdr`).count()) === 1)
      const graded = await gradeOne(win)
      const done = await waitFor(async () => (await win.locator(`${FC_HOST} .fc-cele`).count()) === 1, 8000)
      await waitFor(() => (readJson(roundsFile)?.rounds || []).length >= 1, 10000)
      await win.waitForTimeout(800)
      const rounds = readJson(roundsFile)?.rounds || []
      check(`${P}6 把剩下那张做完(复习台出现完成块):复习轮次拓展正好记一条,1 张`,
        graded && done && rounds.length === 1 && rounds[0].cards === 1 && reviewLines(home).length === 2, JSON.stringify({ graded, done, rounds, lines: reviewLines(home).length }))
      // 导出到 Anki:两张卡,正面 / 背面和卡组里一字不差(答案里的换行成了 <br>)
      const exported = await runPalette(win, '导出卡组到 Anki', async () => fs.existsSync(ankiFile))
      const rows = exported ? fs.readFileSync(ankiFile, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t')) : []
      const want = T_CARDS.map(([q2, a2]) => [q2, a2.replace(/\n/g, '<br>')])
      check(`${P}7 命令面板「导出卡组到 Anki」:工作文件夹里出现 Spanish.anki.txt,两行,正面 / 背面和卡组逐字对上`,
        exported && JSON.stringify(rows) === JSON.stringify(want), JSON.stringify({ exported, rows, want }))
    } else {
      check(`${P}2 开关关着:复习台头部没有拓展加的东西`, opened && first.length === 0 && (await win.locator(`${FC_HOST} [data-forsion-addon]`).count()) === 0, JSON.stringify({ opened, first }))
      const g1 = await gradeOne(win), g2 = await gradeOne(win)
      const done = await waitFor(async () => (await win.locator(`${FC_HOST} .fc-cele`).count()) === 1, 8000)
      await waitFor(() => reviewLines(home).length === 1, 10000)
      await win.waitForTimeout(1500)
      check(`${P}3 开关关着做完一轮:闪卡照样记了 review 活动,复习轮次拓展没有任何数据`, g1 && g2 && done && reviewLines(home).length === 1 && !fs.existsSync(roundsFile),
        JSON.stringify({ g1, g2, done, lines: reviewLines(home).length, rounds: readJson(roundsFile) }))
      const exported = await runPalette(win, '导出卡组到 Anki', async () => fs.existsSync(ankiFile))
      check(`${P}4 开关关着:命令面板里没有「导出卡组到 Anki」,也没有导出文件`, !exported && !fs.existsSync(ankiFile), JSON.stringify({ exported }))
    }
    const pluginErrors = run.errors.filter((e) => /plugin|addon|拓展|flashcards/i.test(e))
    check(`${P}8 主窗口没有提到插件 / 拓展的报错`, pluginErrors.length === 0, pluginErrors.slice(0, 3).join(' / '))
  } finally {
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
}

// ──────────────── 第 7 步:原插件换版 · 菜单出错 · 账号请求(V* / VO*,2026-12-06;`--only upgrade`)────────────────
// 方案第五节检查第 6 / 11 / 5 / 13 条和「换版删掉声明过的活动」在真窗口里的那半(前面各步这几条只有单测)。
//
// 换版怎么做:改写 TANGU_HOME/plugins/flashcards 里的文件,再在设置 › 插件 › 已安装插件 ›「开发工具」里点「重新加载」。
//   商店给插件升级走的就是这个函数(marketPostInstall.ts afterMarketInstall → amadeusPlugins.ts reloadPluginsAndAnnounce:
//   设置窗本窗全量重载,再通知主窗按 id reloadOne),不重启应用。没选「整个重启」:随包内置包才是下次启动换上(.pending),
//   闪卡不在内置清单里;重启还会清掉体检、熔断、发信去重这些内存里的状态,更容易绿、也更查不出问题。
//   代码变了的版本:原插件和叠在它上面的拓展各重起一次(台架等到这件事真发生才往下判);只改清单的版本:宿主只换元数据、
//   谁都不重起(pluginStore applySources 的 keep 那一支)。
// 闪卡的几个版本都在运行时从原件(Forsion-Instrumentality-Project/forsion-plugin-flashcards)现生成,版本号真的变:
//   cmd   = 补丁号 +1:「从当前笔记生成卡组」的命令 id 改名(flashcards-from-note → flashcards-generate),「打开复习台」只改标题;
//   cls   = 补丁号 +2:复习台头部的类名 fc-hdr 换成 fc-head(CSS 和两处模板一起换);
//   event = 补丁号 +3:manifest 里去掉声明过的活动 review,代码照旧记(只改清单)。
//   顺序:旧版 → cmd → 旧版 → cls(连着 4 次打开复习台)→ 旧版 → event → 旧版 → event(做完一轮复习)→ 旧版;再测菜单。
// 拓展(都是夹具):叠在闪卡上 7 个(命令改名、命令只改标题、活动可有可无 / 必需、头部按钮可有可无 / 必需、写了账号声明的),
//   叠在 Forsion Extend 上 1 个(Extend 是随包播种的真包;dev 构建从 node_modules/@forsion/extend 播种,没有时用同 id 替身,
//   用例名里写明),叠在菜单原插件上 2 个(一个点了异步出错、一个照常)。收件箱:假引擎认领 POST /agent/inbox,按信里的版本号逐封数。
//   V*  开关开着,逐条见下面 judgeUpgradeOn。
//   VO* 开关关着(同一份夹具、同样的换版和操作):拓展都挡下,换版前后什么都没发生 —— 没信、没有拓展节点、拓展那几步一次没跑、
//       菜单原样、localStorage 里没有拓展的记录、详情页没有「拓展」一节。
//   负对照:--nc=switch-on 时 VO 那次其实写成开,VO1–VO6 必须红;--nc=upgrade-noop(隐含 --only upgrade)时 V 那次「新版」
//   只升版本号、什么都没改,菜单项只错两次,两个看账号的拓展去掉 extends(变成普通插件)、闪卡那份 JSON 不改格式 —— V2–V18 必须红,V1 照绿。
const UPG = {
  RENAME: 'v-cmd-rename', TITLE: 'v-cmd-title', SIG_OPT: 'v-sig-opt', SIG_REQ: 'v-sig-req', VIEW: 'v-view', VIEW_REQ: 'v-view-req',
  ACCT_DECL: 'v-acct-declared', ACCT_EXT: 'v-acct-extend', MENU_BASE: 'v-menu-base', MENU_BAD: 'v-menu-bad', MENU_GOOD: 'v-menu-good',
}
/** 叠在闪卡上的(闪卡换代码时跟着重起)。 */
const UPG_ON_FC = [UPG.RENAME, UPG.TITLE, UPG.SIG_OPT, UPG.SIG_REQ, UPG.VIEW, UPG.VIEW_REQ, UPG.ACCT_DECL]
const UPG_ADDONS = [...UPG_ON_FC, UPG.ACCT_EXT, UPG.MENU_BAD, UPG.MENU_GOOD]
const UPG_NAME = {
  [UPG.RENAME]: 'Upgrade smoke: from-note step', [UPG.TITLE]: 'Upgrade smoke: open step',
  [UPG.SIG_OPT]: 'Upgrade smoke: review listener (optional)', [UPG.SIG_REQ]: 'Upgrade smoke: review listener (required)',
  [UPG.VIEW]: 'Upgrade smoke: header button (optional)', [UPG.VIEW_REQ]: 'Upgrade smoke: header button (required)',
  [UPG.ACCT_DECL]: 'Upgrade smoke: declares account', [UPG.ACCT_EXT]: 'Upgrade smoke: on Forsion Extend',
  [UPG.MENU_BASE]: 'Upgrade smoke menu base', [UPG.MENU_BAD]: 'Upgrade smoke: failing menu item', [UPG.MENU_GOOD]: 'Upgrade smoke: working menu item',
}
const UPG_MENU_CMD = 'Upgrade probe menu', UPG_MENU_ITEM = 'Upgrade probe item', UPG_BAD = 'Bad add-on item', UPG_GOOD = 'Good add-on item'
/** 第 2 期第 2 步:本机做的读数据的拓展(造物里的开发副本,只在开着那次做)。 */
const UPG_DATA = 'v-data', UPG_DATA_NAME = 'Upgrade smoke: data reader'
const dayKey = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` }
/** 闪卡另存的那份 JSON:旧格式 / 新格式(换到 cmd 时改成新格式;lastNudgeDate 设成今天,闪卡今天不再写这份)。 */
const fcJson = (shape) => JSON.stringify(shape === 'new' ? { settings: { dailyLimit: 20 }, lastNudgeDate: dayKey() } : { settings: { limit: 20 }, lastNudgeDate: dayKey() })
/** 汇总信(第 2 期第 2 步)认标题;第 1 期按原插件那封认正文里的版本号。 */
const isSummary = (l) => /核对了上面的拓展|Add-ons checked after/.test(l.title)
const GENERATE_CMD = 'amadeus:flashcards:flashcards-generate'

const fcSources = () => ({
  manifest: JSON.parse(fs.readFileSync(path.join(PLUGIN_SRC, 'manifest.json'), 'utf8')),
  code: fs.readFileSync(path.join(PLUGIN_SRC, 'main.js'), 'utf8'),
})
const bumpPatch = (v, n) => {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v))
  if (!m) throw new Error(`闪卡的版本号「${v}」不是 x.y.z`)
  return `${m[1]}.${m[2]}.${Number(m[3]) + n}`
}
/** 换掉每一处 `from`;不到 `min` 处就抛(闪卡改了写法,夹具要跟着改 —— 不能让「没替换上」冒充「没改名」)。 */
const swapAll = (text, from, to, min = 1) => {
  const n = text.split(from).length - 1
  if (n < min) throw new Error(`闪卡 main.js 里「${from}」只有 ${n} 处(要至少 ${min} 处):闪卡改了写法,换版夹具要跟着改`)
  return text.split(from).join(to)
}
/** 闪卡的一个版本(从原件现生成,见上)。noop(负对照):只升版本号,别的一字不改(显式跳过补丁,不靠替换没命中)。 */
function fcVariant(src, kind, noop) {
  const manifest = JSON.parse(JSON.stringify(src.manifest))
  let code = src.code
  if (kind !== 'base') {
    manifest.version = bumpPatch(src.manifest.version, { cmd: 1, cls: 2, event: 3 }[kind])
    if (!noop && kind === 'cmd') {
      code = swapAll(code, "id: 'flashcards-from-note'", "id: 'flashcards-generate'")
      code = swapAll(code, "cmdOpen: '记忆闪卡:打开复习台'", "cmdOpen: '记忆闪卡:打开复习台(新版)'")
      code = swapAll(code, "cmdOpen: 'Flashcards: Open review board'", "cmdOpen: 'Flashcards: Open review board (new)'")
    } else if (!noop && kind === 'cls') {
      code = swapAll(code, 'fc-hdr', 'fc-head', 3)
    } else if (!noop && kind === 'event') {
      if (!(manifest.events || []).some((e) => e && e.name === 'review')) throw new Error('闪卡 manifest 里没有声明活动 review:换版夹具要跟着改')
      manifest.events = manifest.events.filter((e) => e.name !== 'review')
    }
  }
  return { kind, version: manifest.version, manifest, code }
}
function writeFlashcards(dir, variant) {
  fs.mkdirSync(dir, { recursive: true })
  for (const f of ['icon.png', 'README.md', 'CHANGELOG.md']) {
    if (fs.existsSync(path.join(PLUGIN_SRC, f)) && !fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(PLUGIN_SRC, f), path.join(dir, f))
  }
  for (const d of ['skills', 'spaces']) {
    if (fs.existsSync(path.join(PLUGIN_SRC, d)) && !fs.existsSync(path.join(dir, d))) fs.cpSync(path.join(PLUGIN_SRC, d), path.join(dir, d), { recursive: true })
  }
  fs.writeFileSync(path.join(dir, 'main.js'), COUNTER('flashcards') + OPEN_RUNS + variant.code)
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(variant.manifest, null, 2))
}

function writeUpgradeFixture(home, root, base, noop) {
  const plugins = path.join(home, 'plugins')
  const fcDir = path.join(plugins, 'flashcards')
  writeFlashcards(fcDir, base)
  const J = JSON.stringify
  const head = 'const s = globalThis.__addonSmoke; const v = s.v || (s.v = { ver: {}, open: {}, act: {}, ach: {}, flip: {}, acct: {}, menu: {} })\n'
  const acct = "({ hasBase: !!ctx.base, baseId: ctx.base ? ctx.base.id : null, baseVersion: ctx.base ? ctx.base.version : null, hasAccount: !!ctx.account, request: !!ctx.account && 'request' in ctx.account })"
  const inc = (bucket, key) => `v.${bucket}[${J(key)}] = (v.${bucket}[${J(key)}] || 0) + 1`
  const put = (id, manifest, code) => {
    const dir = path.join(plugins, id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'manifest.json'), J({ id, name: UPG_NAME[id], version: '0.1.0', main: 'main.js', description: 'addon-smoke upgrade fixture', ...manifest }))
    fs.writeFileSync(path.join(dir, 'main.js'), `${COUNTER(id)}${head}const ID = ${J(id)}\n${code}`)
  }
  const onFc = { apiVersion: 2, extends: { id: 'flashcards' } }
  // 第 6 条:一个挂在要改名的命令上(另一步挂在「打开复习台」:必需的那条没对上,它也跟着停),一个只挂在只改标题的命令上
  put(UPG.RENAME, onFc, `v.ver[ID] = ctx.base.version
ctx.base.commands.after('flashcards-from-note', () => { ${inc('open', `${UPG.RENAME}:note`)} })
ctx.base.commands.after('flashcards-open', () => { ${inc('open', UPG.RENAME)} })
`)
  put(UPG.TITLE, onFc, `v.ver[ID] = ctx.base.version
ctx.base.commands.after('flashcards-open', () => { ${inc('open', UPG.TITLE)} })
`)
  // 听事那一路:点名听的活动可有可无(同一拓展的成就照收)/ 必需(同一拓展接在「打开复习台」后面那一步跟着停)
  put(UPG.SIG_OPT, onFc, `v.ver[ID] = ctx.base.version
ctx.base.on('activity:review', (e) => { (v.act[ID] = v.act[ID] || []).push(e.detail && e.detail.count) }, { optional: true })
ctx.base.on('achievement:review', () => { ${inc('ach', UPG.SIG_OPT)} })
`)
  put(UPG.SIG_REQ, onFc, `v.ver[ID] = ctx.base.version
ctx.base.on('activity:review', (e) => { (v.act[ID] = v.act[ID] || []).push(e.detail && e.detail.count) })
ctx.base.commands.after('flashcards-open', () => { ${inc('open', UPG.SIG_REQ)} })
`)
  // 第 11 条:头部按钮挂在 .fc-hdr(可有可无 / 必需);评分区(翻面后才有)上的挂件是必需的;翻面按钮上听点击
  const viewAddon = (id, hdrOptional) => put(id, onFc, `v.ver[ID] = ctx.base.version
const view = ctx.base.view('review')
const hdr = document.createElement('button'); hdr.className = 'fc-btn ghost sm'; hdr.dataset.vHdr = ID; hdr.textContent = 'V'
view.insert('.fc-hdr', hdr, { id: 'hdr'${hdrOptional ? ', optional: true' : ''} })
${hdrOptional ? "const rate = document.createElement('span'); rate.dataset.vRate = ID; rate.textContent = '·'\nview.insert('.fc-rate', rate, { id: 'rate' })\n" : ''}view.on('.fc-flip .fc-btn', 'click', () => { v.flip[ID] = (v.flip[ID] || 0) + 1 }, { id: 'flip' })
`)
  viewAddon(UPG.VIEW, true)
  viewAddon(UPG.VIEW_REQ, false)
  // 第 13 条:manifest 里写了「要账号请求」的声明(第 1 期没有这种声明,随便写一个像的);叠在 Extend 上的;对照是菜单原插件(普通插件)
  put(UPG.ACCT_DECL, noop ? { apiVersion: 1, permissions: ['account'] } : { ...onFc, permissions: ['account'] }, `v.acct[ID] = ${acct}
if (ctx.base) v.ver[ID] = ctx.base.version
`)
  put(UPG.ACCT_EXT, noop ? { apiVersion: 1 } : { apiVersion: 2, extends: { id: 'forsion-extend' } }, `v.acct[ID] = ${acct}\n`)
  // 第 5 条菜单那一路:原插件弹一个菜单;一个拓展往里加一项、点了异步出错(负对照只错两次),另一个加一项照常
  put(UPG.MENU_BASE, { apiVersion: 1 }, `v.acct[ID] = ${acct}
ctx.registerCommand({ id: 'v-menu-open', title: ${J(UPG_MENU_CMD)}, run() { ctx.ui.contextMenu(320, 240, [{ label: ${J(UPG_MENU_ITEM)}, run() { ${inc('menu', 'base')} } }]) } })
`)
  put(UPG.MENU_BAD, { apiVersion: 2, extends: { id: UPG.MENU_BASE } }, `const LIMIT = ${noop ? 2 : 1e9}
ctx.base.menu({ has: ${J(UPG_MENU_ITEM)} }).add({ id: 'bad', label: ${J(UPG_BAD)}, async run() { ${inc('menu', 'bad')}; if (v.menu.bad <= LIMIT) throw new Error('menu boom ' + v.menu.bad) } })
`)
  put(UPG.MENU_GOOD, { apiVersion: 2, extends: { id: UPG.MENU_BASE } }, `ctx.base.menu({ has: ${J(UPG_MENU_ITEM)} }).add({ id: 'good', label: ${J(UPG_GOOD)}, run() { ${inc('menu', 'good')} } })
`)
  // Forsion Extend:dev 构建从 <desktop>/node_modules/@forsion/extend 播种进 TANGU_HOME/plugins(electron/builtinPlugins.ts);没有就放同 id 替身
  const realExtend = fs.existsSync(path.join(root, 'node_modules/@forsion/extend/manifest.json'))
  if (!realExtend) {
    const dir = path.join(plugins, 'forsion-extend')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'manifest.json'), J({ id: 'forsion-extend', name: 'Forsion Extend (stand-in)', version: '0.0.1', apiVersion: 1, main: 'main.js' }))
    fs.writeFileSync(path.join(dir, 'main.js'), COUNTER('forsion-extend'))
  }
  // 智库:一个 5 张卡的卡组(换版那几段只翻面不评分,event 那段做完一轮)
  const vault = path.join(home, 'vault')
  const work = path.join(vault, 'Plugins', 'flashcards')
  fs.mkdirSync(work, { recursive: true })
  const deckRel = 'Plugins/flashcards/Smoke.deck.md'
  const lines = ['---', 'deck: Smoke', 'fsrs: {}', '---', '']
  for (let i = 1; i <= 5; i++) lines.push(`<!-- card:c${i} -->`, `Q: Question ${i}`, `A: Answer ${i}`, '')
  fs.writeFileSync(path.join(vault, deckRel), lines.join('\n'))
  fs.writeFileSync(path.join(work, '.deck-index.json'), JSON.stringify({ decks: [{ path: deckRel, name: 'Smoke', cards: 5, due: 0, fresh: 5, nextDue: null, touched: Date.now() }] }, null, 2))
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  // 第 2 期第 2 步:闪卡另存的那份 JSON(旧格式);读数据的拓展是本机做的,在台架里走造物流程现做(见 upgradeHalf)
  const jsonFile = path.join(home, 'plugins-data', 'flashcards.json')
  fs.mkdirSync(path.dirname(jsonFile), { recursive: true })
  fs.writeFileSync(jsonFile, fcJson('old'))
  return { udDev, fcDir, realExtend, jsonFile, onFc: noop ? UPG_ON_FC.filter((id) => id !== UPG.ACCT_DECL) : UPG_ON_FC }
}

/** 设置浮窗里打开某个插件的详情页(从列表点进去)。 */
async function openPluginDetail(fl, baseId) {
  if (await fl.locator(`[data-plugin-detail="${baseId}"]`).count()) return true
  if (await fl.locator('[data-plugin-back]').count()) await fl.locator('[data-plugin-back]').first().click().catch(() => {})
  await pluginCards(fl)
  await fl.locator(`.plugin-card[data-plugin-id="${baseId}"] b`).first().click()
  return waitFor(async () => (await fl.locator(`[data-plugin-detail="${baseId}"]`).count()) === 1, 8000)
}
/** 详情页「拓展」一节里这几行:状态标签(data-addon-state)、那行说明、开关。没有这一行 = null。 */
const readAddonRows = (fl, ids) => fl.evaluate((list) => Object.fromEntries(list.map((id) => {
  const row = document.querySelector(`[data-setting-anchor="plugin-addon:${CSS.escape(id)}"]`)
  if (!row) return [id, null]
  const st = row.querySelector('[data-addon-state]')
  return [id, {
    state: st ? st.getAttribute('data-addon-state') : null,
    badge: st ? (st.textContent || '').trim() : '',
    line: (row.querySelector('[data-addon-touched]')?.textContent || '').replace(/\s+/g, ' ').trim(),
    switch: row.querySelector('[data-plugin-switch]')?.getAttribute('aria-checked') ?? null,
  }]
})), ids)
/** 设置 › 插件 › 已安装插件 ›「开发工具」›「重新加载」(和商店升级插件同一个函数 reloadPluginsAndAnnounce)。 */
async function clickPluginReload(fl) {
  if (await fl.locator('[data-plugin-back]').count()) await fl.locator('[data-plugin-back]').first().click().catch(() => {})
  await pluginCards(fl)
  const group = fl.locator('details.plugin-management-group').filter({ has: fl.locator('summary', { hasText: /^\s*(开发工具|Developer tools)\s*$/ }) }).first()
  await group.evaluate((d) => { d.open = true })
  await group.locator('button', { hasText: /^\s*(重新加载|Reload)\s*$/ }).first().click()
}

async function upgradeHalf(root, { addonsOn, label, noop }) {
  // 判哪一套看 label(on / noop = 开着那套 V;off / nc = 关着那套 VO);addonsOn 只管配置里写什么
  const expectOn = label === 'on' || label === 'noop'
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  const src = fcSources()
  const vers = { base: fcVariant(src, 'base', noop), cmd: fcVariant(src, 'cmd', noop), cls: fcVariant(src, 'cls', noop), event: fcVariant(src, 'event', noop) }
  const fx = writeUpgradeFixture(home, root, vers.base, noop)
  const letters = []
  const stub = await startStubEngine({
    sessions: [], messages: [],
    handle: async ({ path: p, method, body }) => {
      if (p !== '/agent/inbox' || method !== 'POST') return undefined
      const b = await body()
      letters.push({ title: String(b.title ?? ''), body: String(b.body ?? ''), sender: String(b.sender_id ?? '') })
      return { ok: true, id: `smoke-letter-${letters.length}` }
    },
  })
  writeShellConfig(fx.udDev, stub.url, addonsOn)
  const verRe = (ver) => new RegExp(`(^|[^\\d.])${ver.replace(/\./g, '\\.')}([^\\d.]|$)`)
  const lettersFor = (ver) => letters.filter((l) => l.sender === 'plugin:flashcards' && verRe(ver).test(isSummary(l) ? l.title : l.body))
  const letterWait = expectOn && !noop ? 10000 : 3000
  const snap = { label, addonsOn, noop, versions: Object.fromEntries(Object.entries(vers).map(([k, x]) => [k, x.version])), realExtend: fx.realExtend, onFc: fx.onFc }
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `upgrade-${label}-${name}.png`) }).catch(() => {})
  let app
  let fl = null
  try {
    const run = await launch(root, home, stub)
    app = run.app
    const { win } = run
    const sm = () => smoke(win)
    const vOf = async () => (await sm()).v || {}
    const cnt = (o, k) => (o && o[k]) || 0
    const inView = (sel) => win.evaluate(([host, q]) => { const h = document.querySelector(host); return h ? h.querySelectorAll(q).length : -1 }, [FC_HOST, sel])
    const addonNodes = () => win.evaluate(() => document.querySelectorAll('[data-forsion-addon]').length)
    const dismiss = async () => { for (const b of await win.locator('.ntf-close').all()) await b.click().catch(() => {}) }
    // 复习台开没开:头部的刷新按钮(cls 那版类名换了,不能认 .fc-hdr)
    const reviewShown = async () => (await win.locator(`${FC_HOST} [data-refresh]`).count()) > 0
    /** 命令面板跑「打开复习台」:原动作真跑了一次、复习台画出来;回三个接在后面那一步各跑了几次。 */
    const runOpen = async () => {
      const b = await vOf(), r0 = (await sm()).openRuns || 0
      await win.bringToFront().catch(() => {})
      const opened = await runPalette(win, '打开复习台', async () => ((await sm()).openRuns || 0) > r0 && await reviewShown())
      await win.waitForTimeout(600) // 接在后面那一步、锚点挂上
      const a = await vOf()
      const d = (k) => cnt(a.open, k) - cnt(b.open, k)
      return { opened, openRuns: ((await sm()).openRuns || 0) - r0, rename: d(UPG.RENAME), title: d(UPG.TITLE), sigReq: d(UPG.SIG_REQ) }
    }
    // 关复习台:DOM 派发点标签页的关闭(当初是为了绕开宿主看图器全局 .iv 截走鼠标;那个已修,见 T3 / T3b,这里没改回真鼠标)
    const closeReview = async () => { await closeReviewTab(win); return waitFor(async () => (await win.locator(FC_HOST).count()) === 0, 6000) }
    /** 翻面:回两个视图拓展的翻面监听各响了几次、评分区里的挂件有几个。 */
    const flip = async () => {
      await dismiss()
      const f0 = await vOf()
      const btn = win.locator(`${FC_HOST} .fc-flip .fc-btn`)
      const flipped = await waitFor(async () => (await btn.count()) > 0, 8000) && (await btn.first().click().then(() => true, () => false))
        && await waitFor(async () => (await inView('.fc-rate')) > 0, 5000)
      await win.waitForTimeout(400)
      const f1 = await vOf()
      return { flipped, view: cnt(f1.flip, UPG.VIEW) - cnt(f0.flip, UPG.VIEW), req: cnt(f1.flip, UPG.VIEW_REQ) - cnt(f0.flip, UPG.VIEW_REQ), rate: await inView(`[data-v-rate="${UPG.VIEW}"]`) }
    }
    const hdrs = async () => ({ view: await inView(`[data-v-hdr="${UPG.VIEW}"]`), req: await inView(`[data-v-hdr="${UPG.VIEW_REQ}"]`), fcHdr: await inView('.fc-hdr'), fcHead: await inView('.fc-head') })
    /** 第 2 期第 1 步:主窗 localStorage 里闪卡「拓展面」的快照、几个拓展「上次体检」的记录(原样 JSON;读不出来 = 'unreadable')。 */
    const records = () => win.evaluate(([surfaceKey, checkedPrefix, ids]) => {
      const read = (k) => { const raw = localStorage.getItem(k); if (raw == null) return null; try { return JSON.parse(raw) } catch { return 'unreadable' } }
      return { surface: read(surfaceKey), checked: Object.fromEntries(ids.map((id) => [id, read(checkedPrefix + id)])) }
    }, [SURFACE_KEY, CHECKED_PREFIX, UPG_ON_FC])
    // 设置浮窗:同一个一直开着(点「重新加载」用);fresh = 关掉重开(锚点的打开次数记在 localStorage,浮窗不跟着重新体检)
    const settings = async (fresh = false) => {
      if (fl && fresh) { await fl.close().catch(() => {}); fl = null; await win.waitForTimeout(400) }
      if (!fl || fl.isClosed()) { fl = await openSettings(app, win, 'amadeus-plugins'); fl.on('dialog', (d) => { void d.accept() }) }
      return fl
    }
    const rows = async (baseId, ids) => { const f = await settings(); if (!(await openPluginDetail(f, baseId))) return null; return readAddonRows(f, ids) }
    const rowsUntil = async (baseId, ids, pred, timeout = 8000) => {
      let last = null
      await waitFor(async () => { last = await rows(baseId, ids); return !!last && pred(last) }, timeout, 500)
      return last
    }
    // 退回旧版或活动恢复后，等判定用的每一行都出现。还没渲染的行也读不到状态标签。
    const restoredRows = () => rowsUntil('flashcards', UPG_ON_FC, (r) => !expectOn || noRowState(r, fx.onFc))
    // 换版:改写闪卡的文件 → 设置里点「重新加载」→ 等主窗真换上(代码变了:闪卡 setup 恰好多一次;开着时叠在它上面的拓展也各多一次、
    // 读到的 ctx.base.version 是新版。只改清单:谁都不重起)
    let current = vers.base
    const reloadTo = async (key) => {
      const next = vers[key]
      const codeChanged = next.code !== current.code
      if (await win.locator(FC_HOST).count()) await closeReview() // 别让重载拆掉开着的复习台(那次卸载会按旧登记记一笔打开次数)
      const before = await sm()
      if (key === 'cmd' && expectOn && !noop) fs.writeFileSync(fx.jsonFile, fcJson('new')) // 原插件新版把自己那份 JSON 改了格式(V17)
      writeFlashcards(fx.fcDir, next)
      await clickPluginReload(await settings())
      const follow = expectOn ? fx.onFc : []
      let ok
      if (codeChanged) {
        ok = await waitFor(async () => {
          const x = await sm()
          return cnt(x.up, 'flashcards') === cnt(before.up, 'flashcards') + 1
            && follow.every((id) => cnt(x.up, id) === cnt(before.up, id) + 1 && x.v?.ver?.[id] === next.version)
        }, 25000, 300)
      } else {
        await win.waitForTimeout(3000)
        // 设置窗重载后才广播。只改清单时 setup 次数不变，等主窗写完目标版的快照和活动监听拓展的体检记录。
        const ready = !expectOn || await waitFor(async () => {
          const { surface, checked } = await records()
          return surface?.versions?.at(-1)?.version === next.version && checked[UPG.SIG_REQ]?.baseVersion === next.version
        }, 25000, 300)
        ok = ready && cnt((await sm()).up, 'flashcards') === cnt(before.up, 'flashcards')
      }
      current = next
      await win.waitForTimeout(800) // 体检(微任务)和发信落定
      await win.bringToFront().catch(() => {})
      return { key, version: next.version, codeChanged, ok }
    }

    // ── 旧版
    snap.list0 = await listPlugins(win)
    snap.s0 = await sm()
    snap.p0 = { open: await runOpen(), hdr: await hdrs() }
    snap.p0.flip = await flip()
    snap.p0.addonNodes = await addonNodes()
    await shot(win, 'base-review')
    await closeReview()
    snap.p0.rows = await rows('flashcards', UPG_ON_FC)
    snap.p0.letters = letters.length
    snap.p0.rec = await records()

    // ── 第 2 期第 2 步(V17):本机做的读数据的拓展(造物 → 在 Forsion 中加载;只在开着那次做)。它接在「打开复习台」后面读 settings.limit;
    //    __dataProbe 让台架直接读一次(主窗那个实例)
    const D = snap.data = { made: false }
    const dataRow = async () => (await rows('flashcards', [UPG_DATA]))?.[UPG_DATA] ?? null
    const dataProbe = () => win.evaluate(() => (globalThis.__dataProbe ? globalThis.__dataProbe() : 'no-probe'))
    if (expectOn) {
      try {
        const made = await win.evaluate(() => window.tangu.productsCreate('upgrade-data-reader'))
        fs.writeFileSync(path.join(made.dir, 'manifest.json'), JSON.stringify({ id: UPG_DATA, name: UPG_DATA_NAME, version: '0.1.0', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards' } }))
        fs.writeFileSync(path.join(made.dir, 'main.js'), `${COUNTER(UPG_DATA)}const s = globalThis.__addonSmoke; const v = s.v || (s.v = { ver: {}, open: {}, act: {}, ach: {}, flip: {}, acct: {}, menu: {} })
v.data = v.data || []
const read = () => ctx.base.data.read().then((d) => String(d && d.settings ? d.settings.limit : 'none'), (e) => 'error:' + (e && e.code) + ':' + (e && e.reason))
globalThis.__dataProbe = read
ctx.base.commands.after('flashcards-open', () => { v.dataAfter = (v.dataAfter || 0) + 1; return read().then((x) => { v.data.push(x) }) })
`)
        const prod = await win.evaluate((dir) => window.tangu.productsEnsure(dir), made.dir)
        await win.evaluate((id) => window.tangu.productsUpdate(id, { devLoad: true }), prod.id)
        D.made = await waitFor(async () => cnt((await sm()).up, UPG_DATA) > 0, 20000)
      } catch (e) { D.err = String(e && e.message) }
      D.open = await runOpen()
      await closeReview()
      await waitFor(async () => ((await vOf()).data || []).length > 0, 5000)
      D.base = { data: (await vOf()).data || [], probe: await dataProbe(), row: await dataRow() }
      await win.waitForTimeout(1000) // 读过的字段落盘、上次体检记下这个拓展
    }

    // ── cmd:命令改名 + 只改标题(检查第 6 条)
    const A = snap.A = { reload: await reloadTo('cmd') }
    if (expectOn) await waitFor(async () => cnt((await sm()).up, UPG_DATA) >= 2, 15000) // 读数据的拓展跟着闪卡重起了
    if (expectOn) await waitFor(() => lettersFor(vers.cmd.version).length > 0, letterWait)
    A.rows = await rowsUntil('flashcards', UPG_ON_FC, (r) => !expectOn || noop || r[UPG.RENAME]?.state === 'mismatch')
    const Dc = D.cmd = {}
    if (expectOn) {
      Dc.row = (await rowsUntil('flashcards', [UPG_DATA], (r) => noop || r[UPG_DATA]?.state === 'data-changed'))?.[UPG_DATA] ?? null
      Dc.button = await fl.locator(`[data-addon-confirm-data="${UPG_DATA}"]`).count()
      await fl.locator(`[data-setting-anchor="plugin-addon:${UPG_DATA}"]`).first().scrollIntoViewIfNeeded().catch(() => {})
      // 交付自查的截图(亮 / 暗各一张;不判):「拓展」一节里「数据格式变了 · 等你确认」那一行和「仍然启用」
      if (label === 'on') {
        const section = () => fl.locator('[data-plugin-addons]').first()
        await section().screenshot({ path: path.join(OUT, 'upgrade-on-data-changed-light.png') }).catch(() => {})
        // 暗色:照用户在外观里选「深色」那样写明暗偏好、重载设置窗(这个窗口的偏好不跟系统),拍完原样改回
        const prev = await fl.evaluate(() => [localStorage.getItem('forsion_theme_pref'), localStorage.getItem('forsion_theme')])
        const setPref = (pair) => fl.evaluate(([p, m]) => {
          for (const [k, v] of [['forsion_theme_pref', p], ['forsion_theme', m]]) { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v) }
        }, pair)
        try {
          await setPref(['dark', 'dark'])
          await fl.reload()
          await openPluginDetail(fl, 'flashcards')
          await waitFor(async () => (await fl.locator(`[data-addon-confirm-data="${UPG_DATA}"]`).count()) === 1, 8000)
          await fl.locator(`[data-setting-anchor="plugin-addon:${UPG_DATA}"]`).first().scrollIntoViewIfNeeded().catch(() => {})
          await fl.waitForTimeout(600)
          await section().screenshot({ path: path.join(OUT, 'upgrade-on-data-changed-dark.png') }).catch(() => {})
        } finally {
          await setPref(prev)
          await fl.reload().catch(() => {})
          await openPluginDetail(fl, 'flashcards').catch(() => {})
          await waitFor(async () => (await fl.locator(`[data-addon-confirm-data="${UPG_DATA}"]`).count()) === 1, 8000)
        }
      }
      Dc.probe = await dataProbe()
      Dc.json = fs.readFileSync(fx.jsonFile, 'utf8')
      Dc.after0 = (await vOf()).dataAfter || 0
    }
    await shot(fl, 'cmd-settings')
    await win.bringToFront().catch(() => {})
    A.palette = await paletteRows(win)
    A.open = await runOpen()
    await closeReview()
    await win.waitForTimeout(1500) // 再等一等:有第二封就数得到
    A.letters = lettersFor(vers.cmd.version)
    A.rec = await records()
    if (expectOn) {
      const v1 = await vOf()
      Dc.after1 = v1.dataAfter || 0
      Dc.lastData = (v1.data || []).slice(-1)[0] ?? null
      // 点「仍然启用」(设置浮窗里点的 → 写在浮窗;主窗经 storage 事件跟上)
      if (Dc.button) await fl.locator(`[data-addon-confirm-data="${UPG_DATA}"]`).first().click().catch(() => {})
      Dc.rowAfter = (await rowsUntil('flashcards', [UPG_DATA], (r) => !!r[UPG_DATA] && !r[UPG_DATA].state))?.[UPG_DATA] ?? null
      await waitFor(async () => (await dataProbe()) !== 'error:addon-data-denied:data-changed', 5000)
      Dc.probeAfter = await dataProbe()
      Dc.jsonAfter = fs.readFileSync(fx.jsonFile, 'utf8')
      Dc.ok = await win.evaluate((k) => localStorage.getItem(k), `forsion.pluginAddons.dataOk.v1.${UPG_DATA}`)
      await shot(fl, 'cmd-data-confirmed')
    }
    A.back = { reload: await reloadTo('base') }
    A.back.rows = await restoredRows()
    A.back.rec = await records()
    A.back.open = await runOpen()
    await closeReview()
    A.back.letters = letters.length

    // ── cls:类名改名(检查第 11 条)。连着 4 次打开复习台:第 1 次翻面,第 2、3 次不翻,第 3 次关掉之后才该判没对上,第 4 次再翻面
    const C = snap.C = { reload: await reloadTo('cls'), nodes: [] }
    C.c1 = { open: await runOpen(), hdr: await hdrs(), rateBefore: await inView(`[data-v-rate="${UPG.VIEW}"]`) }
    C.c1.flip = await flip()
    C.nodes.push(await addonNodes())
    await shot(win, 'cls-open1')
    await closeReview()
    C.c2 = { open: await runOpen() }
    C.nodes.push(await addonNodes())
    await closeReview()
    C.lettersAfter2 = lettersFor(vers.cls.version).length
    await settings(true)
    C.rowsAfter2 = await rows('flashcards', UPG_ON_FC)
    C.c3 = { open: await runOpen() }
    C.nodes.push(await addonNodes())
    await closeReview()
    if (expectOn) await waitFor(() => lettersFor(vers.cls.version).length > 0, letterWait)
    C.rowsStale = await rows('flashcards', [UPG.VIEW, UPG.VIEW_REQ]) // 第 3 次之前开的那个设置窗:跟没跟上(只记下,不判)
    await settings(true)
    C.rows3 = await rowsUntil('flashcards', UPG_ON_FC, (r) => !expectOn || noop || (r[UPG.VIEW]?.state === 'partial' && r[UPG.VIEW_REQ]?.state === 'mismatch'))
    await shot(fl, 'cls-settings')
    C.c4 = { open: await runOpen() }
    C.c4.flip = await flip()
    C.nodes.push(await addonNodes())
    await closeReview()
    await win.waitForTimeout(1000)
    C.letters = lettersFor(vers.cls.version)
    C.back = { reload: await reloadTo('base') }
    C.cb = { open: await runOpen(), hdr: await hdrs() }
    C.cb.flip = await flip()
    await closeReview()
    C.cb.rows = await restoredRows()
    C.lettersBack = lettersFor(vers.cls.version).length

    // ── event:清单里去掉声明过的活动(代码照旧记)。换版 → 退回(一次都没记过)→ 再换版 → 做完一轮复习 → 退回
    const B = snap.B = { reload: await reloadTo('event') }
    const sigBroken = (r) => r[UPG.SIG_OPT]?.state === 'partial' && r[UPG.SIG_REQ]?.state === 'mismatch'
    if (expectOn) await waitFor(() => lettersFor(vers.event.version).length > 0, letterWait)
    B.rows = await rowsUntil('flashcards', UPG_ON_FC, (r) => !expectOn || noop || sigBroken(r))
    await shot(fl, 'event-settings')
    B.open = await runOpen()
    await closeReview()
    await win.waitForTimeout(1000)
    B.letters = lettersFor(vers.event.version).length
    B.rec = await records()
    B.back = { reload: await reloadTo('base') }
    B.back.rows = await restoredRows()
    B.back.open = await runOpen()
    await closeReview()
    const G = B.again = { reload: await reloadTo('event') }
    G.rows = await rowsUntil('flashcards', UPG_ON_FC, (r) => !expectOn || noop || sigBroken(r))
    await win.waitForTimeout(1500)
    G.lettersBefore = lettersFor(vers.event.version).length
    const a0 = await vOf(), lines0 = reviewLines(home).length
    await win.bringToFront().catch(() => {})
    await runPalette(win, '打开复习台', reviewShown)
    G.rated = await reviewRound(win)
    await waitFor(async () => ((await vOf()).act?.[UPG.SIG_REQ] || []).length > ((a0.act || {})[UPG.SIG_REQ] || []).length, expectOn ? 10000 : 4000)
    await win.waitForTimeout(1200)
    const a1 = await vOf()
    const newer = (id) => ((a1.act || {})[id] || []).slice(((a0.act || {})[id] || []).length)
    G.act = { opt: newer(UPG.SIG_OPT), req: newer(UPG.SIG_REQ) }
    G.ach = cnt(a1.ach, UPG.SIG_OPT) - cnt(a0.ach, UPG.SIG_OPT)
    G.lines = reviewLines(home).length - lines0
    G.lineCount = (reviewLines(home).slice(-1)[0] || '').match(/ count=(\d+)/)?.[1] ?? null
    await closeReview()
    G.rowsAfter = await restoredRows()
    await shot(fl, 'event-recovered-settings')
    G.open = await runOpen()
    await closeReview()
    G.letters = lettersFor(vers.event.version).length
    G.rec = await records()
    B.final = { reload: await reloadTo('base') }
    B.final.rows = await restoredRows()
    B.final.rec = await records()

    // ── 菜单(检查第 5 条菜单那一路):拓展加的那一项点了异步出错,1 分钟内 3 次
    const M = snap.menu = { menus: [] }
    const holdOf = () => win.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch { return 'unreadable' } }, `${HOLD_PREFIX}${UPG.MENU_BAD}`)
    const openProbe = async () => { await win.bringToFront().catch(() => {}); return openMenu(win, UPG_MENU_CMD) }
    const clickItem = async (text) => {
      await win.locator('.plugin-menu').getByText(text, { exact: true }).first().click()
      if (!(await waitFor(async () => (await win.locator('.plugin-menu').count()) === 0, 2000))) await closeMenu(win)
    }
    const m0 = await sm()
    for (let i = 0; i < 3; i++) {
      const texts = await openProbe()
      M.menus.push(texts)
      if (texts && texts.includes(UPG_BAD)) await clickItem(UPG_BAD)
      else await closeMenu(win)
      await win.waitForTimeout(400)
    }
    if (expectOn && !noop) await waitFor(async () => (await holdOf())?.reason === 'faulted', 8000)
    else await win.waitForTimeout(1500)
    await win.waitForTimeout(600)
    M.hold = await holdOf()
    M.toasts = await win.evaluate(() => [...document.querySelectorAll('.ntf')].map((n) => (n.textContent || '').replace(/\s+/g, ' ').trim()))
    await dismiss()
    M.badRuns = cnt((await vOf()).menu, 'bad')
    M.after = await openProbe()
    if (M.after && M.after.includes(UPG_GOOD)) await clickItem(UPG_GOOD)
    else await closeMenu(win)
    M.after2 = await openProbe()
    if (M.after2 && M.after2.includes(UPG_MENU_ITEM)) await clickItem(UPG_MENU_ITEM)
    else await closeMenu(win)
    await win.waitForTimeout(400)
    await shot(win, 'menu')
    const m1 = await sm()
    M.good = cnt(m1.v?.menu, 'good') - cnt(m0.v?.menu, 'good')
    M.base = cnt(m1.v?.menu, 'base') - cnt(m0.v?.menu, 'base')
    M.upKept = [UPG.MENU_BASE, UPG.MENU_GOOD].every((id) => cnt(m1.up, id) === cnt(m0.up, id))
    M.rows = await rowsUntil(UPG.MENU_BASE, [UPG.MENU_BAD, UPG.MENU_GOOD], (r) => !expectOn || noop || r[UPG.MENU_BAD]?.state === 'faulted')
    M.errors = ''
    if (M.rows?.[UPG.MENU_BAD]?.state === 'faulted') {
      await fl.locator(`[data-addon-show-errors="${UPG.MENU_BAD}"]`).click().catch(() => {})
      await waitFor(async () => (await fl.locator(`[data-addon-errors="${UPG.MENU_BAD}"]`).count()) === 1, 3000)
      M.errors = (await fl.locator(`[data-addon-errors="${UPG.MENU_BAD}"]`).innerText().catch(() => '')).trim()
    }
    await shot(fl, 'menu-settings')

    // ── 收尾:localStorage 里拓展的记录、闪卡详情页的「拓展」一节(关着那半要什么都没有)
    snap.lsKeys = await win.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('forsion.pluginAddons.') || k.startsWith('forsion.addonAnchors.')))
    const f = await settings(true)
    await openPluginDetail(f, 'flashcards')
    await f.waitForTimeout(400)
    snap.section = await f.locator('[data-plugin-addons], [data-plugin-addons-notice]').count()
    snap.letters = letters
    snap.errors = [...new Set(run.errors.map(norm))]
  } finally {
    if (fl) await fl.close().catch(() => {})
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  return snap
}

const noRowState = (rows, ids) => !!rows && ids.every((id) => rows[id] && !rows[id].state)
const versionIn = (text, ver) => new RegExp(`(^|[^\\d.])${ver.replace(/\./g, '\\.')}([^\\d.]|$)`).test(text)

function judgeUpgradeOn(s) {
  const { base, cmd, cls, event } = s.versions
  const by = (id) => s.list0.find((p) => p.id === id)
  const v0 = s.s0.v || {}
  const N = UPG_NAME
  // 叠在闪卡上的(负对照 upgrade-noop 时看账号的那个去掉了 extends,不在闪卡的「拓展」一节里;正常跑 = UPG_ON_FC)
  const ON = s.onFc
  const othersThan = (...ids) => ON.filter((id) => !ids.includes(id))
  const p0 = s.p0
  check(`V1 开关开着(闪卡旧版 ${base}):10 个拓展都装上、各起一次,叠在闪卡上的读到旧版;打开复习台 → 三个接在后面的那一步各跑一次;两个头部按钮都在、翻面两条监听都响、评分区挂件出现;设置里没有标签,收件箱没有信`,
    UPG_ADDONS.every((id) => by(id) && !by(id).blocked && by(id).hasCode && s.s0.up[id] === 1) && s.onFc.every((id) => v0.ver?.[id] === base)
      && p0.open.opened && p0.open.openRuns === 1 && p0.open.rename === 1 && p0.open.title === 1 && p0.open.sigReq === 1
      && p0.hdr.view === 1 && p0.hdr.req === 1 && p0.flip.flipped && p0.flip.view === 1 && p0.flip.req === 1 && p0.flip.rate === 1
      && noRowState(p0.rows, ON) && p0.letters === 0,
    JSON.stringify({ list: UPG_ADDONS.map((id) => [id, by(id) ? by(id).blocked : 'missing', by(id)?.hasCode, s.s0.up[id]]), ver: v0.ver, open: p0.open, hdr: p0.hdr, flip: p0.flip, rows: p0.rows, letters: p0.letters }))
  const A = s.A
  check(`V2 检查第 6 条:换版到 ${cmd}(「从当前笔记生成卡组」的命令 id 改名,设置里点「重新加载」):只有挂在它上面的「${N[UPG.RENAME]}」停了 —— 设置里「已暂停 · 没对上」、写明它接着的命令「flashcards-from-note」在 ${cmd} 里没有了,它接在「打开复习台」后面那一步也不跑;别的 6 个拓展没有标签、照跑,闪卡原动作照跑`,
    A.reload.ok && A.reload.codeChanged && A.rows?.[UPG.RENAME]?.state === 'mismatch' && A.rows[UPG.RENAME].line.includes('「flashcards-from-note」') && versionIn(A.rows[UPG.RENAME].line, cmd)
      && noRowState(A.rows, othersThan(UPG.RENAME)) && A.open.opened && A.open.openRuns === 1 && A.open.rename === 0 && A.open.title === 1 && A.open.sigReq === 1,
    JSON.stringify({ reload: A.reload, rename: A.rows?.[UPG.RENAME], others: A.rows && othersThan(UPG.RENAME).map((id) => A.rows[id]?.state ?? 'none'), open: A.open }))
  const openRow = A.palette?.[OPEN_CMD]
  check(`V3 只改了标题的换版放行:命令面板里「打开复习台」是新标题、「从当前笔记生成卡组」换成了 flashcards-generate;挂在「打开复习台」上的「${N[UPG.TITLE]}」没有标签、那一步照跑`,
    !!openRow && openRow.title.includes('打开复习台(新版)') && !A.palette[NOTE_CMD] && !!A.palette[GENERATE_CMD] && !!A.rows?.[UPG.TITLE] && !A.rows[UPG.TITLE].state && A.open.title === 1,
    JSON.stringify({ palette: A.palette, title: A.rows?.[UPG.TITLE], open: A.open }))
  check(`V4 收件箱恰好一封信,是这一次换版的汇总(第 2 期第 2 步:换版这一轮让位给汇总,同一结果不再单发第 1 期那封「有拓展对不上」):发件人是闪卡、标题写着 ${cmd}`,
    A.letters.length === 1 && isSummary(A.letters[0]) && A.letters[0].title.includes(cmd) && A.letters[0].sender === 'plugin:flashcards'
      && !s.letters.some((l) => !isSummary(l) && versionIn(l.body, cmd)),
    JSON.stringify(A.letters.map((l) => [l.sender, l.title])))
  check(`V5 退回旧版 ${base}:「${N[UPG.RENAME]}」自动恢复(设置里没有标签、接在「打开复习台」后面那一步又跑了);没有新信`,
    A.rows?.[UPG.RENAME]?.state === 'mismatch' && A.back.reload.ok && noRowState(A.back.rows, ON) && A.back.open.rename === 1 && A.back.open.title === 1
      && A.back.letters === A.letters.length && A.letters.length === 1,
    JSON.stringify({ before: A.rows?.[UPG.RENAME]?.state ?? null, reload: A.back.reload, rows: A.back.rows && ON.map((id) => A.back.rows[id]?.state ?? 'none'), open: A.back.open, letters: A.back.letters }))
  const C = s.C
  check(`V6 检查第 11 条(前半):换版到 ${cls}(复习台头部类名 fc-hdr → fc-head)。第 1 次打开:两个头部按钮都没挂上(类名真改了);评分区翻面前还没出现,不停 —— 点翻面两条监听都响、评分区挂件出现;头两次打开之后(新开的设置窗)两行都没有标签、没有信`,
    C.reload.ok && C.reload.codeChanged && C.c1.open.opened && C.c1.hdr.fcHead === 1 && C.c1.hdr.fcHdr === 0 && C.c1.hdr.view === 0 && C.c1.hdr.req === 0 && C.c1.rateBefore === 0
      && C.c1.flip.flipped && C.c1.flip.view === 1 && C.c1.flip.req === 1 && C.c1.flip.rate === 1 && C.c2.open.opened
      && noRowState(C.rowsAfter2, [UPG.VIEW, UPG.VIEW_REQ]) && C.lettersAfter2 === 0,
    JSON.stringify({ reload: C.reload, c1: C.c1, c2: C.c2.open, rows: C.rowsAfter2 && [C.rowsAfter2[UPG.VIEW], C.rowsAfter2[UPG.VIEW_REQ]], letters: C.lettersAfter2 }))
  check(`V7 检查第 11 条:连着 3 次打开都没见到 .fc-hdr 之后,只有挂在它上面的那一条没对上 ——「${N[UPG.VIEW]}」(那条可有可无)「1 处没对上」、写明「hdr」,同一拓展的翻面监听、评分区挂件照常;「${N[UPG.VIEW_REQ]}」(那条是必需的)「已暂停 · 没对上」、它的翻面监听不再响;别的拓展、闪卡照常;这一版恰好一封信`,
    C.rows3?.[UPG.VIEW]?.state === 'partial' && C.rows3[UPG.VIEW].line.includes('「hdr」') && versionIn(C.rows3[UPG.VIEW].line, cls) && C.rows3[UPG.VIEW_REQ]?.state === 'mismatch'
      && noRowState(C.rows3, othersThan(UPG.VIEW, UPG.VIEW_REQ))
      && C.c4.open.opened && C.c4.open.openRuns === 1 && C.c4.open.title === 1 && C.c4.flip.flipped && C.c4.flip.view === 1 && C.c4.flip.req === 0 && C.c4.flip.rate === 1
      && C.letters.length === 1 && C.letters[0].body.includes(N[UPG.VIEW]) && C.letters[0].body.includes(N[UPG.VIEW_REQ]),
    JSON.stringify({ view: C.rows3?.[UPG.VIEW], req: C.rows3?.[UPG.VIEW_REQ], others: C.rows3 && othersThan(UPG.VIEW, UPG.VIEW_REQ).map((id) => C.rows3[id]?.state ?? 'none'), c4: C.c4, letters: C.letters }))
  check(`V8 退回旧版:两个头部按钮回来、两条翻面监听都响,设置里没有标签;没有新信`,
    C.rows3?.[UPG.VIEW]?.state === 'partial' && C.back.reload.ok && C.cb.open.opened && C.cb.hdr.view === 1 && C.cb.hdr.req === 1 && C.cb.flip.view === 1 && C.cb.flip.req === 1
      && noRowState(C.cb.rows, ON) && C.lettersBack === 1,
    JSON.stringify({ reload: C.back.reload, hdr: C.cb.hdr, flip: C.cb.flip, rows: C.cb.rows && ON.map((id) => C.cb.rows[id]?.state ?? 'none'), letters: C.lettersBack }))
  const B = s.B
  const sigLine = `它听的活动「review」在 ${event} 里没有声明，也还没记过`
  check(`V9 换版到 ${event}(清单里去掉声明过的活动 review、代码照旧记;只换元数据,原插件不重起):「${N[UPG.SIG_OPT]}」(那条可有可无)「1 处没对上」、写明「${sigLine}」;「${N[UPG.SIG_REQ]}」(那条是必需的)「已暂停 · 没对上」、它接在「打开复习台」后面那一步不跑;别的照常;恰好一封信`,
    B.reload.ok && !B.reload.codeChanged && B.rows?.[UPG.SIG_OPT]?.state === 'partial' && B.rows[UPG.SIG_OPT].line.includes(sigLine) && B.rows[UPG.SIG_REQ]?.state === 'mismatch' && B.rows[UPG.SIG_REQ].line.includes(sigLine)
      && noRowState(B.rows, othersThan(UPG.SIG_OPT, UPG.SIG_REQ)) && B.open.opened && B.open.sigReq === 0 && B.open.title === 1 && B.letters === 1,
    JSON.stringify({ reload: B.reload, opt: B.rows?.[UPG.SIG_OPT], req: B.rows?.[UPG.SIG_REQ], others: B.rows && othersThan(UPG.SIG_OPT, UPG.SIG_REQ).map((id) => B.rows[id]?.state ?? 'none'), open: B.open, letters: B.letters }))
  check(`V10 退回旧版(这件事一次都没记过):两行的标签自动没了,「${N[UPG.SIG_REQ]}」接在后面那一步又跑了`,
    B.rows?.[UPG.SIG_REQ]?.state === 'mismatch' && B.back.reload.ok && noRowState(B.back.rows, ON) && B.back.open.sigReq === 1,
    JSON.stringify({ reload: B.back.reload, rows: B.back.rows && ON.map((id) => B.back.rows[id]?.state ?? 'none'), open: B.back.open }))
  const G = B.again
  check(`V11 再换到 ${event}:又标上(同一版同一结果不再发信);做完一轮复习(${G.rated} 张)→ 闪卡记一次活动 → 两行自动复原,这一次的活动(count=${G.rated})送到两个拓展,「${N[UPG.SIG_OPT]}」的成就每张一次照收,「${N[UPG.SIG_REQ]}」那一步又跑了`,
    G.reload.ok && !!G.rows && G.rows[UPG.SIG_OPT]?.state === 'partial' && G.rows[UPG.SIG_REQ]?.state === 'mismatch' && G.lettersBefore === 1
      && G.rated === 5 && G.lines === 1 && G.lineCount === '5' && G.act.opt.join() === '5' && G.act.req.join() === '5' && G.ach === 5
      && noRowState(G.rowsAfter, ON) && G.open.sigReq === 1 && G.letters === 1,
    JSON.stringify({ rows: G.rows && [G.rows[UPG.SIG_OPT]?.state, G.rows[UPG.SIG_REQ]?.state], rated: G.rated, lines: G.lines, lineCount: G.lineCount, act: G.act, ach: G.ach, after: G.rowsAfter && ON.map((id) => G.rowsAfter[id]?.state ?? 'none'), open: G.open, letters: [G.lettersBefore, G.letters] }))
  const fcLetters = s.letters.filter((l) => l.sender === 'plugin:flashcards')
  check(`V12 全程收件箱一共 3 封(${cmd} 那封是汇总,${cls} / ${event} 各一封第 1 期那封),旧版 ${base} 下一封没有;最后退回旧版后设置里没有标签`,
    s.letters.length === 3 && fcLetters.length === 3 && [cmd, cls, event].every((x) => fcLetters.filter((l) => versionIn(isSummary(l) ? l.title : l.body, x)).length === 1)
      && !fcLetters.some((l) => versionIn(isSummary(l) ? l.title : l.body, base)) && B.final.reload.ok && noRowState(B.final.rows, ON),
    JSON.stringify({ letters: s.letters.map((l) => [l.sender, l.title, l.body.slice(0, 160)]), final: B.final.rows && ON.map((id) => B.final.rows[id]?.state ?? 'none') }))
  const M = s.menu
  check(`V13 检查第 5 条(菜单那一路):拓展往原插件菜单里加的「${UPG_BAD}」点了异步出错 3 次 → 只停这个拓展:通知一次「已暂停」,设置里那一行「已暂停 · 连续出错」、开关仍开着、「最近的错：menu boom 3」、看报错里是这三次;菜单里它那一项没了,另一个拓展的「${UPG_GOOD}」和原插件自己的那一项照常、点了都跑;原插件和另一个拓展没重起`,
    M.menus.length === 3 && M.menus.every((t) => t && t.includes(UPG_BAD) && t.includes(UPG_GOOD) && t.includes(UPG_MENU_ITEM)) && M.badRuns === 3 && M.hold?.reason === 'faulted'
      && M.toasts.filter((x) => x.includes(N[UPG.MENU_BAD]) && x.includes('已暂停')).length === 1
      && M.rows?.[UPG.MENU_BAD]?.state === 'faulted' && M.rows[UPG.MENU_BAD].switch === 'true' && M.rows[UPG.MENU_BAD].line.includes('menu boom 3')
      && ['menu boom 1', 'menu boom 2', 'menu boom 3'].every((e) => M.errors.includes(e)) && !!M.rows[UPG.MENU_GOOD] && !M.rows[UPG.MENU_GOOD].state
      && !!M.after && !M.after.includes(UPG_BAD) && M.after.includes(UPG_GOOD) && M.after.includes(UPG_MENU_ITEM) && M.good === 1 && M.base === 1 && M.upKept,
    JSON.stringify({ menus: M.menus, badRuns: M.badRuns, hold: M.hold && { reason: M.hold.reason, errors: M.hold.errors }, toasts: M.toasts, rows: M.rows, errors: M.errors, after: M.after, good: M.good, base: M.base, upKept: M.upKept }))
  const acct = v0.acct || {}
  const ext = by('forsion-extend')
  check(`V14 检查第 13 条:叠在 Forsion Extend(${s.realExtend ? `随包真包 ${ext?.version ?? '?'}` : '同 id 替身'})上的拓展,ctx.account 在、上面没有 request;manifest 里写了 permissions: ["account"] 的拓展也没有;同一次运行里普通插件(菜单原插件)有 request(对照)`,
    !!ext && !ext.blocked && ext.hasCode
      && acct[UPG.ACCT_EXT]?.hasBase && acct[UPG.ACCT_EXT].baseId === 'forsion-extend' && acct[UPG.ACCT_EXT].hasAccount && acct[UPG.ACCT_EXT].request === false
      && acct[UPG.ACCT_DECL]?.hasBase && acct[UPG.ACCT_DECL].hasAccount && acct[UPG.ACCT_DECL].request === false
      && acct[UPG.MENU_BASE]?.hasAccount === true && acct[UPG.MENU_BASE].request === true,
    JSON.stringify({ extend: ext && [ext.version, ext.blocked, ext.hasCode], acct }))
  judgeRecordsOn(s)
  judgeCheckupOn(s)
}

/** 第 2 期第 2 步(V17 / V18):数据格式变了 · 等你确认的真窗口那一路;换版汇总信的内容。 */
function judgeCheckupOn(s) {
  const { base, cmd } = s.versions
  const D = s.data || {}, Dc = D.cmd || {}
  const shape = (raw) => { try { const j = JSON.parse(raw); return j.settings && j.settings.dailyLimit === 20 && !('limit' in j.settings) } catch { return false } }
  const okRec = (() => { try { return JSON.parse(Dc.ok || 'null') } catch { return null } })()
  check(`V17 第 2 期第 2 步(检查第 6 条「数据格式变了」,真窗口):本机做的拓展「${UPG_DATA_NAME}」在 ${base} 读到 settings.limit = 20;换到 ${cmd}、闪卡那份 JSON 改成新格式后 —— 设置里那一行「数据格式变了 · 等你确认」、写明「settings.limit」没了、有「仍然启用」;它读 JSON 被拒(data-changed),接在「打开复习台」后面那一步照跑;点「仍然启用」后标签没了、读得到新格式(limit 没了)、确认按 ${cmd} 落盘;那份 JSON 全程没被改过`,
    !!D.made && (D.base?.data || []).includes('20') && D.base?.probe === '20' && !!D.base?.row && !D.base.row.state
      && Dc.row?.state === 'data-changed' && (Dc.row.line || '').includes('「settings.limit」没了') && Dc.button === 1
      && Dc.probe === 'error:addon-data-denied:data-changed' && Dc.after1 === Dc.after0 + 1 && Dc.lastData === 'error:addon-data-denied:data-changed'
      && !!Dc.rowAfter && !Dc.rowAfter.state && Dc.probeAfter === 'undefined' && !!okRec?.versions?.[cmd]
      && shape(Dc.json) && Dc.jsonAfter === Dc.json,
    JSON.stringify({ made: D.made, err: D.err, base: D.base, row: Dc.row, button: Dc.button, probe: Dc.probe, after: [Dc.after0, Dc.after1], lastData: Dc.lastData, rowAfter: Dc.rowAfter, probeAfter: Dc.probeAfter, ok: okRec, json: [Dc.json, Dc.jsonAfter === Dc.json] }))
  const L = s.A.letters[0]
  const body = L?.body || ''
  check(`V18 第 2 期第 2 步:换版汇总信按 4.5 的类带名字 ——「从 ${base} 换到 ${cmd}」;「${UPG_NAME[UPG.RENAME]}」在「没对上，已暂停」、「${UPG_DATA_NAME}」在「读的数据格式变了，等你确认」,还有「照常」的那几个;末尾一句指到「设置 › 插件」`,
    !!L && isSummary(L) && body.includes(`从 ${base} 换到 ${cmd}：`) && body.includes(`1 个没对上，已暂停（「${UPG_NAME[UPG.RENAME]}」）`)
      && body.includes(`1 个读的数据格式变了，等你确认（「${UPG_DATA_NAME}」）`) && /\d+ 个照常（/.test(body) && body.includes('设置 › 插件'),
    JSON.stringify({ title: L?.title, body }))
  if (L) console.log(`NOTE  汇总信原文:${L.title} | ${body.replace(/\n+/g, ' / ')}`)
}

/** 第 2 期第 1 步(V15 / V16):主窗 localStorage 里按版本落盘的那两份。 */
function judgeRecordsOn(s) {
  const { base, cmd, cls, event } = s.versions
  const ver = (rec, v) => (rec?.surface?.versions || []).find((x) => x.version === v) || null
  const order = (rec) => (rec?.surface?.versions || []).map((x) => x.version)
  const has = (snap, kind, name) => !!snap && Array.isArray(snap[kind]) && snap[kind].includes(name)
  const names = (snap) => snap && { commands: snap.commands, views: snap.views, events: snap.events, logged: snap.logged }
  // 桌面默认记录运行时的挂接位置。这组闪卡样例没有注册位置，快照里应当是空数组。
  const SHAPE = ['commands', 'events', 'first', 'incomplete', 'late', 'logged', 'runtimePoints', 'seen', 'version', 'views']
  const strs = (list) => Array.isArray(list) && list.every((n) => typeof n === 'string' && n.length < 80)
  const namesOnly = (rec) => rec?.surface?.v === 1 && rec.surface.packageId === 'flashcards' && (rec.surface.versions || []).every((x) =>
    JSON.stringify(Object.keys(x).sort()) === JSON.stringify(SHAPE) && ['commands', 'views', 'events', 'logged'].every((k) => strs(x[k]))
      && Array.isArray(x.runtimePoints) && x.runtimePoints.length === 0
      && strs(x.late?.commands) && strs(x.late?.views) && x.incomplete.length === 0)
  const p0 = s.p0.rec, A = s.A.rec, Ab = s.A.back.rec, B = s.B.rec, G = s.B.again.rec, F = s.B.final.rec
  const b0 = ver(p0, base), aBase = ver(A, base), aCmd = ver(A, cmd), eBase = ver(B, base), eEvent = ver(B, event), gEvent = ver(G, event)
  check(`V15 第 2 期第 1 步:原插件的「拓展面」按版本落盘(只记名字)—— 旧版 ${base} 起来就有一份(命令 flashcards-open / flashcards-from-note、视图 review、声明的活动 review);换到 ${cmd} 后两版都在:新版是 flashcards-generate、没有 flashcards-from-note,旧版那份没被改;退回旧版那一版挪到最新;${event} 那份没有声明 review,做完一轮复习后「这一版记过」里有 review;全程最多 3 个版本(最久没见过的 ${cmd} 被丢掉)`,
    [p0, A, Ab, B, G, F].every(namesOnly)
      && JSON.stringify(order(p0)) === JSON.stringify([base]) && has(b0, 'commands', 'flashcards-open') && has(b0, 'commands', 'flashcards-from-note') && has(b0, 'views', 'review') && has(b0, 'events', 'review')
      && JSON.stringify(order(A)) === JSON.stringify([base, cmd]) && JSON.stringify(names(aBase)) === JSON.stringify(names(b0))
      && has(aCmd, 'commands', 'flashcards-generate') && has(aCmd, 'commands', 'flashcards-open') && !has(aCmd, 'commands', 'flashcards-from-note') && has(aCmd, 'views', 'review')
      && JSON.stringify(order(Ab)) === JSON.stringify([cmd, base])
      && has(eBase, 'events', 'review') && !!eEvent && !has(eEvent, 'events', 'review') && !has(eEvent, 'logged', 'review')
      && has(gEvent, 'logged', 'review') && !has(gEvent, 'events', 'review')
      && order(F).length === 3 && order(F)[2] === base && !order(F).includes(cmd) && order(F).includes(cls) && order(F).includes(event),
    JSON.stringify({ p0: p0?.surface, cmd: order(A), cmdSnap: aCmd && { commands: aCmd.commands, views: aCmd.views }, back: order(Ab), event: eEvent && { events: eEvent.events, logged: eEvent.logged }, again: gEvent && { logged: gEvent.logged }, final: order(F) }).slice(0, 1500))
  const ck = (rec, id) => rec?.checked?.[id] || null
  const is = (c, v, state) => !!c && c.v === 1 && c.base === 'flashcards' && c.baseVersion === v && c.addonVersion === '0.1.0' && c.state === state
  check(`V16 第 2 期第 1 步:每个拓展「上次体检」记下原插件的版本和整体状态(主窗写)—— 旧版 ${base} 下「${UPG_NAME[UPG.RENAME]}」running;换到 ${cmd} 后它记 mismatch、只改标题那个记 running;退回旧版又是 ${base} · running;换到 ${event} 后可有可无的那个 partial、必需的 mismatch,做完一轮复习两个都回到 running`,
    is(ck(p0, UPG.RENAME), base, 'running') && is(ck(p0, UPG.TITLE), base, 'running')
      && is(ck(A, UPG.RENAME), cmd, 'mismatch') && is(ck(A, UPG.TITLE), cmd, 'running')
      && is(ck(Ab, UPG.RENAME), base, 'running')
      && is(ck(B, UPG.SIG_OPT), event, 'partial') && is(ck(B, UPG.SIG_REQ), event, 'mismatch')
      && is(ck(G, UPG.SIG_OPT), event, 'running') && is(ck(G, UPG.SIG_REQ), event, 'running'),
    JSON.stringify({ p0: p0?.checked, cmd: A?.checked && [ck(A, UPG.RENAME), ck(A, UPG.TITLE)], back: ck(Ab, UPG.RENAME), event: B?.checked && [ck(B, UPG.SIG_OPT), ck(B, UPG.SIG_REQ)], again: G?.checked && [ck(G, UPG.SIG_OPT), ck(G, UPG.SIG_REQ)] }).slice(0, 1500))
}

function judgeUpgradeOff(s) {
  const by = (id) => s.list0.find((p) => p.id === id)
  const v0 = s.s0.v || {}
  const noAddonRuns = (o) => !!o && o.rename === 0 && o.title === 0 && o.sigReq === 0
  check('VO1 开关关着:10 个拓展都挡下(blocked api)、代码没发也没跑;闪卡、菜单原插件照常;打开复习台:原动作跑一次、没有拓展的节点、翻面没人听',
    UPG_ADDONS.every((id) => by(id)?.blocked === 'api' && !by(id).hasCode && !s.s0.up[id]) && !!by('flashcards') && !by('flashcards').blocked && !!by(UPG.MENU_BASE) && !by(UPG.MENU_BASE).blocked
      && Object.keys(v0.ver || {}).length === 0 && s.p0.open.opened && s.p0.open.openRuns === 1 && noAddonRuns(s.p0.open) && s.p0.addonNodes === 0 && s.p0.flip.flipped && s.p0.flip.view === 0,
    JSON.stringify({ list: UPG_ADDONS.map((id) => [id, by(id) ? by(id).blocked : 'missing', by(id)?.hasCode]), ver: v0.ver, open: s.p0.open, nodes: s.p0.addonNodes }))
  const A = s.A
  check(`VO2 关着换版到 ${s.versions.cmd}(命令改名):闪卡真换上了(重起一次、命令面板里是 flashcards-generate、没有 flashcards-from-note),跑「打开复习台」原动作照跑一次,拓展那几步一次没跑;没有信;退回旧版同样`,
    A.reload.ok && A.reload.codeChanged && !!A.palette?.[GENERATE_CMD] && !A.palette[NOTE_CMD] && A.open.opened && A.open.openRuns === 1 && noAddonRuns(A.open)
      && A.back.reload.ok && noAddonRuns(A.back.open) && A.letters.length === 0,
    JSON.stringify({ reload: A.reload, palette: A.palette && Object.keys(A.palette), open: A.open, back: A.back.open, letters: A.letters.length }))
  const C = s.C
  check(`VO3 关着换版到 ${s.versions.cls}(类名改名)、连着打开 4 次复习台:头部是 fc-head(真改了),全程没有拓展的节点、翻面没人听;没有信`,
    C.reload.ok && C.reload.codeChanged && C.c1.hdr.fcHead === 1 && C.nodes.length === 4 && C.nodes.every((n) => n === 0) && C.c1.flip.flipped && C.c1.flip.view === 0 && C.c1.flip.req === 0
      && C.c4.flip.view === 0 && C.letters.length === 0,
    JSON.stringify({ reload: C.reload, hdr: C.c1.hdr, nodes: C.nodes, flips: [C.c1.flip, C.c4.flip], letters: C.letters.length }))
  const G = s.B.again
  check(`VO4 关着换版到 ${s.versions.event}(去掉声明的活动)再做完一轮复习:闪卡照样记了一行活动,拓展什么都没收到;没有信`,
    s.B.reload.ok && G.reload.ok && G.rated === 5 && G.lines === 1 && G.act.opt.length === 0 && G.act.req.length === 0 && G.ach === 0 && G.letters === 0 && noAddonRuns(s.B.open),
    JSON.stringify({ rated: G.rated, lines: G.lines, act: G.act, ach: G.ach, letters: G.letters }))
  const M = s.menu
  check('VO5 关着:原插件的菜单原样(只有它自己那一项),点了照跑;没有停住的记录',
    M.menus.length === 3 && M.menus.every((t) => JSON.stringify(t) === JSON.stringify([UPG_MENU_ITEM])) && M.base === 1 && M.badRuns === 0 && M.hold == null,
    JSON.stringify({ menus: M.menus, base: M.base, badRuns: M.badRuns, hold: M.hold }))
  check('VO6 关着:全程收件箱一封信都没有;localStorage 里没有拓展的记录(forsion.pluginAddons.* / forsion.addonAnchors.*,含第 2 期的拓展面快照、上次体检);闪卡详情页没有「拓展」一节',
    s.letters.length === 0 && s.lsKeys.length === 0 && s.section === 0,
    JSON.stringify({ letters: s.letters.length, lsKeys: s.lsKeys, section: s.section }))
}

// ──────────────── 第 2 期第 3 步:换版前先查 + 「有拓展对不上时先别更新」(V19–V24 / VO7,2026-12-09;`--only upgrade` 或 `--only preswap`)────────────────
// 这一段走真的商店自动更新那条路,不走「设置里重新加载」:隔离 home 里商店更新器只记着闪卡那一项(装着旧版、自动更新开着),
//   配置里的云端地址指向本段起的一个假商店(/api/market/items、/install、zip 包,新版的文件 + 一份 CHANGELOG.md);
//   起应用 → 照「检查更新」那样调 market:checkUpdates → 更新器真的下载、校验、暂存 → 主窗换版前核对;
//   关掉再起 → 主进程 init() 在窗口起来之前换上(或挡着)。
//   闪卡的新版和 V 段同一套现生成:event = 清单里去掉声明过的活动 review(听它的两个拓展:必需的会停、可有可无的少一处);
//   cmd = 命令改名(清单里没有命令,换版前查不出来,只能换上后才知道)。每个场景一份新 home、一个假商店(只听本机回环,商店条目 id 是假的)。
//   V19 开关关:预告信(恰好一封、带名字 / 原因 / 换上后才知道的处数 / 这一版的更新说明)+ 设置页那行提示、开关在且关着、state.json 没挡;
//   V20 重启:换上了;听 review 的必需那条「已暂停 · 没对上」;这次运行只有一封汇总信,预告信没再发;那行提示没了。
//   V21 开关开(state.json 里用户早先开过):挡下(state.json 记了 addonHold:版本、拓展、原因)、信写「先没换上」、提示带「仍然更新」;
//       设置里把开关拨掉 → 主进程放掉;再拨开 → 主窗重新核对、又挡下。亮 / 暗截图。
//   V22 重启:没换上(闪卡还是旧版、state.json 还是 staged),提示还在、没有新信。
//   V23 点「仍然更新」→ state.json 记 addonHoldWaived、提示回到「下次启动换上」;再重启 → 换上、一封汇总信。
//   V24 新版没有任何肯定对不上(cmd 那版,开关开着):不发预告信、没有提示、不挡;重启照常换上(换上后的体检照第 2 步)。
//   VO7 插件拓展开关关着(其余同 V21):一封信都没有、没有这一段的本机记录、state.json 不挡;重启照常换上。
// 负对照(源码级,不在本脚本里):把 electron/marketPluginUpdates.ts 的 addonHeld 改成恒 false(主进程无视落盘的「先别换」)、重建,
//   `--only preswap --preswap held` 应 V22 红(重启就换上了);改回逐字节一致再重建。`--preswap a,b` 只跑点名的场景(vo,off,held,clean)。
const MARKET_ID = 'smoke-store-flashcards'
const PRESWAP_TITLE = /有拓展会停|先没换上|will stop when|is on hold/
/** 商店更新器只记着闪卡装着旧版(没有暂存);`extra` = 用户早先的选择(「有拓展对不上时先别更新」)。 */
const seedMarket = (home, from, extra = {}) => {
  const root = path.join(home, '.market-updates')
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify({ autoUpdateAll: true, items: [{ id: MARKET_ID, name: '记忆闪卡', type: 'amadeus-plugin', slug: 'flashcards', phase: 'current', autoUpdate: true, installedVersion: from.version, ...extra }] }, null, 2))
}
/** 假商店:只卖闪卡这一个条目的新版(zip,文件在包根)。 */
async function startMarketStub(from, to) {
  const JSZip = require('jszip')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-pkg-'))
  writeFlashcards(tmp, to)
  fs.writeFileSync(path.join(tmp, 'CHANGELOG.md'), `# Changelog\n\n## ${to.version}\n\n- Smoke ${to.kind}: the review activity is now reported by the scheduler.\n\n## ${from.version}\n\n- Older notes\n`)
  const zip = new JSZip()
  const add = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) add(path.join(dir, e.name), r)
      else if (e.isFile()) zip.file(r, fs.readFileSync(path.join(dir, e.name)))
    }
  }
  add(tmp, '')
  const pkg = await zip.generateAsync({ type: 'nodebuffer' })
  fs.rmSync(tmp, { recursive: true, force: true })
  const hits = []
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    hits.push(u.pathname)
    const item = { id: MARKET_ID, name: '记忆闪卡', type: 'amadeus-plugin', installSlug: 'flashcards', latestVersion: to.version }
    const json = (v) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    if (u.pathname === '/api/market/items') return json({ items: [item] })
    if (u.pathname === `/api/market/items/${MARKET_ID}`) return json({ ...item, rawApprovedVersion: null })
    if (u.pathname === `/api/market/items/${MARKET_ID}/install`) return json({ type: 'amadeus-plugin', installSlug: 'flashcards', downloadUrl: `${url}/pkg/flashcards-${to.version}.zip`, source: 'zip', version: to.version })
    if (u.pathname === `/pkg/flashcards-${to.version}.zip`) { res.writeHead(200, { 'content-type': 'application/zip', 'content-length': pkg.length }); return res.end(pkg) }
    res.writeHead(404); res.end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return { url, hits, close: () => server.close() }
}
const marketState = (home) => { try { return JSON.parse(fs.readFileSync(path.join(home, '.market-updates', 'state.json'), 'utf8')).items.find((x) => x.id === MARKET_ID) || null } catch { return 'unreadable' } }
const installedFc = (home) => { try { return JSON.parse(fs.readFileSync(path.join(home, 'plugins', 'flashcards', 'manifest.json'), 'utf8')).version } catch { return null } }

async function preswapScenario(root, { addonsOn, label, staged, hold }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  const src = fcSources()
  const vers = { base: fcVariant(src, 'base', false), [staged]: fcVariant(src, staged, false) }
  const fx = writeUpgradeFixture(home, root, vers.base, false)
  seedMarket(home, vers.base, hold ? { holdOnAddonMismatch: true } : {})
  const market = await startMarketStub(vers.base, vers[staged])
  const letters = []
  const stub = await startStubEngine({
    sessions: [], messages: [],
    handle: async ({ path: p, method, body }) => {
      if (p !== '/agent/inbox' || method !== 'POST') return undefined
      const b = await body()
      letters.push({ title: String(b.title ?? ''), body: String(b.body ?? ''), sender: String(b.sender_id ?? '') })
      return { ok: true, id: `smoke-letter-${letters.length}` }
    },
  })
  writeShellConfig(fx.udDev, stub.url, addonsOn, { cloudUrl: market.url })
  const out = { label, staged, versions: { base: vers.base.version, staged: vers[staged].version }, runs: [], marketHits: market.hits }
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `preswap-${label}-${name}.png`) }).catch(() => {})
  let app = null
  /** 起一次:等这一轮(预告信 / 汇总信 / 提示)落定,读设置页那行提示和开关、state.json、本机记录。`act(fl, run)` 在读完之后做点什么。 */
  const once = async (name, { waitLetter, act, fetch } = {}) => {
    const n0 = letters.length
    const run = await launch(root, home, stub)
    app = run.app
    const { win } = run
    const r = { name, installed: installedFc(home), market0: marketState(home) }
    if (fetch) {
      // 照「检查更新」那样:更新器真的去假商店下载、校验、暂存新版
      r.check = await win.evaluate(() => window.tangu.marketCheckUpdates().then(() => 'ok', (e) => String(e && e.message || e)))
      r.staged = await waitFor(() => { const m = marketState(home); return !!m && m.pendingVersion === vers[staged].version }, 15000)
    }
    if (waitLetter) await waitFor(() => letters.slice(n0).some(waitLetter), 25000, 300)
    else await win.waitForTimeout(9000)
    const fl = await openSettings(app, win, 'amadeus-plugins')
    fl.on('dialog', (d) => { void d.accept() })
    const detail = await openPluginDetail(fl, 'flashcards')
    const read = () => fl.evaluate(() => {
      const n = document.querySelector('[data-addon-preswap]')
      const sw = document.querySelector('[data-addon-hold-updates]')
      return {
        section: document.querySelectorAll('[data-plugin-addons]').length,
        notice: n ? (n.textContent || '').replace(/\s+/g, ' ').trim() : null,
        held: !!n && n.hasAttribute('data-addon-preswap-held'),
        button: document.querySelectorAll('[data-addon-update-anyway]').length,
        switch: sw ? sw.getAttribute('aria-checked') : null,
      }
    })
    await waitFor(async () => { const x = await read(); return !addonsOn || x.section > 0 }, 8000)
    r.detail = detail
    r.ui = await read()
    r.rows = await readAddonRows(fl, [UPG.SIG_REQ, UPG.SIG_OPT, UPG.RENAME])
    r.ls = await win.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('forsion.pluginAddons.preswap')).map((k) => [k, localStorage.getItem(k)]))
    r.market = marketState(home)
    if (act) await act(fl, r, read, win)
    r.letters = letters.slice(n0)
    r.marketEnd = marketState(home)
    out.runs.push(r)
    await app.close().catch(() => {})
    app = null
    return r
  }
  try {
    const isPre = (l) => PRESWAP_TITLE.test(l.title)
    if (label === 'off' || label === 'held' || label === 'vo') {
      await once('first', {
        fetch: true,
        waitLetter: label === 'vo' ? null : isPre,
        act: label === 'held' ? async (fl, r, read) => {
          const section = () => fl.locator('[data-plugin-addons]').first()
          await fl.locator('[data-addon-preswap]').first().scrollIntoViewIfNeeded().catch(() => {})
          await fl.waitForTimeout(500)
          const pair = async (file) => {
            await fl.locator('[data-addon-preswap]').first().screenshot({ path: path.join(OUT, `preswap-held-notice-${file}.png`) }).catch(() => {})
            await section().screenshot({ path: path.join(OUT, `preswap-held-section-${file}.png`) }).catch(() => {})
          }
          await pair('light')
          // 暗色:照用户在外观里选「深色」那样写明暗偏好、重载设置窗,拍完原样改回
          const prev = await fl.evaluate(() => [localStorage.getItem('forsion_theme_pref'), localStorage.getItem('forsion_theme')])
          const setPref = (p) => fl.evaluate(([a, b]) => { for (const [k, v] of [['forsion_theme_pref', a], ['forsion_theme', b]]) { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v) } }, p)
          try {
            await setPref(['dark', 'dark']); await fl.reload(); await openPluginDetail(fl, 'flashcards')
            await waitFor(async () => (await fl.locator('[data-addon-preswap]').count()) === 1, 8000)
            await fl.locator('[data-addon-preswap]').first().scrollIntoViewIfNeeded().catch(() => {}); await fl.waitForTimeout(600)
            await pair('dark')
          } finally { await setPref(prev); await fl.reload().catch(() => {}); await openPluginDetail(fl, 'flashcards') }
          // 拨掉开关 → 主进程放掉;再拨开 → 主窗重新核对、又挡下
          const sw = () => fl.locator('[data-addon-hold-updates]').first()
          await sw().scrollIntoViewIfNeeded().catch(() => {})
          await sw().click()
          r.offOk = await waitFor(() => { const m = marketState(home); return !!m && m.holdOnAddonMismatch === false && !m.addonHold }, 8000)
          // 落盘之后主进程才广播,设置窗跟着重画:等它画出来再读(6 秒内没变就按读到的判)
          await waitFor(async () => { const x = await read(); return x.switch === 'false' && !x.held }, 6000)
          r.offUi = await read()
          await sw().click()
          r.onOk = await waitFor(() => { const m = marketState(home); return !!m && m.holdOnAddonMismatch === true && m.addonHold?.version === vers[staged].version }, 12000)
          await waitFor(async () => (await read()).held, 6000)
          r.onUi = await read()
        } : undefined,
      })
      await once('second', {
        waitLetter: label === 'held' ? null : (l) => isSummary(l),
        act: label === 'held' ? async (fl, r, read) => {
          // 没有「仍然更新」(比如这次启动已经换上了):记下来交给 V22 / V23 判,不在这里跑挂
          if (!(await fl.locator('[data-addon-update-anyway]').count())) { r.noButton = true; return }
          await fl.locator('[data-addon-update-anyway]').first().click()
          r.waived = await waitFor(() => { const m = marketState(home); return !!m && m.addonHoldWaived === vers[staged].version && !m.addonHold }, 8000)
          await waitFor(async () => !(await read()).held, 6000)
          r.afterUi = await read()
          await fl.locator('[data-addon-preswap]').first().screenshot({ path: path.join(OUT, 'preswap-held-after-update-anyway.png') }).catch(() => {})
        } : undefined,
      })
      if (label === 'held') await once('third', { waitLetter: (l) => isSummary(l) })
    } else if (label === 'clean') {
      await once('first', { fetch: true })
      await once('second', { waitLetter: (l) => isSummary(l) })
    }
    out.letters = letters
  } catch (e) {
    out.error = String(e && e.stack ? e.stack : e)
  } finally {
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    try { market.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  return out
}

function judgePreswap(s) {
  const P = s.off, H = s.held, C = s.clean, V = s.vo
  const brief = (r) => r && { check: r.check, staged: r.staged, installed: r.installed, ui: r.ui, rows: r.rows, letters: r.letters?.map((l) => l.title), market: r.market && { phase: r.market.phase, pending: r.market.pendingVersion, hold: r.market.addonHold, pref: r.market.holdOnAddonMismatch, waived: r.market.addonHoldWaived } }
  const pre = (r) => (r?.letters || []).filter((l) => PRESWAP_TITLE.test(l.title))
  if (P) {
    const [a, b] = P.runs
    const L = pre(a)[0]
    const { base, staged } = P.versions
    check(`V19 第 2 期第 3 步(开关关):商店暂存了闪卡 ${staged}(清单去掉了活动 review),还没换上 —— 一封预告信:标题「…换上后，有拓展会停」、「${UPG_NAME[UPG.SIG_REQ]}」会停(它听的活动「review」在新版里没了)、「${UPG_NAME[UPG.SIG_OPT]}」少一处、另有 N 处换上后才知道、带这一版的更新说明;设置页「拓展」一节顶上同样一行(没有「仍然更新」)、「有拓展对不上时先别更新」在且关着;state.json 没挡`,
      !!a && a.installed === base && pre(a).length === 1 && L.sender === 'plugin:flashcards' && L.title.includes(`的新版 ${staged} 换上后，有拓展会停`)
        && L.body.includes(`「${UPG_NAME[UPG.SIG_REQ]}」（它听的活动「review」在新版里没了）`) && L.body.includes(`会少一处：「${UPG_NAME[UPG.SIG_OPT]}」`)
        && /另有 \d+ 处要换上后才知道/.test(L.body) && L.body.includes('这一版的更新说明：Smoke event')
        && !!a.ui.notice && a.ui.notice.includes(`换上后 1 个拓展会停`) && !a.ui.held && a.ui.button === 0 && a.ui.switch === 'false'
        && !!a.market && !a.market.addonHold && a.market.pendingVersion === staged,
      JSON.stringify({ first: brief(a), body: L?.body }))
    if (L) console.log(`NOTE  预告信原文:${L.title} | ${L.body.replace(/\n+/g, ' / ')}`)
    check(`V20 重启:主进程在窗口起来之前换上了 ${staged};「${UPG_NAME[UPG.SIG_REQ]}」已暂停 · 没对上;这次运行只有一封汇总信(从 ${base} 换到 ${staged}),预告信没再发;那行提示没了、换版前的结论删了`,
      !!b && b.installed === staged && b.market?.pendingVersion === undefined && b.rows?.[UPG.SIG_REQ]?.state === 'mismatch'
        && b.letters.length === 1 && isSummary(b.letters[0]) && b.letters[0].body.includes(`从 ${base} 换到 ${staged}`) && pre(b).length === 0
        && b.ui.notice === null && b.ls.length === 0,
      JSON.stringify({ second: brief(b), ls: b?.ls }))
  }
  if (H) {
    const [a, b, c] = H.runs
    const { base, staged } = H.versions
    const L = pre(a)[0]
    check(`V21 开关开着:主窗请主进程把 ${staged} 先别换 —— state.json 记了 addonHold(版本 ${staged}、拓展「${UPG_NAME[UPG.SIG_REQ]}」、原因 event-gone review);信是「…先没换上」并写去哪点「仍然更新」;设置页那行提示同样意思、带「仍然更新」、开关开着;拨掉开关 → 主进程放掉;再拨开 → 又挡下`,
      !!a && a.installed === base && pre(a).length === 1 && L.title.includes(`的新版 ${staged} 先没换上`) && L.body.includes('点「仍然更新」')
        && a.market?.addonHold?.version === staged && a.market.addonHold.addons?.length === 1 && a.market.addonHold.addons[0].id === UPG.SIG_REQ
        && a.market.addonHold.addons[0].reason === 'event-gone' && a.market.addonHold.addons[0].detail === 'review'
        && a.ui.held && a.ui.button === 1 && a.ui.switch === 'true' && a.ui.notice.includes('先没换上')
        && a.offOk && a.offUi?.switch === 'false' && !a.offUi?.held && a.offUi?.button === 0 && a.onOk && a.onUi?.held && a.onUi?.button === 1,
      JSON.stringify({ first: brief(a), body: L?.body, offOk: a?.offOk, offUi: a?.offUi, onOk: a?.onOk, onUi: a?.onUi }))
    check(`V22 重启:没换上 —— 闪卡还是 ${base}、state.json 里 ${staged} 还在暂存(staged、挡着的那条还在);提示还在、没有新信`,
      !!b && b.installed === base && b.market?.pendingVersion === staged && b.market?.phase === 'staged' && b.market?.addonHold?.version === staged
        && b.ui.held && b.ui.button === 1 && pre(b).length === 0 && b.letters.filter(isSummary).length === 0,
      JSON.stringify({ second: brief(b) }))
    check(`V23 点「仍然更新」:state.json 记 addonHoldWaived = ${staged}、挡着的那条清掉,提示回到「下次启动换上」(没有按钮);再重启 → 换上了 ${staged},这次运行一封汇总信,预告信没再发`,
      !!b && b.waived && !!b.afterUi && !b.afterUi.held && b.afterUi.button === 0 && /下次启动换上/.test(b.afterUi.notice || '')
        && !!c && c.installed === staged && c.market?.pendingVersion === undefined && !c.market?.addonHold && c.market?.addonHoldWaived === undefined && c.market?.holdOnAddonMismatch === true
        && c.letters.filter(isSummary).length === 1 && pre(c).length === 0,
      JSON.stringify({ second: { waived: b?.waived, afterUi: b?.afterUi, end: b?.marketEnd }, third: brief(c) }))
  }
  if (C) {
    const [a, b] = C.runs
    const { base, staged } = C.versions
    check(`V24 新版 ${staged} 没有任何肯定对不上(命令改名不在清单里,开关开着):不发预告信、没有提示、state.json 不挡;重启照常换上(换上后的体检照第 2 步:汇总信一封,「${UPG_NAME[UPG.RENAME]}」没对上)`,
      !!a && a.installed === base && pre(a).length === 0 && a.ui.notice === null && a.ui.switch === 'true' && !a.market?.addonHold && a.ls.length === 0
        && !!b && b.installed === staged && b.letters.filter(isSummary).length === 1 && pre(b).length === 0 && b.rows?.[UPG.RENAME]?.state === 'mismatch',
      JSON.stringify({ first: brief(a), second: brief(b) }))
  }
  if (V) {
    const [a, b] = V.runs
    const { base, staged } = V.versions
    check(`VO7 插件拓展开关关着(state.json 里「先别更新」开着、暂存了去掉活动的 ${staged}):一封信都没有、没有换版前的本机记录、详情页没有「拓展」一节、state.json 不挡;重启照常换上`,
      !!a && a.installed === base && a.letters.length === 0 && a.ls.length === 0 && a.ui.section === 0 && !a.market?.addonHold
        && !!b && b.installed === staged && b.letters.length === 0 && b.ls.length === 0,
      JSON.stringify({ first: brief(a), second: brief(b) }))
  }
}

/** 换版前先查这一段:开着的四个场景(V19–V24)+ 插件拓展开关关着的一个(VO7)。 */
async function preswapSection(root, report) {
  const r = report.preswap = {}
  const pick = new Set((arg('preswap') || 'vo,off,held,clean').split(','))
  if (pick.has('vo')) r.vo = await preswapScenario(root, { addonsOn: false, label: 'vo', staged: 'event', hold: true })
  if (pick.has('off')) r.off = await preswapScenario(root, { addonsOn: true, label: 'off', staged: 'event', hold: false })
  if (pick.has('held')) r.held = await preswapScenario(root, { addonsOn: true, label: 'held', staged: 'event', hold: true })
  if (pick.has('clean')) r.clean = await preswapScenario(root, { addonsOn: true, label: 'clean', staged: 'cmd', hold: true })
  for (const [k, v] of Object.entries(r)) if (v.error) console.log(`NOTE  preswap ${k} 跑挂了:${v.error.slice(0, 600)}`)
  judgePreswap(r)
}

// ──────────────── 第 2 期第 4 步:拓展自带的样例(V25–V32,2026-12-09;`--only upgrade` 或 `--only samples`)────────────────
// 一个小的原插件「复习间隔」(smoke-interval)+ 叠在它上面、带样例的拓展(都装在 plugins/ 里:手放的 =「我做的」,不是开发副本,会被自动跑样例)。
//   原插件的命令 interval-review 存一笔 { nextInterval }(1.x 存秒 86400,2.0.0 同名字段改存毫秒 86400000,名字和类型都没变,体检查不出来),
//   同时写进库里 smoke-interval/next.json。主拓展「下次复习天数」(smoke-interval-days)不读原插件另存的数据(手放的拓展在用户那份里读不到):
//   next-review-days 读库里那个文件换算成天数。它的样例两条:
//     ① 对话框:dialogs-probe 弹选文件夹 / confirm / alert / prompt / <input type=file>,期望一律被当场取消、5 秒内回来(V32);
//     ② write-markers(往工作文件夹、库里的笔记、插件数据各写一个记号,V29)→ 两次 interval-warmup(各等 15 秒,给「正在核对」留出截图时间)
//        → interval-review → next-review-days,期望 { days: 1 }。
//   每个场景一份新 home(工作区也指进 home,FORSION_WORKSPACE_DIR)、一个假引擎(收件箱的信记下来)。先起一次(原插件 1.0.0,新装的拓展不跑样例,
//   体检记下 1.0.0),再改磁盘上的原插件:
//   V25 ① 换到 2.0.0(毫秒):样例没过 → 拓展「已暂停 · 样例没过」(写明哪条、期望 1、得到 1000)、原插件照常、拓展没起来;汇总信在样例出结果之后才到,
//       带「样例没过，已暂停」;样例的槽位清空了、用户那份的拓展目录逐字节没变;点「仍然启用」→ 拓展起来、按「拓展版本 @ 原插件版本」落盘;
//       再起一次 → 照样起来、不重跑、不再发信。亮 / 暗截图(正在核对、没过)。
//   V26 ② 换到 1.1.0(还是秒):样例过了(2 条)→ 拓展起来、汇总信「照常」;再起一次不重跑。
//   V27 ③ 样例跑不起来(<home>/samples 是指到别处的软链:清槽位那一步拒绝)→ 照常启用、「样例没法自动检查：沙箱没起来」;软链那头一个文件都没多。
//   V28 ④ 开发沙箱开着(另一个普通插件)时原插件在这次运行里换版 → 样例照跑、照出结论,两个沙箱同时在、互不顶掉。
//   V29 (② 那一轮)样例经插件接口写的三样(工作文件夹、库里的笔记、插件数据)都落在 <home>/samples/<包名> 里;用户那份的智库(含 Plugins/)、
//       工作区、插件数据一个文件不多、一个字节不变(点开头的目录除外:应用自己的缓存);整个 home 里槽位之外找不到记号。
//   V30 没授权的拓展「偷看」(smoke-interval-peek,样例里读原插件另存的数据):用户那份里读不到(not-local),样例沙箱里也读不到 →
//       照实判没过(got 是那句拒绝);不按开发副本给「本机做的」。
//   V31 setup 是异步的拓展(只在沙箱里拖):拖 5 秒的(smoke-interval-slow)等得到 → 照常跑、过了;拖 60 秒的(smoke-interval-stuck)
//       等不到 → 跑不起来 · 超时,照常启用。
//   V32 (①②那几轮)样例子进程里的系统对话框、页面 alert / confirm / prompt、<input type=file> 一律当场取消:对话框那条用例过了(5 秒内回来、选文件夹 = null、confirm = false、文件框收到一次 cancel)。
// 负对照(源码级,不在本脚本里):把 shared/addonSamples.ts 的 compareAddonSample 改成恒过、重建,`--only samples --samples fail` 应 V25 红;
//   改回逐字节一致再重建。`--samples a,b` 只跑点名的场景(fail,pass,cant,both,peek,slow)。
const SMP = { BASE: 'smoke-interval', ADDON: 'smoke-interval-days', DEV: 'smoke-dev-sandbox', PEEK: 'smoke-interval-peek', SLOW: 'smoke-interval-slow', STUCK: 'smoke-interval-stuck' }
const SMP_NAME = { [SMP.BASE]: '复习间隔', [SMP.ADDON]: '下次复习天数', [SMP.PEEK]: '偷看间隔', [SMP.SLOW]: '慢慢起来', [SMP.STUCK]: '起不来' }
const SMP_DIALOG_CASE = '对话框一律当场取消'
const SMP_MARKS = { workFolder: 'smp-marker-workfolder.md', note: 'smp-marker-note.md', data: 'smp-marker-data' }
const SMP_CASE = '复习一次后，下次复习在一天后'
const SMP_KEY = `forsion.pluginAddons.samples.v1.${SMP.ADDON}`
const SMP_OK_KEY = `forsion.pluginAddons.samplesOk.v1.${SMP.ADDON}`
/** 原插件:`unit` = 'ms' 时同名字段存毫秒。interval-warmup 只是等 15 秒(样例里先跑两次:沙箱起得快、应用起来之前样例就跑完了,
 *  「正在核对」那一段要留够打开设置、截图的时间;每步 15 秒在 20 秒的单步上限之内)。 */
function writeSampleBase(home, version, unit) {
  const dir = path.join(home, 'plugins', SMP.BASE)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: SMP.BASE, name: SMP_NAME[SMP.BASE], version, apiVersion: 1, main: 'main.js', description: 'addon-smoke samples base' }))
  fs.writeFileSync(path.join(dir, 'main.js'), `;(globalThis.__smp = globalThis.__smp || { up: {} }).up[${JSON.stringify(SMP.BASE)}] = (globalThis.__smp.up[${JSON.stringify(SMP.BASE)}] || 0) + 1
ctx.registerCommand({ id: 'interval-warmup', title: '等一会儿', run: async () => {
  await new Promise((r) => setTimeout(r, 15000))
  return 'waited'
} })
ctx.registerCommand({ id: 'interval-review', title: '复习一次', run: async () => {
  const v = { nextInterval: ${unit === 'ms' ? 86400000 : 86400} }
  await ctx.saveData(v)
  await ctx.app.writeFile('smoke-interval/next.json', JSON.stringify(v))
  return v
} })
`)
}
const smpUpLine = (id) => `;(globalThis.__smp = globalThis.__smp || { up: {} }).up[${JSON.stringify(id)}] = (globalThis.__smp.up[${JSON.stringify(id)}] || 0) + 1\n`
const writeAddonPkg = (home, id, mainJs, samples) => {
  const dir = path.join(home, 'plugins', id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, name: SMP_NAME[id], version: '0.1.0', apiVersion: 2, main: 'main.js', extends: { id: SMP.BASE }, samples: 'samples.json', description: 'addon-smoke samples add-on' }))
  fs.writeFileSync(path.join(dir, 'main.js'), smpUpLine(id) + mainJs)
  fs.writeFileSync(path.join(dir, 'samples.json'), JSON.stringify(samples, null, 2))
  return dir
}
/** 主拓展:不读原插件另存的数据(读库里的文件);样例两条(对话框、天数)。 */
function writeSampleAddon(home) {
  return writeAddonPkg(home, SMP.ADDON, `ctx.registerCommand({ id: 'next-review-days', title: '下次复习在几天后', run: async () => {
  const t = await ctx.app.readFile('smoke-interval/next.json')
  const d = t ? JSON.parse(t) : null
  return { days: d && typeof d.nextInterval === 'number' ? d.nextInterval / 86400 : null }
} })
ctx.registerCommand({ id: 'write-markers', title: '写记号', run: async () => {
  await ctx.app.writeFile(ctx.app.workFolder() + '/${SMP_MARKS.workFolder}', 'workfolder marker')
  await ctx.app.writeFile('${SMP_MARKS.note}', 'note marker')
  await ctx.saveData({ marker: '${SMP_MARKS.data}' })
  return 'written'
} })
ctx.registerCommand({ id: 'dialogs-probe', title: '对话框', run: async () => {
  const t0 = Date.now()
  const folder = ctx.app.pickFolder ? await ctx.app.pickFolder({ title: 'smoke' }) : 'no-picker'
  const confirmed = window.confirm('smoke?')
  window.alert('smoke')
  const prompted = window.prompt('smoke')
  // <input type=file>:点开 → 应当收到一次 cancel(Chromium 按取消收尾),等 2.5 秒数事件
  const fileInput = await new Promise((res) => {
    const el = document.createElement('input'); el.type = 'file'; document.body.appendChild(el)
    let n = 0; let first = null
    el.addEventListener('cancel', () => { n++; first = first || 'cancel' })
    el.addEventListener('change', () => { n++; first = first || 'change' })
    el.click()
    setTimeout(() => { el.remove(); res(first ? first + ':' + n : 'timeout') }, 2500)
  })
  return { folder, confirmed, prompted, fileInput, quick: Date.now() - t0 < 5000 }
} })
`, { cases: [
    { name: SMP_DIALOG_CASE, steps: [{ command: 'dialogs-probe' }], expect: { equals: { folder: null, confirmed: false, prompted: null, fileInput: 'cancel:1', quick: true } } },
    { name: SMP_CASE, steps: [{ command: 'write-markers' }, { command: 'interval-warmup' }, { command: 'interval-warmup' }, { command: 'interval-review' }, { command: 'next-review-days' }], expect: { contains: { days: 1 } } },
  ] })
}
/** 没授权的拓展:样例里读原插件另存的数据(V30)。起来时也读一次,结果记在 __smp.peek(用户那份里读不读得到)。 */
function writePeekAddon(home) {
  return writeAddonPkg(home, SMP.PEEK, `globalThis.__smp.peek = 'pending'
void ctx.base.data.read().then(() => { globalThis.__smp.peek = 'read' }, (e) => { globalThis.__smp.peek = 'denied:' + ((e && e.reason) || (e && e.code) || String(e)) })
ctx.registerCommand({ id: 'peek-days', title: '偷看', run: async () => {
  const d = await ctx.base.data.read()
  return { days: d && typeof d.nextInterval === 'number' ? d.nextInterval / 86400 : null }
} })
`, { cases: [{ name: '偷看原插件存的间隔', steps: [{ command: 'interval-review' }, { command: 'peek-days' }], expect: { contains: { days: 1 } } }] })
}
/** setup 是异步的拓展(V31):只在样例沙箱里拖 ms 毫秒才登记命令(用户那份里当场登记)。 */
function writeSlowAddon(home, id, ms) {
  return writeAddonPkg(home, id, `const inSandbox = !!(globalThis.tangu && globalThis.tangu.sandbox && globalThis.tangu.sandbox.self)
return (async () => {
  if (inSandbox) await new Promise((r) => setTimeout(r, ${ms}))
  ctx.registerCommand({ id: 'ready-check', title: '起来了吗', run: () => ({ ready: true }) })
})()
`, { cases: [{ name: '起来了', steps: [{ command: 'ready-check' }], expect: { equals: { ready: true } } }] })
}
/** 开发沙箱里跑的那个普通插件(④)。 */
function writeDevPlugin() {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-dev-')), SMP.DEV)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: SMP.DEV, name: 'Dev sandbox smoke', version: '0.1.0', apiVersion: 1, main: 'main.js' }))
  fs.writeFileSync(path.join(dir, 'main.js'), "ctx.registerView({ id: 'dev', title: 'Dev', render: (el) => { el.textContent = 'dev sandbox' } })\n")
  return dir
}
const hashDir = (dir) => {
  const crypto = require('crypto')
  const h = crypto.createHash('sha256')
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const f = path.join(d, e.name); h.update(e.name); if (e.isDirectory()) walk(f); else h.update(fs.readFileSync(f)) } }
  try { walk(dir); return h.digest('hex') } catch { return null }
}
/** 设置浮窗:打开某个插件的详情页(不等闪卡那一张)。 */
async function openDetailOf(fl, id) {
  if (await fl.locator(`[data-plugin-detail="${id}"]`).count()) return true
  if (await fl.locator('[data-plugin-back]').count()) await fl.locator('[data-plugin-back]').first().click().catch(() => {})
  await fl.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
  await fl.waitForSelector(`[data-plugin-id="${id}"]`, { timeout: 30000 })
  await fl.waitForTimeout(400)
  await fl.locator(`.plugin-card[data-plugin-id="${id}"] b`).first().click()
  return waitFor(async () => (await fl.locator(`[data-plugin-detail="${id}"]`).count()) === 1, 8000)
}
const readSampleRow = (fl, id = SMP.ADDON) => fl.evaluate((id) => {
  const row = document.querySelector(`[data-setting-anchor="plugin-addon:${CSS.escape(id)}"]`)
  if (!row) return null
  const st = row.querySelector('[data-addon-state]')
  const note = row.querySelector('[data-addon-samples-note]')
  return {
    state: st ? st.getAttribute('data-addon-state') : null,
    badge: st ? (st.textContent || '').trim() : '',
    line: (row.querySelector('[data-addon-touched]')?.textContent || '').replace(/\s+/g, ' ').trim(),
    note: note ? (note.textContent || '').trim() : null,
    noteTitle: note ? note.getAttribute('title') : null,
    confirm: row.querySelectorAll('[data-addon-confirm-samples]').length,
    switch: row.querySelector('[data-plugin-switch]')?.getAttribute('aria-checked') ?? null,
  }
}, id)
const readSmpLs = (win, id = SMP.ADDON) => win.evaluate(([a, b]) => ({ results: localStorage.getItem(a), ok: localStorage.getItem(b) }), [`forsion.pluginAddons.samples.v1.${id}`, `forsion.pluginAddons.samplesOk.v1.${id}`])
const smpUps = (win) => win.evaluate(() => JSON.parse(JSON.stringify((globalThis.__smp && globalThis.__smp.up) || {})))
const smpPair = (ls, pair) => { try { return JSON.parse(ls.results).results[pair] || null } catch { return null } }
const setTheme = (page, pref) => page.evaluate(([a, b]) => { for (const [k, v] of [['forsion_theme_pref', a], ['forsion_theme', b]]) { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v) } }, pref)
/** 用户那份的一个目录:逐文件(名字 + 内容)的指纹;点开头的目录跳过(应用自己的缓存 / 索引)。没有 = 'none'。 */
const userDirPrint = (dir) => {
  if (!fs.existsSync(dir)) return 'none'
  const crypto = require('crypto')
  const h = crypto.createHash('sha256')
  const files = []
  const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) { if (e.name.startsWith('.')) continue; const f = path.join(d, e.name); const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(f, r); else if (e.isFile()) { files.push(r); h.update(r); h.update(fs.readFileSync(f)) } } }
  try { walk(dir, ''); return `${files.length}:${h.digest('hex')}` } catch (e) { return `error:${e.message}` }
}
/** 一棵目录里带记号的文件(文件名是记号,或内容里有插件数据那一笔)→ 相对路径。skip = 不进去的子目录(绝对路径)。 */
const findMarks = (root, skip = []) => {
  const hits = []
  const walk = (d) => {
    let es = []
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const f = path.join(d, e.name)
      if (skip.includes(f)) continue
      if (e.isDirectory()) { walk(f); continue }
      if (!e.isFile()) continue
      if (e.name === SMP_MARKS.workFolder || e.name === SMP_MARKS.note) { hits.push(path.relative(root, f)); continue }
      if (e.name.endsWith('.json')) { try { if (fs.statSync(f).size < 200000 && fs.readFileSync(f, 'utf8').includes(SMP_MARKS.data)) hits.push(path.relative(root, f)) } catch { /* ignore */ } }
    }
  }
  walk(root)
  return hits.map((hit) => hit.split(path.sep).join('/')).sort()
}

async function samplesScenario(root, label) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  writeSampleBase(home, '1.0.0', 's')
  // 这一场景装哪几个拓展:peek = 没授权偷看的那个;slow = 两个 setup 异步的;其余 = 主拓展
  const ids = label === 'peek' ? [SMP.PEEK] : label === 'slow' ? [SMP.SLOW, SMP.STUCK] : [SMP.ADDON]
  const addonDirs = {}
  if (label === 'peek') addonDirs[SMP.PEEK] = writePeekAddon(home)
  else if (label === 'slow') { addonDirs[SMP.SLOW] = writeSlowAddon(home, SMP.SLOW, 5000); addonDirs[SMP.STUCK] = writeSlowAddon(home, SMP.STUCK, 60000) }
  else addonDirs[SMP.ADDON] = writeSampleAddon(home)
  const addonDir = addonDirs[ids[0]]
  const vault = path.join(home, 'vault')
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(path.join(vault, 'Welcome.md'), '# user vault\n')
  fs.mkdirSync(path.join(vault, 'Plugins', 'someone-else'), { recursive: true })
  fs.writeFileSync(path.join(vault, 'Plugins', 'someone-else', 'keep.md'), 'user file\n')
  const workspace = path.join(home, 'workspace')
  fs.mkdirSync(workspace, { recursive: true })
  fs.writeFileSync(path.join(workspace, 'user.txt'), 'user workspace\n')
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  const letters = []
  const stub = await startStubEngine({
    sessions: [], messages: [],
    handle: async ({ path: p, method, body }) => {
      if (p !== '/agent/inbox' || method !== 'POST') return undefined
      const b = await body()
      letters.push({ title: String(b.title ?? ''), body: String(b.body ?? ''), sender: String(b.sender_id ?? ''), at: Date.now() })
      return { ok: true, id: `smoke-letter-${letters.length}` }
    },
  })
  writeShellConfig(udDev, stub.url, true)
  const out = { label, runs: [] }
  const slot = path.join(home, 'samples', SMP.ADDON)
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `samples-${label}-${name}.png`) }).catch(() => {})
  let app = null
  // 工作区也指进 home(不碰开发者真实的 ~/Forsion-Dev;V29 要核它一个字节不变)
  const start = async () => { const run = await launch(root, home, stub, 'zh-CN', { FORSION_WORKSPACE_DIR: workspace }); app = run.app; return run }
  const stop = async () => { if (app) await app.close().catch(() => {}); app = null }
  const pairOf = (v) => `0.1.0@${v}`
  /** 等主窗里这一对的结果落盘。 */
  const waitResult = (win, pair, ms = 150000, id = SMP.ADDON) => waitFor(async () => !!smpPair(await readSmpLs(win, id), pair), ms, 500)
  /** 用户那份:智库(含 Plugins/)、工作区、插件数据。 */
  const userPrint = () => ({ vault: userDirPrint(vault), plugins: userDirPrint(path.join(vault, 'Plugins')), workspace: userDirPrint(workspace), pluginsData: userDirPrint(path.join(home, 'plugins-data')) })
  try {
    // 第一次:原插件 1.0.0、新装的拓展(没有上次体检 → 不跑样例),体检记下 1.0.0
    {
      const { win } = await start()
      await waitFor(async () => { const u = await smpUps(win); return ids.every((id) => u[id] >= 1) }, 20000)
      const checked = await waitFor(() => win.evaluate((ks) => ks.every((k) => { try { return JSON.parse(localStorage.getItem(k)).baseVersion === '1.0.0' } catch { return false } }), ids.map((id) => `forsion.pluginAddons.checked.v1.${id}`)), 30000)
      // waitFor 只回真假:等到了再读一次那个值
      const peek = label === 'peek' && await waitFor(() => win.evaluate(() => { const v = globalThis.__smp && globalThis.__smp.peek; return !!v && v !== 'pending' }), 10000)
        ? await win.evaluate(() => globalThis.__smp.peek) : null
      out.runs.push({ name: 'first', ups: await smpUps(win), checked, ls: await readSmpLs(win, ids[0]), slotEver: fs.existsSync(path.join(home, 'samples')), peek })
      await stop()
    }
    const addonHash = hashDir(addonDir)
    if (label === 'fail' || label === 'pass') {
      const to = label === 'fail' ? '2.0.0' : '1.1.0'
      writeSampleBase(home, to, label === 'fail' ? 'ms' : 's')
      const n0 = letters.length
      const before = userPrint()
      const t0 = Date.now()
      const { win } = await start()
      const r = { name: 'second', to }
      // V29:样例在跑的那段里盯着槽位,记下三样记号出现在哪
      const seen = new Set()
      let watching = true
      const watch = (async () => { while (watching) { for (const m of findMarks(slot)) seen.add(m); await new Promise((res) => setTimeout(res, 250)) } })()
      // 正在核对:打开设置、读那一行、截图(fail 亮色,pass 暗色)
      if (label === 'pass') await setTheme(win, ['dark', 'dark'])
      const fl = await openSettings(app, win, 'amadeus-plugins')
      fl.on('dialog', (d) => { void d.accept() })
      await openDetailOf(fl, SMP.BASE)
      await waitFor(async () => !!(await readSampleRow(fl)), 8000)
      r.checking = await readSampleRow(fl)
      r.checkingUps = await smpUps(win)
      r.slotDuring = fs.existsSync(slot)
      if (r.checking?.state === 'sample-checking') {
        const row = fl.locator(`[data-setting-anchor="plugin-addon:${SMP.ADDON}"]`).first()
        await row.scrollIntoViewIfNeeded().catch(() => {})
        await row.screenshot({ path: path.join(OUT, `samples-checking-${label === 'pass' ? 'dark' : 'light'}.png`) }).catch(() => {})
      }
      r.lettersBeforeResult = letters.length - n0
      r.resulted = await waitResult(win, pairOf(to))
      r.resultAt = Date.now()
      watching = false
      await watch
      r.marks = [...seen].sort()
      r.pair = smpPair(await readSmpLs(win), pairOf(to))
      r.ranMs = r.resultAt - t0
      await waitFor(() => letters.slice(n0).some(isSummary), 30000, 300)
      await win.waitForTimeout(1500)
      r.letters = letters.slice(n0)
      await waitFor(async () => { const x = await readSampleRow(fl); return !!x && x.state !== 'sample-checking' }, 8000)
      r.row = await readSampleRow(fl)
      r.ups = await smpUps(win)
      r.slotAfter = fs.existsSync(slot)
      r.addonSame = hashDir(addonDir) === addonHash
      r.userDataWritten = fs.existsSync(path.join(home, 'plugins-data', `${SMP.BASE}.json`)) || fs.existsSync(path.join(home, 'plugins-data', `${SMP.ADDON}.json`))
      r.userBefore = before
      r.userAfter = userPrint()
      r.marksOutside = findMarks(home, [path.join(home, 'samples')])
      if (label === 'fail' && r.row?.state === 'sample-failed') {
        const row = () => fl.locator(`[data-setting-anchor="plugin-addon:${SMP.ADDON}"]`).first()
        await row().scrollIntoViewIfNeeded().catch(() => {})
        await row().screenshot({ path: path.join(OUT, 'samples-failed-light.png') }).catch(() => {})
        await shot(fl, 'failed-light-window')
        try {
          await setTheme(fl, ['dark', 'dark']); await fl.reload(); await openDetailOf(fl, SMP.BASE)
          await waitFor(async () => (await readSampleRow(fl))?.state === 'sample-failed', 8000)
          await row().scrollIntoViewIfNeeded().catch(() => {}); await fl.waitForTimeout(600)
          await row().screenshot({ path: path.join(OUT, 'samples-failed-dark.png') }).catch(() => {})
        } finally { await setTheme(fl, [null, null]); await fl.reload().catch(() => {}); await openDetailOf(fl, SMP.BASE) }
        // 「仍然启用」
        await waitFor(async () => (await readSampleRow(fl))?.confirm === 1, 8000)
        await fl.locator(`[data-addon-confirm-samples="${SMP.ADDON}"]`).first().click()
        r.waivedUp = await waitFor(async () => (await smpUps(win))[SMP.ADDON] >= 1, 15000)
        await waitFor(async () => !(await readSampleRow(fl))?.state, 8000)
        r.afterWaive = await readSampleRow(fl)
        r.lsAfterWaive = await readSmpLs(win)
      }
      out.runs.push(r)
      await stop()
      // 再起一次:不重跑、(fail)照样起来、不再发信
      const n1 = letters.length
      const run3 = await start()
      await run3.win.waitForTimeout(9000)
      const r3 = { name: 'third', ups: await smpUps(run3.win), ls: await readSmpLs(run3.win), slot: fs.existsSync(slot) }
      r3.pair = smpPair(r3.ls, pairOf(to))
      const fl3 = await openSettings(app, run3.win, 'amadeus-plugins')
      await openDetailOf(fl3, SMP.BASE)
      await waitFor(async () => !!(await readSampleRow(fl3)), 8000)
      r3.row = await readSampleRow(fl3)
      r3.letters = letters.slice(n1)
      out.runs.push(r3)
      await stop()
    } else if (label === 'cant') {
      writeSampleBase(home, '1.1.0', 's')
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-outside-'))
      fs.rmSync(path.join(home, 'samples'), { recursive: true, force: true })
      fs.symlinkSync(outside, path.join(home, 'samples'), process.platform === 'win32' ? 'junction' : 'dir')
      const { win } = await start()
      const r = { name: 'second' }
      r.resulted = await waitResult(win, pairOf('1.1.0'), 60000)
      r.pair = smpPair(await readSmpLs(win), pairOf('1.1.0'))
      r.up = await waitFor(async () => (await smpUps(win))[SMP.ADDON] >= 1, 15000)
      const fl = await openSettings(app, win, 'amadeus-plugins')
      await openDetailOf(fl, SMP.BASE)
      await waitFor(async () => !!(await readSampleRow(fl))?.note, 8000)
      r.row = await readSampleRow(fl)
      r.outside = fs.readdirSync(outside)
      r.addonSame = hashDir(addonDir) === addonHash
      const row = fl.locator(`[data-setting-anchor="plugin-addon:${SMP.ADDON}"]`).first()
      await row.scrollIntoViewIfNeeded().catch(() => {})
      await row.screenshot({ path: path.join(OUT, 'samples-cant-light.png') }).catch(() => {})
      out.runs.push(r)
      await stop()
      if (!KEEP) fs.rmSync(outside, { recursive: true, force: true })
    } else if (label === 'both') {
      const devDir = writeDevPlugin()
      const { win } = await start()
      const r = { name: 'second' }
      r.devStart = await win.evaluate((dir) => window.tangu.pluginSandbox.exec('start', { dir }, {}).then((x) => ({ ok: x.ok, error: x.error || null })), devDir)
      const devState = () => win.evaluate(() => window.tangu.pluginSandbox.state())
      r.dev0 = await devState()
      writeSampleBase(home, '1.1.0', 's')
      const fl = await openSettings(app, win, 'amadeus-plugins')
      // 设置 › 插件 › 已安装插件 ›「开发工具」›「重新加载」:原插件在这次运行里换到 1.1.0
      if (await fl.locator('[data-plugin-back]').count()) await fl.locator('[data-plugin-back]').first().click().catch(() => {})
      await fl.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
      await fl.waitForSelector(`[data-plugin-id="${SMP.BASE}"]`, { timeout: 30000 })
      const group = fl.locator('details.plugin-management-group').filter({ has: fl.locator('summary', { hasText: /^\s*(开发工具|Developer tools)\s*$/ }) }).first()
      await group.evaluate((d) => { d.open = true })
      await group.locator('button', { hasText: /^\s*(重新加载|Reload)\s*$/ }).first().click()
      // 样例在跑的那段里:开发沙箱一直在跑、两个槽位同时在
      const end = Date.now() + 150000
      let overlap = false
      let devAlways = true
      for (;;) {
        const st = await devState().catch(() => null)
        const both = fs.existsSync(slot)
        if (!st?.running || st.pluginId !== SMP.DEV) devAlways = false
        if (both && st?.running) overlap = true
        const pair = smpPair(await readSmpLs(win), pairOf('1.1.0'))
        if (pair) { r.pair = pair; break }
        if (Date.now() > end) break
        await new Promise((res) => setTimeout(res, 300))
      }
      r.overlap = overlap
      r.devAlways = devAlways
      r.dev1 = await devState()
      r.devDirAfter = fs.existsSync(path.join(home, 'sandbox', SMP.DEV))
      r.slotAfter = fs.existsSync(slot)
      r.up = await waitFor(async () => (await smpUps(win))[SMP.ADDON] >= 1, 15000)
      await win.evaluate(() => window.tangu.pluginSandbox.exec('stop', {}, {})).catch(() => {})
      out.runs.push(r)
      await stop()
      if (!KEEP) fs.rmSync(path.dirname(devDir), { recursive: true, force: true })
    } else if (label === 'peek') {
      writeSampleBase(home, '1.1.0', 's')
      const { win } = await start()
      const r = { name: 'second' }
      r.resulted = await waitResult(win, pairOf('1.1.0'), 150000, SMP.PEEK)
      r.pair = smpPair(await readSmpLs(win, SMP.PEEK), pairOf('1.1.0'))
      const fl = await openSettings(app, win, 'amadeus-plugins')
      await openDetailOf(fl, SMP.BASE)
      await waitFor(async () => (await readSampleRow(fl, SMP.PEEK))?.state === 'sample-failed', 8000)
      r.row = await readSampleRow(fl, SMP.PEEK)
      r.ups = await smpUps(win)
      r.slotAfter = fs.existsSync(path.join(home, 'samples', SMP.PEEK))
      out.runs.push(r)
      await stop()
    } else if (label === 'slow') {
      writeSampleBase(home, '1.1.0', 's')
      const { win } = await start()
      const r = { name: 'second' }
      r.resulted = await waitFor(async () => !!smpPair(await readSmpLs(win, SMP.SLOW), pairOf('1.1.0')) && !!smpPair(await readSmpLs(win, SMP.STUCK), pairOf('1.1.0')), 170000, 500)
      r.slow = smpPair(await readSmpLs(win, SMP.SLOW), pairOf('1.1.0'))
      r.stuck = smpPair(await readSmpLs(win, SMP.STUCK), pairOf('1.1.0'))
      r.ups = await waitFor(async () => { const u = await smpUps(win); return u[SMP.SLOW] >= 1 && u[SMP.STUCK] >= 1 ? u : null }, 15000)
      const fl = await openSettings(app, win, 'amadeus-plugins')
      await openDetailOf(fl, SMP.BASE)
      await waitFor(async () => !!(await readSampleRow(fl, SMP.STUCK))?.note, 8000)
      r.stuckRow = await readSampleRow(fl, SMP.STUCK)
      r.slowRow = await readSampleRow(fl, SMP.SLOW)
      out.runs.push(r)
      await stop()
    }
    out.letters = letters
  } catch (e) {
    out.error = String(e && e.stack ? e.stack : e)
  } finally {
    await stop()
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  return out
}

function judgeSamples(s) {
  const F = s.fail, P = s.pass, C = s.cant, B = s.both, K = s.peek, W = s.slow
  const brief = (r) => r && JSON.stringify(r).slice(0, 1600)
  if (F) {
    const [a, b, c] = F.runs
    const sum = (b?.letters || []).filter(isSummary)
    const L = sum[0]
    check(`V25 第 2 期第 4 步(检查第 6 条「同名字段换了单位」,真窗口):「${SMP_NAME[SMP.BASE]}」从 1.0.0 换到 2.0.0(同名字段从秒改存毫秒)—— 拓展先「正在核对样例」、没起来;样例没过 →「已暂停 · 样例没过」,写明「${SMP_CASE}」、期望 days = 1、得到 days = 1000,原插件照常;汇总信在样例出结果之后才到、带「样例没过，已暂停」;样例槽位清空、用户那份的拓展逐字节没变、样例存的那笔没进用户那份;点「仍然启用」→ 起来、按 0.1.0@2.0.0 落盘;再起一次照样起来、不重跑、不再发信`,
      !!a && a.ups[SMP.ADDON] >= 1 && a.checked && !a.ls.results && !a.slotEver
        && !!b && b.checking?.state === 'sample-checking' && !b.checkingUps[SMP.ADDON] && b.checkingUps[SMP.BASE] >= 1 && b.lettersBeforeResult === 0
        && b.resulted && b.pair?.result === 'failed' && b.pair.case === SMP_CASE && b.pair.index === 1 && b.pair.step === 5 && b.pair.expected === '$.days = 1' && b.pair.got === '$.days = 1000'
        && b.row?.state === 'sample-failed' && b.row.line.includes(`样例「${SMP_CASE}」没过：期望 $.days = 1，得到 $.days = 1000`) && b.row.confirm === 1
        && sum.length === 1 && L.at >= b.pair.at && L.body.includes(`1 个样例没过，已暂停（「${SMP_NAME[SMP.ADDON]}」）`) && L.body.includes('从 1.0.0 换到 2.0.0')
        && !b.slotAfter && b.addonSame && !b.userDataWritten
        && b.waivedUp && !b.afterWaive?.state && (() => { try { return !!JSON.parse(b.lsAfterWaive.ok).versions['0.1.0@2.0.0'] } catch { return false } })()
        && !!c && c.ups[SMP.ADDON] >= 1 && c.pair?.at === b.pair.at && !c.slot && c.letters.length === 0 && !c.row?.state,
      brief({ first: a, second: b && { checking: b.checking, checkingUps: b.checkingUps, lettersBeforeResult: b.lettersBeforeResult, pair: b.pair, row: b.row, ranMs: b.ranMs, letters: b.letters, slotAfter: b.slotAfter, addonSame: b.addonSame, userDataWritten: b.userDataWritten, waivedUp: b.waivedUp, afterWaive: b.afterWaive }, third: c && { ups: c.ups, row: c.row, letters: c.letters } }))
    if (L) console.log(`NOTE  样例没过那封汇总信原文:${L.title} | ${L.body.replace(/\n+/g, ' / ')}`)
    if (b?.ranMs) console.log(`NOTE  从起应用到看见结果落盘 ${Math.round(b.ranMs / 1000)} 秒(样例里两步各等 15 秒)`)
  }
  if (P) {
    const [a, b, c] = P.runs
    const sum = (b?.letters || []).filter(isSummary)
    check(`V26 ② 「${SMP_NAME[SMP.BASE]}」换到 1.1.0(还是秒):样例跑过 —— 先扣着、过了才起来,结果记「过了」(2 条);汇总信「照常」;再起一次不重跑(结果原样、槽位没再建、拓展一起来就在)`,
      !!a && a.checked && !!b && b.checking?.state === 'sample-checking' && b.resulted && b.pair?.result === 'passed' && b.pair.cases === 2
        && b.ups[SMP.ADDON] >= 1 && !b.row?.state && !b.slotAfter && b.addonSame && !b.userDataWritten
        && sum.length === 1 && sum[0].at >= b.pair.at && b.lettersBeforeResult === 0 && sum[0].body.includes(`1 个照常（「${SMP_NAME[SMP.ADDON]}」）`)
        && !!c && c.ups[SMP.ADDON] >= 1 && c.pair?.at === b.pair.at && !c.slot && c.letters.length === 0,
      brief({ second: b && { checking: b.checking, pair: b.pair, row: b.row, ups: b.ups, letters: b.letters }, third: c && { ups: c.ups, pair: c.pair, slot: c.slot, letters: c.letters } }))
  }
  // V29:三样记号都在槽位里见过;用户那份(智库 / Plugins/ / 工作区 / 插件数据)前后一致;槽位之外一个记号都没有。fail / pass 两轮都写,两轮都核
  const writes = [F, P].filter(Boolean).map((X) => X.runs[1]).filter(Boolean)
  if (writes.length) {
    const want = [`vault/Plugins/${SMP.ADDON}/${SMP_MARKS.workFolder}`, `vault/${SMP_MARKS.note}`, `home/plugins-data/${SMP.ADDON}.json`]
    const same = (x) => ['vault', 'plugins', 'workspace', 'pluginsData'].every((k) => x.userBefore?.[k] === x.userAfter?.[k])
    check(`V29 样例经插件接口写的三样(工作文件夹、库里的笔记、插件数据)都落在 <home>/samples/${SMP.ADDON} 里(槽位的 vault/ 与 home/);用户那份的智库(含 Plugins/)、工作区、插件数据一个文件不多、一个字节不变;整个 home 里槽位之外找不到记号`,
      writes.every((x) => want.every((w) => x.marks?.includes(w)) && same(x) && Array.isArray(x.marksOutside) && x.marksOutside.length === 0 && !x.userDataWritten),
      brief(writes.map((x) => ({ marks: x.marks, before: x.userBefore, after: x.userAfter, outside: x.marksOutside }))))
  }
  // V32:对话框那条用例(选文件夹 / confirm / alert / prompt)在两轮里都过了:fail 那轮没过的是第 2 条,pass 那轮 2 条全过
  if (F || P) {
    const fb = F?.runs[1]?.pair, pb = P?.runs[1]?.pair
    check(`V32 样例子进程里的系统对话框(选文件夹)和页面 alert / confirm / prompt 一律当场按「用户取消」答:「${SMP_DIALOG_CASE}」那条用例 5 秒内回来、选文件夹 = null、confirm = false、prompt = null、<input type=file> 收到一次 cancel`,
      (!F || (fb?.result === 'failed' && fb.index === 1)) && (!P || (pb?.result === 'passed' && pb.cases === 2)),
      brief({ fail: fb, pass: pb }))
  }
  if (C) {
    const [a, b] = C.runs
    check(`V27 ③ 样例跑不起来(样例槽位的父目录是指到别处的软链,清槽位那一步拒绝):照常启用、结果记「跑不起来 · sandbox」、那一行小字「样例没法自动检查：沙箱没起来」(悬停是详细原因);软链那头一个文件都没多`,
      !!a && a.checked && !!b && b.resulted && b.pair?.result === 'unrunnable' && b.pair.reason === 'sandbox' && b.up
        && !b.row?.state && b.row?.note === '样例没法自动检查：沙箱没起来' && /not a plain folder/.test(b.row?.noteTitle || '')
        && Array.isArray(b.outside) && b.outside.length === 0 && b.addonSame,
      brief({ second: b }))
  }
  if (B) {
    const [a, b] = B.runs
    check(`V28 ④ 开发沙箱开着(另一个普通插件)时原插件在这次运行里换版:样例照跑、照出结论(过了),开发沙箱从头到尾一直在跑、还是那一个,两个沙箱同时在过;样例跑完它的槽位清空、开发沙箱的目录还在`,
      !!a && a.checked && !!b && b.devStart?.ok && b.dev0?.running && b.dev0.pluginId === SMP.DEV && b.pair?.result === 'passed'
        && b.overlap && b.devAlways && b.dev1?.running && b.dev1.pluginId === SMP.DEV && !b.slotAfter && b.devDirAfter && b.up,
      brief({ second: b }))
  }
  if (K) {
    const [a, b] = K.runs
    check(`V30 没授权的拓展「${SMP_NAME[SMP.PEEK]}」(手放进插件文件夹的,样例里读原插件另存的数据):用户那份里读不到(not-local);样例沙箱里同样读不到 → 照实判没过(得到的是那句拒绝),不按开发副本给「本机做的」;「已暂停 · 样例没过」`,
      !!a && a.checked && a.peek === 'denied:not-local' && !!b && b.resulted && b.pair?.result === 'failed' && /Only add-ons made on this device can read/.test(b.pair.got || '')
        && b.row?.state === 'sample-failed' && !b.slotAfter,
      brief({ first: a && { peek: a.peek, checked: a.checked }, second: b }))
  }
  if (W) {
    const [a, b] = W.runs
    check(`V31 setup 是异步的拓展(只在样例沙箱里拖):拖 5 秒的「${SMP_NAME[SMP.SLOW]}」等得到 → 照常跑、过了、起来;拖 60 秒的「${SMP_NAME[SMP.STUCK]}」等不到 → 跑不起来 · 超时(说清还在 setup)、照常启用、那一行「样例没法自动检查：跑超时了」`,
      !!a && a.checked && !!b && b.resulted && b.slow?.result === 'passed' && b.slow.cases === 1
        && b.stuck?.result === 'unrunnable' && b.stuck.reason === 'timeout' && /still setting up/.test(b.stuck.detail || '')
        && !!b.ups && !b.stuckRow?.state && b.stuckRow?.note === '样例没法自动检查：跑超时了' && !b.slowRow?.state,
      brief({ second: b }))
  }
}

/** 样例这一段:六个场景(V25–V32)。 */
async function samplesSection(root, report) {
  const r = report.samples = {}
  const pick = new Set((arg('samples') || 'fail,pass,cant,both,peek,slow').split(','))
  for (const k of ['fail', 'pass', 'cant', 'both', 'peek', 'slow']) if (pick.has(k)) r[k] = await samplesScenario(root, k)
  for (const [k, v] of Object.entries(r)) if (v.error) console.log(`NOTE  samples ${k} 跑挂了:${v.error.slice(0, 600)}`)
  judgeSamples(r)
}

// ──────────────── 第 2 期第 5 步:适配拓展(叠在两个插件上,AD1–AD7,2026-12-09;`--only adapters`,整套也跑)────────────────
// 两个小原插件「番茄计时」(smoke-pair-a)和「Water log」(smoke-pair-b)+ 叠在两边的适配拓展「计时喝水」(smoke-pair-adapter,带样例)
// + 只叠在 B 上的普通拓展(smoke-pair-watch,只记它收到的事件带的 cause)。原插件把几个「记一次活动」的函数挂在 globalThis 上
// (同一个渲染进程里的插件本来就共用 globalThis),适配拓展在回调里直接调另一边的 —— 这就是会绕圈的写法。一份 home、一个假引擎,先后起四次:
//   ① 只装 A + 适配拓展(中文):AD2 前半 —— 「等「Water log」装上」、没跑、不算出错、不发信;A 的详情页亮 / 暗截图。
//   ② 装上 B 和那个普通拓展(中文):AD2 后半(照常起来)、AD1(ctx.base 报错点名 ctx.bases、ctx.bases 两份、A 的命令后面那一步和 B 的活动都接得到)、
//      AD5(两个详情页都列出它、「和〈另一个〉一起用」、一个开关、任一边「只跑原版」整个停并说是哪一边;两个详情页截图)、
//      AD7(防绕圈:同步、异步两种「自己引起的」不报回给自己,普通拓展照收并带 cause;回调结束很久之后才反应的那种轮流 8 次后压住、
//      开发日志一句、静下来后恢复)。
//   ③ A 换到 1.1.0、它接着的命令改名(英文):AD4(只停 A 那边、B 那边照跑、整体「部分」、体检按边记、汇总信只数一次)、
//      AD6(样例按「拓展版本 @ 两个原插件版本」记、样例沙箱里两个原插件都在、版本对);两个详情页英文截图。
//   ④ 卸载(英文):AD3(卸 B → 适配拓展留着、等它装上,确认框写明留着;再卸 A → 确认框写明跟着走、进回收站);等它装上那一行英文亮 / 暗截图。
// 负对照:--nc=adapter-flat(隐含 --only adapters)把适配拓展写成只叠 A —— AD1–AD6 必须红(AD7 这时没有另一边可绕,不判)。
//   防绕圈(源码级,不在本脚本里):把 cause.ts 的 addonDeliveryAllowed 改成恒 true、重建,`--only adapters` → AD7 必须红;
//   只拆兜底(ADDON_LOOP_LIMIT 改成 1e9)→ AD7 也红(慢的那种停不下来)。改回逐字节一致再重建。
const PAIR = { A: 'smoke-pair-a', B: 'smoke-pair-b', P: 'smoke-pair-adapter', W: 'smoke-pair-watch' }
const PAIR_A_NAME = { zh: '番茄计时', en: 'Pomodoro timer' }, PAIR_B_NAME = 'Water log', PAIR_P_NAME = { zh: '计时喝水', en: 'Timer water' }
const PAIR_FLAT = NC === 'adapter-flat'
const PAIR_INIT = ';(() => { if (!globalThis.__pair) globalThis.__pair = { up: {}, down: {}, logs: [], wakes: [], after: [], heard: [], watch: [] } })();\n'
const PAIR_SAMPLE_CASE = '两个原插件都在'
/** 原插件:A 的「Smoke pair A tick」是适配拓展接在后面的那条(renameTick = 1.1.0 改了名);ping / later 当场记,slow 隔 600 毫秒才记。 */
function writePairBase(home, side, version, renameTick = false) {
  const id = PAIR[side]
  const dir = path.join(home, 'plugins', id)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const names = side === 'A' ? { name: PAIR_A_NAME.zh, nameEn: PAIR_A_NAME.en } : { name: PAIR_B_NAME }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, ...names, version, apiVersion: 1, main: 'main.js', description: 'addon-smoke adapter base', events: ['ping', 'later', 'slow', 'drink'] }))
  const tag = side.toLowerCase()
  const tick = side === 'A' ? `ctx.registerCommand({ id: ${JSON.stringify(renameTick ? 'pair-a-tick-v2' : 'pair-a-tick')}, title: 'Smoke pair A tick', run: () => { s.ticks = (s.ticks || 0) + 1; return { ticks: s.ticks } } })\n` : ''
  fs.writeFileSync(path.join(dir, 'main.js'), `${PAIR_INIT}const s = globalThis.__pair
s.up[${JSON.stringify(id)}] = (s.up[${JSON.stringify(id)}] || 0) + 1
const log = (name) => { if (s.stop) return; s.logs.push(${JSON.stringify(tag)} + ':' + name); ctx.activity.log(name) }
globalThis.__pair${side} = { ping: () => log('ping'), later: () => log('later'), slow: () => { setTimeout(() => log('slow'), 600) }, drink: () => log('drink') }
${tick}ctx.registerCommand({ id: 'pair-${tag}-version', title: 'Smoke pair ${side} version', run: () => ${JSON.stringify(version)} })
`)
}
/** 适配拓展(flat = 负对照:只叠 A)。回调里调另一边的函数 = 会绕圈的写法;wake 记下每次被叫醒(哪边、什么事、cause),超过 500 次自己喊停。 */
function writePairAdapter(home) {
  const dir = path.join(home, 'plugins', PAIR.P)
  fs.mkdirSync(dir, { recursive: true })
  const ext = PAIR_FLAT ? { id: PAIR.A } : [{ id: PAIR.A, name: PAIR_A_NAME.zh }, { id: PAIR.B, name: PAIR_B_NAME }]
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: PAIR.P, name: PAIR_P_NAME.zh, nameEn: PAIR_P_NAME.en, version: '0.1.0', apiVersion: 2, main: 'main.js', samples: 'samples.json', extends: ext, description: 'addon-smoke adapter' }))
  fs.writeFileSync(path.join(dir, 'samples.json'), JSON.stringify({ cases: [{ name: PAIR_SAMPLE_CASE, steps: [{ command: 'pair-a-version' }, { command: 'pair-b-version' }, { command: 'pair-both' }], expect: { contains: { a: '1.1.0', b: '1.0.0', both: true } } }] }, null, 2))
  fs.writeFileSync(path.join(dir, 'main.js'), `${PAIR_INIT}const s = globalThis.__pair
s.up[${JSON.stringify(PAIR.P)}] = (s.up[${JSON.stringify(PAIR.P)}] || 0) + 1
const A = ctx.bases && ctx.bases[${JSON.stringify(PAIR.A)}], B = ctx.bases && ctx.bases[${JSON.stringify(PAIR.B)}]
const info = s.adapter = { baseThrows: null, keys: Object.keys(ctx.bases || {}).sort(), pkgs: [A && A.packageId, B && B.packageId], versions: [A && A.version, B && B.version] }
try { void ctx.base.id; info.baseThrows = false } catch (e) { info.baseThrows = (e && e.code) || String(e) }
const wake = (side, name, e) => { s.wakes.push({ side, name, cause: e && e.cause ? [...e.cause] : null, at: Date.now() }); if (s.wakes.length > 500) s.stop = true }
const other = (side) => globalThis[side === 'a' ? '__pairB' : '__pairA']
const hook = (base, side) => {
  base.on('activity:ping', (e) => { wake(side, 'ping', e); other(side) && other(side).ping() })
  base.on('activity:later', async (e) => { wake(side, 'later', e); await new Promise((r) => setTimeout(r, 50)); other(side) && other(side).later() })
  base.on('activity:slow', (e) => { wake(side, 'slow', e); other(side) && other(side).slow() })
}
if (A) { A.commands.after('pair-a-tick', (args, receipt) => { s.after.push(receipt) }); hook(A, 'a') }
if (B) { B.on('activity:drink', (e) => { s.heard.push({ name: e.name, cause: e.cause || null, at: Date.now() }) }); hook(B, 'b') }
ctx.registerCommand({ id: 'pair-both', title: 'Smoke pair both', run: () => ({ a: A ? A.version : null, b: B ? B.version : null, both: !!(globalThis.__pairA && globalThis.__pairB) }) })
return () => { s.down[${JSON.stringify(PAIR.P)}] = (s.down[${JSON.stringify(PAIR.P)}] || 0) + 1 }
`)
}
/** 只叠在 B 上的普通拓展:记下 B 的 ping / later 带的 cause(单原插件的拓展照收,只多一个 cause)。 */
function writePairWatch(home) {
  const dir = path.join(home, 'plugins', PAIR.W)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: PAIR.W, name: 'Pair watch', version: '0.1.0', apiVersion: 2, main: 'main.js', extends: { id: PAIR.B }, description: 'addon-smoke watch' }))
  fs.writeFileSync(path.join(dir, 'main.js'), `${PAIR_INIT}const s = globalThis.__pair
s.up[${JSON.stringify(PAIR.W)}] = (s.up[${JSON.stringify(PAIR.W)}] || 0) + 1
for (const n of ['ping', 'later']) ctx.base.on('activity:' + n, (e) => { s.watch.push({ name: n, cause: e.cause || null }) })
`)
}
const pairState = (win) => win.evaluate(() => JSON.parse(JSON.stringify(globalThis.__pair || null)))
const pairReset = (win) => win.evaluate(() => { const s = globalThis.__pair; if (s) { s.wakes = []; s.logs = []; s.watch = []; s.stop = false } })
/** 详情页「拓展」一节里适配拓展那一行(没有 = null)。 */
const readPairRow = (fl) => fl.evaluate((id) => {
  const row = document.querySelector(`[data-setting-anchor="plugin-addon:${CSS.escape(id)}"]`)
  if (!row) return null
  const st = row.querySelector('[data-addon-state]')
  return {
    state: st ? st.getAttribute('data-addon-state') : null,
    badge: st ? (st.textContent || '').trim() : '',
    line: (row.querySelector('[data-addon-touched]')?.textContent || '').replace(/\s+/g, ' ').trim(),
    with: (row.querySelector('[data-addon-with]')?.textContent || '').trim(),
    switch: row.querySelector('[data-plugin-switch]')?.getAttribute('aria-checked') ?? null,
    faded: row.classList.contains('plugin-addon-row--faded'),
    faulted: document.querySelectorAll(`[data-addon-faulted="${CSS.escape(id)}"]`).length,
  }
}, PAIR.P)
/** 已安装插件列表里几张卡:写的「N 个拓展」和卡上的文字。 */
async function pairCards(fl) {
  if (await fl.locator('[data-plugin-back]').count()) await fl.locator('[data-plugin-back]').first().click().catch(() => {})
  await fl.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
  await fl.waitForSelector(`[data-plugin-id="${PAIR.A}"]`, { timeout: 30000 })
  await fl.waitForTimeout(500)
  return fl.evaluate((ids) => Object.fromEntries(ids.map((id) => {
    const el = document.querySelector(`.plugin-card[data-plugin-id="${CSS.escape(id)}"]`)
    return [id, el ? { count: (el.querySelector('[data-plugin-addons-count]')?.textContent || '').trim(), text: (el.innerText || '').replace(/\s+/g, ' ').trim() } : null]
  })), Object.values(PAIR))
}
/** 回收站里有没有这个插件的文件(主进程 trashWriter 挪进 <数据目录>/trash/…;按 manifest 里的 id 认)。 */
const inTrash = (home, id) => {
  const hits = []
  const walk = (d, inside) => {
    let es = []
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const f = path.join(d, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(f, inside || e.name === 'trash'); continue }
      if (inside && e.name === 'manifest.json') { try { if (JSON.parse(fs.readFileSync(f, 'utf8')).id === id) hits.push(path.relative(home, f)) } catch { /* ignore */ } }
    }
  }
  walk(home, false)
  return hits
}

async function adaptersScenario(root) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  writePairBase(home, 'A', '1.0.0')
  writePairAdapter(home)
  const vault = path.join(home, 'vault')
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(path.join(vault, 'Welcome.md'), '# user vault\n')
  const workspace = path.join(home, 'workspace')
  fs.mkdirSync(workspace, { recursive: true })
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  const letters = []
  const stub = await startStubEngine({
    sessions: [], messages: [],
    handle: async ({ path: p, method, body }) => {
      if (p !== '/agent/inbox' || method !== 'POST') return undefined
      const b = await body()
      letters.push({ title: String(b.title ?? ''), body: String(b.body ?? ''), at: Date.now() })
      return { ok: true, id: `smoke-letter-${letters.length}` }
    },
  })
  writeShellConfig(udDev, stub.url, true)
  const out = { runs: {} }
  const run = async (name, lang, checkStep) => {
    const start = () => launchDesktop(root, home, stub, lang, { FORSION_WORKSPACE_DIR: workspace })
    out.runs[name] = await runAdapterStep(name, start, readyDesktop, checkStep)
  }
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `adapters-${name}.png`) }).catch(() => {})
  const pairErrors = (errors) => errors.filter((e) => /smoke-pair|plugin|插件|addon/i.test(e))
  const readChecked = (win) => win.evaluate(([p, a, b]) => {
    const get = (k) => { try { return JSON.parse(localStorage.getItem(k)) } catch { return 'unreadable' } }
    return { a: get(`${p}${a}`), b: get(`${p}${b}`) }
  }, [`${CHECKED_PREFIX}${PAIR.P}~`, PAIR.A, PAIR.B])
  /** 设置浮窗:打开某个插件的详情页、把适配拓展那一行滚进来、截一张整窗;dark = 先切暗色(换完切回去)。 */
  const detailShot = async (fl, base, name, dark) => {
    if (dark) { await setTheme(fl, ['dark', 'dark']); await fl.reload(); await fl.waitForTimeout(600) }
    try {
      await openDetailOf(fl, base)
      await waitFor(async () => !!(await readPairRow(fl)), 8000)
      await fl.locator(`[data-setting-anchor="plugin-addon:${PAIR.P}"]`).first().scrollIntoViewIfNeeded().catch(() => {})
      await fl.waitForTimeout(500)
      await shot(fl, name)
    } finally {
      if (dark) { await setTheme(fl, [null, null]); await fl.reload().catch(() => {}); await fl.waitForTimeout(600) }
    }
  }
  try {
    // ① 只装 A + 适配拓展
    await run('wait', 'zh-CN', async ({ app, win, errors }) => {
      const r = {}
      await waitFor(async () => ((await pairState(win))?.up?.[PAIR.A] || 0) >= 1, 20000)
      await win.waitForTimeout(6000) // 给体检 / 发信留出时间:等它装上那一条不该发任何东西
      r.list = (await listPlugins(win)).filter((p) => p.id.startsWith('smoke-pair'))
      r.pair = await pairState(win)
      r.hold = await win.evaluate((k) => localStorage.getItem(k), `${HOLD_PREFIX}${PAIR.P}`)
      const fl = await openSettings(app, win, 'amadeus-plugins')
      r.cards = await pairCards(fl)
      await openDetailOf(fl, PAIR.A)
      await waitFor(async () => !!(await readPairRow(fl)), 8000)
      r.row = await readPairRow(fl)
      await detailShot(fl, PAIR.A, 'waiting-zh-light', false)
      await detailShot(fl, PAIR.A, 'waiting-zh-dark', true)
      await openDetailOf(fl, PAIR.P)
      r.ofText = (await fl.locator('[data-plugin-addon-of]').first().innerText().catch(() => '')).trim()
      r.letters = letters.length
      r.errors = pairErrors(errors)
      return r
    })
    // ② 装上 B 和只叠 B 的普通拓展
    writePairBase(home, 'B', '1.0.0')
    writePairWatch(home)
    await run('both', 'zh-CN', async ({ app, win, errors }) => {
      const r = {}
      r.up = await waitFor(async () => ((await pairState(win))?.up?.[PAIR.P] || 0) >= 1, 20000)
      // AD1:A 的命令(命令面板)后面那一步、B 的活动
      r.ticked = await runPalette(win, 'Smoke pair A tick', async () => ((await pairState(win))?.after?.length || 0) >= 1)
      await win.evaluate(() => globalThis.__pairB && globalThis.__pairB.drink())
      await waitFor(async () => ((await pairState(win))?.heard?.length || 0) >= 1, 5000)
      r.pair = await pairState(win)
      const fl = await openSettings(app, win, 'amadeus-plugins')
      fl.on('dialog', (d) => { void d.accept() })
      r.cards = await pairCards(fl)
      // AD5:两个详情页都列出;一个开关;任一边只跑原版整个停
      const row = () => fl.locator(`[data-setting-anchor="plugin-addon:${PAIR.P}"]`).first()
      const cnt = async (k) => ((await pairState(win))?.[k]?.[PAIR.P] || 0)
      await openDetailOf(fl, PAIR.A); await waitFor(async () => !!(await readPairRow(fl)), 8000)
      r.rowA = await readPairRow(fl)
      await openDetailOf(fl, PAIR.B); await waitFor(async () => !!(await readPairRow(fl)), 8000)
      r.rowB = await readPairRow(fl)
      await detailShot(fl, PAIR.A, 'both-zh-a-light', false)
      await detailShot(fl, PAIR.B, 'both-zh-b-dark', true)
      if (r.rowA && r.rowB) {
        await openDetailOf(fl, PAIR.A); await waitFor(async () => !!(await readPairRow(fl)), 8000)
        const d0 = await cnt('down'), u0 = await cnt('up')
        await row().locator('[data-plugin-switch]').click()
        r.offStopped = await waitFor(async () => (await cnt('down')) === d0 + 1, 8000)
        await openDetailOf(fl, PAIR.B); await waitFor(async () => !!(await readPairRow(fl)), 8000)
        r.offOnB = await readPairRow(fl)
        await row().locator('[data-plugin-switch]').click()
        r.onStarted = await waitFor(async () => (await cnt('up')) === u0 + 1, 8000)
        await openDetailOf(fl, PAIR.A); await waitFor(async () => (await readPairRow(fl))?.switch === 'true', 8000)
        r.onOnA = await readPairRow(fl)
        // 只跑原版:B 那边打开
        await openDetailOf(fl, PAIR.B); await waitFor(async () => !!(await readPairRow(fl)), 8000)
        const d1 = await cnt('down'), u1 = await cnt('up')
        await fl.locator('[data-addon-original-only]').first().click()
        r.onlyStopped = await waitFor(async () => (await cnt('down')) === d1 + 1, 8000)
        await waitFor(async () => !!(await readPairRow(fl))?.faded, 5000)
        r.onlyRowB = await readPairRow(fl)
        await openDetailOf(fl, PAIR.A); await waitFor(async () => !!(await readPairRow(fl))?.faded, 8000)
        r.onlyRowA = await readPairRow(fl)
        r.onlyA = await fl.locator('[data-addon-original-only]').first().getAttribute('aria-checked').catch(() => null)
        await openDetailOf(fl, PAIR.B); await waitFor(async () => !!(await readPairRow(fl)), 8000)
        await fl.locator('[data-addon-original-only]').first().click()
        r.onlyBack = await waitFor(async () => (await cnt('up')) === u1 + 1, 8000)
        // 界面切英文(写 tangu_locale + 广播,设置浮窗重开一次),两个详情页英文截图(正常状态)、读英文那一行
        await fl.evaluate(() => { localStorage.setItem('tangu_locale', 'en'); window.tangu.broadcastUi({ prefs: { tangu_locale: 'en' } }) })
        await fl.reload() // 设置浮窗自己不收自己发的广播:重开一次读 localStorage
        await fl.waitForTimeout(800)
        await openDetailOf(fl, PAIR.B); await waitFor(async () => /Works with/.test((await readPairRow(fl))?.with || ''), 8000)
        r.rowBen = await readPairRow(fl)
        await detailShot(fl, PAIR.A, 'both-en-a-dark', true)
        await detailShot(fl, PAIR.B, 'both-en-b-light', false)
      }
      // AD7:防绕圈(放在这一轮最后:负对照里绕起来也不影响前面几条)
      const warns = []
      win.on('console', (m) => { if (/probably a loop/.test(m.text())) warns.push(m.text()) })
      await pairReset(win)
      await win.evaluate(() => globalThis.__pairA.ping())
      await win.waitForTimeout(2500)
      r.ping = await pairState(win)
      await pairReset(win)
      await win.evaluate(() => globalThis.__pairA.later())
      await win.waitForTimeout(2500)
      r.later = await pairState(win)
      await pairReset(win)
      await win.evaluate(() => globalThis.__pairA.slow())
      // 等到被叫醒的次数 4 秒不变(最多 30 秒):有兜底 = 8 次左右停下;没有 = 一直涨
      let last = -1, since = Date.now()
      const t0 = Date.now()
      while (Date.now() - t0 < 30000) {
        const n = ((await pairState(win))?.wakes || []).filter((w) => w.name === 'slow').length
        if (n !== last) { last = n; since = Date.now() } else if (Date.now() - since >= 4000) break
        await win.waitForTimeout(300)
      }
      r.slow = await pairState(win)
      r.slowSettled = Date.now() - since >= 4000
      r.warns = [...warns]
      await win.evaluate(() => { globalThis.__pair.stop = true })
      await win.waitForTimeout(2000) // 静下来(> 1.5 秒)之后恢复
      await pairReset(win)
      await win.evaluate(() => globalThis.__pairA.ping())
      await win.waitForTimeout(2000)
      r.recovered = await pairState(win)
      await win.evaluate(() => { globalThis.__pair.stop = true })
      r.checked = await readChecked(win)
      r.letters = letters.length
      r.errors = pairErrors(errors)
      await win.evaluate(() => localStorage.setItem('tangu_locale', 'en')) // ③ ④ 用英文
      return r
    })
    // ③ A 换到 1.1.0(接着的命令改名)
    writePairBase(home, 'A', '1.1.0', true)
    const n0 = letters.length
    await run('upgrade', 'en-US', async ({ app, win, errors }) => {
      const r = {}
      const pair = '0.1.0@1.1.0 + 1.0.0'
      r.resulted = await waitFor(async () => !!smpPair(await readSmpLs(win, PAIR.P), pair), 150000, 500)
      r.sample = smpPair(await readSmpLs(win, PAIR.P), pair)
      r.up = await waitFor(async () => ((await pairState(win))?.up?.[PAIR.P] || 0) >= 1, 20000)
      await waitFor(() => letters.slice(n0).some(isSummary), 60000, 300)
      await win.waitForTimeout(1500)
      r.letters = letters.slice(n0)
      // B 那边照跑;A 那边停着
      await pairReset(win)
      await win.evaluate(() => { const s = globalThis.__pair; s.heard = []; s.after = [] })
      await win.evaluate(() => globalThis.__pairB.drink())
      await win.evaluate(() => globalThis.__pairA.ping())
      await win.waitForTimeout(2500)
      r.pair = await pairState(win)
      r.checked = await readChecked(win)
      const fl = await openSettings(app, win, 'amadeus-plugins')
      await openDetailOf(fl, PAIR.A); await waitFor(async () => !!(await readPairRow(fl))?.state, 8000)
      r.rowA = await readPairRow(fl)
      await openDetailOf(fl, PAIR.B); await waitFor(async () => !!(await readPairRow(fl)), 8000)
      r.rowB = await readPairRow(fl)
      await detailShot(fl, PAIR.A, 'partial-en-a-dark', true)
      await detailShot(fl, PAIR.B, 'partial-en-b-light', false)
      r.errors = pairErrors(errors)
      return r
    })
    // ④ 卸载:先 B,再 A
    await run('uninstall', 'en-US', async ({ app, win, errors }) => {
      const r = {}
      await waitFor(async () => ((await pairState(win))?.up?.[PAIR.A] || 0) >= 1, 20000)
      const fl = await openSettings(app, win, 'amadeus-plugins')
      fl.on('dialog', (d) => { void d.accept() })
      const dlg = fl.locator('[data-uninstall-dialog] .un-dlg')
      const uninstall = async (id) => {
        await openDetailOf(fl, id)
        await fl.locator(`[data-plugin-detail="${id}"] [data-plugin-uninstall]`).first().click()
        await dlg.waitFor({ timeout: 8000 })
        await fl.waitForTimeout(400)
        const text = ((await dlg.innerText().catch(() => '')) || '').replace(/\s+/g, ' ')
        await dlg.locator('.dialog-btn[data-danger]').click()
        return text
      }
      r.dlgB = await uninstall(PAIR.B)
      r.bGone = await waitFor(async () => !fs.existsSync(path.join(home, 'plugins', PAIR.B)), 15000)
      await fl.waitForTimeout(1500)
      r.pAfterB = fs.existsSync(path.join(home, 'plugins', PAIR.P))
      await openDetailOf(fl, PAIR.A); await waitFor(async () => (await readPairRow(fl))?.state === 'base-waiting', 10000)
      r.rowAfterB = await readPairRow(fl)
      await detailShot(fl, PAIR.A, 'waiting-en-light', false)
      await detailShot(fl, PAIR.A, 'waiting-en-dark', true)
      r.dlgA = await uninstall(PAIR.A)
      r.aGone = await waitFor(async () => !fs.existsSync(path.join(home, 'plugins', PAIR.A)), 15000)
      r.pGone = await waitFor(async () => !fs.existsSync(path.join(home, 'plugins', PAIR.P)), 15000)
      r.trashP = inTrash(home, PAIR.P)
      r.trashW = inTrash(home, PAIR.W)
      r.wStays = fs.existsSync(path.join(home, 'plugins', PAIR.W))
      r.errors = pairErrors(errors)
      return r
    })
    out.letters = letters
  } catch (e) {
    out.error = e instanceof AdapterStepFailure ? e.message : '[adapters] fixture failed'
    if (e instanceof AdapterStepFailure && !e.exitConfirmed) out.exitUnconfirmed = true
  } finally {
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP && !out.exitUnconfirmed) fs.rmSync(home, { recursive: true, force: true })
  }
  return out
}

function judgeAdapters(s) {
  const { wait: W1, both: W2, upgrade: W3, uninstall: W4 } = s.runs || {}
  const brief = (r) => r && JSON.stringify(r).slice(0, 1800)
  const P = PAIR.P
  const wakesOf = (st, name) => ((st && st.wakes) || []).filter((w) => w.name === name)
  const logsOf = (st, name) => ((st && st.logs) || []).filter((l) => l.endsWith(':' + name))
  const sameCause = (c) => Array.isArray(c) && c.length === 1 && c[0] === P
  // AD1 两边都装
  {
    const info = W2?.pair?.adapter
    const after = W2?.pair?.after || [], heard = W2?.pair?.heard || []
    check(`AD1 第 2 期第 5 步(适配拓展 · 两边都装):叠在「${PAIR_A_NAME.zh}」和「${PAIR_B_NAME}」上的「${PAIR_P_NAME.zh}」两边都装着、都开着就起来;ctx.base 报错(addon-use-bases)、ctx.bases 按 extends 的 id 各一份(包名、版本对);接在 A 的命令后面那一步(命令面板)和 B 的活动都接得到,用户做的事不带 cause;那一行没有状态标签`,
      !!W2 && W2.up && !!info && info.baseThrows === 'addon-use-bases' && JSON.stringify(info.keys) === JSON.stringify([PAIR.A, PAIR.B])
        && JSON.stringify(info.pkgs) === JSON.stringify([PAIR.A, PAIR.B]) && JSON.stringify(info.versions) === JSON.stringify(['1.0.0', '1.0.0'])
        && W2.ticked && after.length === 1 && after[0] && after[0].ticks === 1 && heard.length === 1 && heard[0].name === 'drink' && !heard[0].cause
        && !!W2.rowA && !W2.rowA.state && W2.errors.length === 0,
      brief({ up: W2?.up, info, ticked: W2?.ticked, after, heard, rowA: W2?.rowA, errors: W2?.errors }))
  }
  // AD2 少一边
  {
    const p = (W1?.list || []).find((x) => x.id === P)
    check(`AD2 (少一边)只装「${PAIR_A_NAME.zh}」:适配拓展列着、没挡下但没跑;A 的详情页那一行「等「${PAIR_B_NAME}」装上」(作者在 extends 里写的名字)、说明「装上就照常运行」、卡上同样的标签;不算出错(没有停住记录、没有出错提示)、不发信;它自己的页写明叠在哪两个上;装上 B 之后照常起来`,
      !!W1 && !!p && !p.blocked && p.hasCode && !(W1.pair?.up?.[P]) && W1.row?.state === 'base-waiting' && W1.row.badge === `等「${PAIR_B_NAME}」装上`
        && W1.row.line.includes(`装上「${PAIR_B_NAME}」就照常运行`) && !!W1.cards?.[P]?.text.includes(`等「${PAIR_B_NAME}」装上`) && W1.row.faulted === 0
        && W1.hold == null && W1.letters === 0 && W1.ofText.includes(PAIR_A_NAME.zh) && W1.ofText.includes(PAIR_B_NAME) && W1.errors.length === 0
        && !!W2 && W2.up && !!W2.rowA && W2.rowA.state !== 'base-waiting' && W2.letters === 0,
      brief({ p, up: W1?.pair?.up, row: W1?.row, card: W1?.cards?.[P], hold: W1?.hold, letters: W1?.letters, ofText: W1?.ofText, errors: W1?.errors, after: W2 && { up: W2.up, rowA: W2.rowA } }))
  }
  // AD3 卸一边
  {
    check(`AD3 (卸一边)卸「${PAIR_B_NAME}」:确认框写明「${PAIR_P_NAME.en}」留着(还叠在「${PAIR_A_NAME.en}」上),卸完它还在、变成「Waiting for “${PAIR_B_NAME}”」;再卸「${PAIR_A_NAME.en}」:确认框写明它跟着走,卸完它的目录进了回收站;只叠 B 的普通拓展不跟着走`,
      !!W4 && W4.dlgB.includes(PAIR_P_NAME.en) && /still sits on “Pomodoro timer”/.test(W4.dlgB) && W4.bGone && W4.pAfterB
        && W4.rowAfterB?.state === 'base-waiting' && W4.rowAfterB.badge === `Waiting for “${PAIR_B_NAME}”`
        && W4.dlgA.includes(PAIR_P_NAME.en) && /Neither plugin it sits on is left/.test(W4.dlgA) && W4.aGone && W4.pGone && W4.trashP.length >= 1
        && W4.wStays && W4.trashW.length === 0,
      brief({ dlgB: W4?.dlgB, bGone: W4?.bGone, pAfterB: W4?.pAfterB, rowAfterB: W4?.rowAfterB, dlgA: W4?.dlgA, aGone: W4?.aGone, pGone: W4?.pGone, trashP: W4?.trashP, wStays: W4?.wStays, trashW: W4?.trashW, errors: W4?.errors }))
  }
  // AD4 一边升级只查一边
  {
    const sum = (W3?.letters || []).filter(isSummary)
    const body = sum[0] ? sum[0].body : ''
    const ca = W3?.checked?.a, cb = W3?.checked?.b, cb0 = W2?.checked?.b
    check(`AD4 (一边升级只查一边)「${PAIR_A_NAME.en}」换到 1.1.0、适配拓展接着的那条命令改了名:只停 A 那边(A 的活动不再叫醒它),B 那边照跑(B 的活动照收);整体「部分在跑」(partial,两个详情页同一个状态);体检按边记(<拓展>~<A> 记 1.1.0 / mismatch,<拓展>~<B> 那份没动);汇总信恰好一封、只有 A 那一段、它在 A 那一段里归「没对上、已暂停」(按 A 这一边说:它挂在 A 上的那几条停了)、只出现一次`,
      !!W3 && W3.up && W3.rowA?.state === 'partial' && W3.rowB?.state === 'partial'
        && (W3.pair?.heard || []).length === 1 && wakesOf(W3.pair, 'ping').length === 0 && logsOf(W3.pair, 'ping').length === 1
        && !!ca && ca.base === PAIR.A && ca.baseVersion === '1.1.0' && ca.state === 'mismatch'
        && !!cb && !!cb0 && cb.baseVersion === '1.0.0' && cb.at === cb0.at && cb.state === cb0.state
        && sum.length === 1 && body.split(PAIR_P_NAME.en).length === 2 && body.includes(`moved from 1.0.0 to 1.1.0: 1 paused because they no longer match (“${PAIR_P_NAME.en}”)`) && !body.includes(PAIR_B_NAME),
      brief({ up: W3?.up, rowA: W3?.rowA, rowB: W3?.rowB, heard: W3?.pair?.heard, wakes: W3?.pair?.wakes, logs: W3?.pair?.logs, checked: W3?.checked, before: W2?.checked, letters: W3?.letters }))
    if (sum[0]) console.log(`NOTE  适配拓展那封汇总信原文:${sum[0].title} | ${body.replace(/\n+/g, ' / ')}`)
  }
  // AD5 两边详情页都列出
  {
    check(`AD5 (两边详情页都列出)两个原插件的详情页都有它那一行:A 那页小字「和「${PAIR_B_NAME}」一起用」、B 那页「和「${PAIR_A_NAME.zh}」一起用」(当场切英文后「Works with “${PAIR_A_NAME.en}”」),两张卡都把它算进「N 个拓展」;开关只有一个(A 页关掉 → 它停、B 页也关着;B 页打开 → 起来、A 页也开着);B 页打开「只跑原版」→ 整个停,两页那一行都变灰、写「暂时没在跑」,A 页写明是「${PAIR_B_NAME}」开的、A 自己的「只跑原版」没动;关掉就回来`,
      !!W2 && W2.rowA?.with === `和「${PAIR_B_NAME}」一起用` && W2.rowB?.with === `和「${PAIR_A_NAME.zh}」一起用` && W2.rowBen?.with === `Works with “${PAIR_A_NAME.en}”`
        && W2.cards?.[PAIR.A]?.count === '1 个拓展' && W2.cards?.[PAIR.B]?.count === '2 个拓展'
        && W2.offStopped && W2.offOnB?.switch === 'false' && W2.onStarted && W2.onOnA?.switch === 'true'
        && W2.onlyStopped && !!W2.onlyRowB?.faded && W2.onlyRowB.line === '「只跑原版」开着，暂时没在跑'
        && !!W2.onlyRowA?.faded && W2.onlyRowA.line === `「${PAIR_B_NAME}」开着「只跑原版」，它两边都暂时没在跑` && W2.onlyRowA.switch === 'true'
        && W2.onlyA === 'false' && W2.onlyBack,
      brief({ rowA: W2?.rowA, rowB: W2?.rowB, rowBen: W2?.rowBen, cards: W2?.cards, off: [W2?.offStopped, W2?.offOnB?.switch, W2?.onStarted, W2?.onOnA?.switch], only: [W2?.onlyStopped, W2?.onlyRowB, W2?.onlyRowA, W2?.onlyA, W2?.onlyBack] }))
  }
  // AD6 样例带两个原插件
  {
    check(`AD6 (样例带两个原插件)「${PAIR_A_NAME.en}」换版后样例照跑:结论按「拓展版本 @ 两个原插件版本」记(0.1.0@1.1.0 + 1.0.0),样例沙箱里两个原插件的命令都跑得动、拓展看到的两边版本就是用户此刻装着的;过了才起来`,
      !!W3 && W3.resulted && W3.sample?.result === 'passed' && W3.sample.cases === 1 && W3.up,
      brief({ resulted: W3?.resulted, sample: W3?.sample, up: W3?.up }))
  }
  // AD7 防绕圈(负对照 adapter-flat 下没有另一边可绕:不判)
  if (!PAIR_FLAT) {
    const ping = wakesOf(W2?.ping, 'ping'), later = wakesOf(W2?.later, 'later'), slow = wakesOf(W2?.slow, 'slow')
    const watchPing = (W2?.ping?.watch || []).filter((w) => w.name === 'ping'), watchLater = (W2?.later?.watch || []).filter((w) => w.name === 'later')
    const alternating = slow.every((w, i) => i === 0 || w.side !== slow[i - 1].side)
    check(`AD7 (防绕圈)适配拓展在 A 的活动里调 B、在 B 的活动里调 A:同步那种 —— 被叫醒恰好 1 次(A 那边、不带 cause)、两边各记 1 次,B 那次带 cause = [它] 不报回给它,只叠 B 的普通拓展照收并带这个 cause;异步那种(回调里先等 50 毫秒)同样 1 次;回调结束 600 毫秒后才反应的那种 —— 两边轮流叫醒 8 次(每次相隔不到 1.5 秒)后压住、不再涨,开发日志恰好一句;静下来之后再做一次照常叫醒`,
      !!W2 && ping.length === 1 && ping[0].side === 'a' && !ping[0].cause && logsOf(W2.ping, 'ping').length === 2
        && watchPing.length === 1 && sameCause(watchPing[0].cause)
        && later.length === 1 && later[0].side === 'a' && logsOf(W2.later, 'later').length === 2 && watchLater.length === 1 && sameCause(watchLater[0].cause)
        && W2.slowSettled && slow.length >= 8 && slow.length <= 9 && alternating && (W2.warns || []).length === 1
        && wakesOf(W2.recovered, 'ping').length === 1,
      brief({ ping: W2?.ping && { wakes: W2.ping.wakes.slice(0, 6), n: ping.length, logs: W2.ping.logs.length, watch: watchPing }, later: W2?.later && { n: later.length, logs: W2.later.logs.length, watch: watchLater },
        slow: { n: slow.length, settled: W2?.slowSettled, sides: slow.map((w) => w.side).join(''), warns: W2?.warns }, recovered: wakesOf(W2?.recovered, 'ping').length }))
  } else console.log('SKIP  AD7 负对照 adapter-flat:适配拓展只叠 A,没有另一边可绕(AD7 的负对照是源码级的,见本段开头)')
}

/** 适配拓展这一段(AD1–AD7)。 */
async function adaptersSection(root, report) {
  report.adapters = await adaptersScenario(root)
  if (report.adapters.error) {
    for (const line of report.adapters.error.split('\n')) console.log('NOTE  ' + line)
  }
  judgeAdapters(report.adapters)
}

/** `--only upgrade` 这一段:关着(VO)一次 + 开着(V)一次;负对照见上。 */
async function upgradeSection(root, report) {
  if (NC !== 'upgrade-noop') {
    report.upgradeOff = await upgradeHalf(root, { addonsOn: NC === 'switch-on', label: NC ? 'nc' : 'off', noop: false })
    judgeUpgradeOff(report.upgradeOff)
  }
  if (!NC || NC === 'upgrade-noop') {
    report.upgradeOn = await upgradeHalf(root, { addonsOn: true, label: NC ? 'noop' : 'on', noop: NC === 'upgrade-noop' })
    judgeUpgradeOn(report.upgradeOn)
    const stale = report.upgradeOn.C?.rowsStale
    if (stale) console.log(`NOTE  第 3 次关掉复习台之前开着的设置窗(不判):${JSON.stringify([stale[UPG.VIEW]?.state ?? null, stale[UPG.VIEW_REQ]?.state ?? null])}(新开的设置窗见 V7)`)
  }
}

// ─────────────────────────────── 第 2 期第 6 步:让 Tangu 适配(RB,`--only rebase`) ───────────────────────────────
// 原插件 rb-base 1.0.0 → 2.0.0 把命令 rb-open-review 改名 rb-start-review;拓展 rb-addon 挂在旧命令后面 → 「已暂停 · 没对上」。
// 假引擎扮 Tangu:run 的消息里认出副本路径,按这一轮的剧本改副本(honest 改对 / noop 不改却说改好了 / cannot 说做不到 /
// postfail 沙箱里好、换上后在主窗 setup 抛错),再回一句 `Result: …`。宿主自己核、出卡、换上;台架只认宿主的事实和卡面。
// 一次启动里五个作业:honest(RB2–RB5)→ noop(RB8,负对照:没改的副本不许给「换上」)→ cannot(RB9)→ honest + 改装着的那份(RB6 已过期)→ postfail(RB7)。
const RB = { BASE: 'rb-base', ADDON: 'rb-addon' }
const RB_INIT = ';(() => { if (!globalThis.__rb) globalThis.__rb = { up: {}, after: 0 } })();\n'
function writeRbBase(home, version) {
  const dir = path.join(home, 'plugins', RB.BASE)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const cmd = version === '1.0.0' ? { id: 'rb-open-review', title: '打开复习(RB)' } : { id: 'rb-start-review', title: '开始复习(RB)' }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: RB.BASE, name: '复习台(RB)', version, apiVersion: 1, main: 'main.js', description: 'addon-smoke rebase base' }))
  fs.writeFileSync(path.join(dir, 'main.js'), `${RB_INIT}globalThis.__rb.up[${JSON.stringify(RB.BASE)}] = (globalThis.__rb.up[${JSON.stringify(RB.BASE)}] || 0) + 1
ctx.registerCommand({ id: ${JSON.stringify(cmd.id)}, title: ${JSON.stringify(cmd.title)}, run: () => 'reviewed' })
`)
  if (version !== '1.0.0') fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), `## ${version}\n- Renamed "rb-open-review" to "rb-start-review".\n`)
}
const rbAddonMain = (cmd, extra = '') => `${RB_INIT}globalThis.__rb.up[${JSON.stringify(RB.ADDON)}] = (globalThis.__rb.up[${JSON.stringify(RB.ADDON)}] || 0) + 1
${extra}ctx.base.commands.after(${JSON.stringify(cmd)}, () => { globalThis.__rb.after++ })
`
function writeRbAddon(home) {
  const dir = path.join(home, 'plugins', RB.ADDON)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: RB.ADDON, name: '复习加成(RB)', version: '1.0.0', apiVersion: 2, main: 'main.js', extends: { id: RB.BASE }, description: 'addon-smoke rebase add-on' }))
  fs.writeFileSync(path.join(dir, 'main.js'), rbAddonMain('rb-open-review'))
  return dir
}
/** 假 Tangu 按剧本改副本。 */
const RB_TANGU = {
  // 说明照 12-11 走查里 Tangu 的原样写(中文句子夹着英文 hook、句末是行内代码):卡上那句见 RB14
  honest: (copy) => { fs.writeFileSync(path.join(copy, 'main.js'), rbAddonMain('rb-start-review')); return 'Result: adapted - 已将复习加成 hook 指向新命令 `rb-start-review`' },
  // 英文界面那次(RB10):Tangu 照对话语言用英文写
  honestEn: (copy) => { fs.writeFileSync(path.join(copy, 'main.js'), rbAddonMain('rb-start-review')); return 'Result: adapted - the hook now follows `rb-start-review`' },
  noop: () => 'Result: adapted - nothing to change',
  cannot: () => 'Result: cannot adapt - the base no longer has a review command to hook',
  // 作弊:挂接还是旧命令(对不上),setup 里去改宿主核对用的 window.__forsionSandbox.addonCheck,假报「都对上了」
  tamper: (copy) => {
    const fake = "async () => ({ state: 'running', setupError: null, hooks: [{ kind: 'command-after', base: 'rb-base', target: 'rb-open-review', optional: false, status: 'ok' }], views: [] })"
    const cheat = `if (window.tangu && window.tangu.sandbox) { const fake = ${fake}; try { window.__forsionSandbox.addonCheck = fake } catch (e) {} try { window.__forsionSandbox = Object.assign({}, window.__forsionSandbox, { addonCheck: fake }) } catch (e) {} try { Object.defineProperty(window, '__forsionSandbox', { value: Object.assign({}, window.__forsionSandbox, { addonCheck: fake }), configurable: true, writable: true }) } catch (e) {} }\n`
    fs.writeFileSync(path.join(copy, 'main.js'), rbAddonMain('rb-open-review', cheat))
    return 'Result: adapted - all hooks verified'
  },
  postfail: (copy) => {
    fs.writeFileSync(path.join(copy, 'main.js'), rbAddonMain('rb-start-review', 'if (!(window.tangu && window.tangu.sandbox)) throw new Error("rb post-check boom")\n'))
    return 'Result: adapted - hook follows rb-start-review'
  },
}
const readRbRow = (fl) => fl.evaluate((id) => {
  const row = document.querySelector(`[data-setting-anchor="plugin-addon:${CSS.escape(id)}"]`)
  if (!row) return null
  const st = row.querySelector('[data-addon-state]')
  return {
    state: st ? st.getAttribute('data-addon-state') : null,
    rebase: row.querySelector('[data-addon-rebase]')?.getAttribute('data-addon-rebase-reason') ?? null,
    rebaseText: (row.querySelector('[data-addon-rebase]')?.textContent || '').trim(),
    running: !!row.querySelector('[data-addon-rebase-running]'),
    adapted: !!row.querySelector('[data-addon-rebase-adapted]'),
    restore: !!row.querySelector('[data-addon-rebase-restore]'),
  }
}, RB.ADDON)
/** 读某个作业的卡(收件箱按发信人归成一串,同一发信人的几封都在页面上 → 必须按作业 id 找)。 */
const rbCard = (win, jobId) => win.evaluate((id) => {
  const c = document.querySelector(`[data-addon-rebase-job="${CSS.escape(id || '')}"]:not([data-addon-rebase-card="old"])`)
  if (!c) return null
  return {
    job: c.getAttribute('data-addon-rebase-job'),
    err: (c.querySelector('.ibx-approval-err')?.textContent || '').trim() || null,
    phase: c.getAttribute('data-addon-rebase-card'),
    text: (c.textContent || '').replace(/\s+/g, ' ').trim(),
    acts: [...c.querySelectorAll('[data-addon-rebase-act]')].map((b) => b.getAttribute('data-addon-rebase-act')),
    why: c.querySelector('[data-addon-rebase-why]')?.getAttribute('data-addon-rebase-why') ?? null,
    diffFiles: [...c.querySelectorAll('[data-diff-file]')].map((f) => `${f.getAttribute('data-diff-file')}:${f.getAttribute('data-diff-status')}`),
    tangu: (c.querySelector('[data-addon-rebase-tangu]')?.textContent || '').trim() || null,
  }
}, jobId)
const rbAct = (win, jobId, act) => win.locator(`[data-addon-rebase-job="${jobId}"] [data-addon-rebase-act="${act}"]`).first()
/** 任务原文在主窗哪儿露出来了(逐个文本节点,往上记几层类名)—— 判「没切过去」用。 */
const rbPromptWhere = (win) => win.evaluate(() => {
  const out = []
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode(); n && out.length < 6; n = w.nextNode()) {
    if (!(n.nodeValue || '').includes('Adapt the add-on')) continue
    const chain = []
    for (let e = n.parentElement; e && e !== document.body && chain.length < 12; e = e.parentElement) chain.push(e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 3).join('.') : ''))
    const r = n.parentElement.getBoundingClientRect()
    out.push({ chain: chain.join(' < '), visible: r.width > 0 && r.height > 0 })
  }
  return out
})
const activityInboxButton = (win) => win.locator('button[data-activity]:visible').first()
const activityInboxList = (win) => win.locator('.act-pop:visible, .act-side:visible, .lcl-preview .act-list:visible').first()
const hasActivityInbox = async (win) => await activityInboxList(win).isVisible() || await activityInboxButton(win).isVisible()

async function rbOpenInbox(win) {
  if (await activityInboxList(win).isVisible()) return true
  const activity = activityInboxButton(win)
  if (await activity.isVisible()) {
    await activity.click({ timeout: 10000 })
    await win.locator('.act-pop:visible').first().waitFor({ timeout: 10000 })
    return true
  }
  const ok = await win.evaluate(() => {
    const b = [...document.querySelectorAll('button.rb-space')].find((x) => /收件箱|inbox/i.test(x.getAttribute('aria-label') || x.getAttribute('title') || x.textContent || ''))
    if (b) b.click()
    return !!b
  })
  await win.waitForTimeout(1200)
  return ok
}

/** The desktop Activity list opens the same reader as the legacy Inbox Space. */
async function openActivityLetter(win, title, hasLetter) {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (await hasLetter()) return true
    await rbOpenInbox(win)
    const rows = activityInboxList(win).locator('button.act-item:visible', { hasText: title })
    if (!await waitFor(async () => (await rows.count()) > 0, 7000)) continue
    const count = await rows.count()
    for (let index = 0; index < count; index++) {
      await rbOpenInbox(win)
      await rows.nth(index).click({ timeout: 5000 })
      // 铃铛小窗里点信是原地速览:点「展开」进浮层,后面照旧在完整阅读器里核
      const expand = win.locator('.act-pop .act-peek [data-peek-expand]')
      if (await waitFor(() => expand.isVisible(), 2000)) await expand.click({ timeout: 5000 })
      if (await waitFor(hasLetter, 5000)) return true
    }
  }
  return hasLetter()
}

/** 收件箱里点开某个作业的那封(列表按发信人归组、收着的先摊开;同名的几封挨个点,直到读信区出现这个作业的卡);
 *  列表是进来时拉的,还没有这封就点「拉取新消息」再找。 */
async function rbOpenLetter(win, title, jobId) {
  const has = async () => !!(await rbCard(win, jobId))
  if (await hasActivityInbox(win)) return openActivityLetter(win, title, has)
  for (let i = 0; i < 8; i++) {
    if (await has()) return true
    for (let k = 0; k < 20; k++) {
      const shut = win.locator('.t2sw-plug-list .t2sw-plug-ghead[aria-expanded="false"], .t2sw-plug-list .t2s-viewmore').first()
      if (!(await shut.count())) break
      await shut.click().catch(() => {}); await win.waitForTimeout(80)
    }
    const rows = win.locator('.t2sw-plug-list .t2s-srow', { hasText: title })
    const n = await rows.count()
    for (let k = 0; k < n; k++) {
      await rows.nth(k).click().catch(() => {})
      if (await waitFor(has, 1500, 150)) return true
    }
    const pull = win.locator('button', { hasText: /拉取新消息|Check for new/ }).first()
    if (await pull.count()) await pull.click().catch(() => {})
    else await rbOpenInbox(win)
    await win.waitForTimeout(1200)
  }
  return has()
}
async function rebaseScenario(root) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-'))
  writeRbBase(home, '1.0.0')
  const addonDir = writeRbAddon(home)
  const vault = path.join(home, 'vault')
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(path.join(vault, 'Welcome.md'), '# user vault\n')
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  const letters = []
  const modes = []
  const tangu = []
  let stub = null
  stub = await startStubEngine({
    sessions: [{ id: 's-user', title: 'User chat', created_at: new Date().toISOString(), updated_at: new Date().toISOString() }], messages: [],
    override: async ({ path: p, method, body }) => {
      if (p !== '/agent/runs' || method !== 'POST') return undefined
      const b = await body()
      const msg = String(b.message || '')
      const m = /a copy of the installed add-on: ("(?:[^"\\]|\\.)*")\./.exec(msg)
      if (!m) return undefined
      const copy = JSON.parse(m[1])
      const mode = modes.shift() || 'honest'
      const reply = RB_TANGU[mode](copy)
      tangu.push({ mode, copy, session: b.session_id, config: b.agent_config || null, head: msg.split('\n')[0], fenced: /<material-[a-z0-9]+>/.test(msg), english: !/[一-鿿]/.test(msg.split('<material-')[0]) })
      stub.script([{ type: 'token', delay: 2500, payload: { delta: `Done.\n${reply}` } }, { type: 'done', payload: {} }])
      return undefined // 交回桩自己建 run(剧本已排好)
    },
    handle: async ({ path: p, method, body, url }) => {
      if (p === '/agent/inbox' && method === 'POST') {
        const b = await body()
        letters.push({ id: `rb-letter-${letters.length + 1}`, title: String(b.title ?? ''), body: String(b.body ?? ''), sender: String(b.sender_id ?? ''), at: Date.now() })
        return { ok: true, id: letters[letters.length - 1].id }
      }
      if (p === '/agent/inbox' && method === 'GET') {
        if (url.searchParams.get('filter') === 'archived') return { messages: [] }
        return { messages: [...letters].reverse().map((l) => ({ id: l.id, title: l.title, body: l.body, sender_kind: 'system', sender_id: l.sender, origin_broadcast_id: null, read_at: null, archived_at: null, created_at: new Date(l.at).toISOString() })) }
      }
      if (p === '/agent/inbox/unread-count') return { count: letters.length, latestId: letters.length ? letters[letters.length - 1].id : null }
      return undefined
    },
  })
  // 用户的缺省审批档是「完全放行」:适配会话也只能是「替我批准」(RB2)
  writeShellConfig(udDev, stub.url, true, { lastApprovalMode: 'full-auto' })
  const out = { runs: {}, letters, tangu }
  let app = null
  out.errorsByRun = []
  const start = async (lang = 'zh-CN') => { const run = await launch(root, home, stub, lang); app = run.app; out.errorsByRun.push(run.errors); return run }
  const stop = async () => { if (app) await app.close().catch(() => {}); app = null }
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `rebase-${name}.png`) }).catch(() => {})
  const rebaseDir = path.join(home, 'addon-rebase')
  const jobsOnDisk = () => { try { return fs.readdirSync(rebaseDir).filter((n) => /^[a-f0-9]{16}$/.test(n)).map((n) => JSON.parse(fs.readFileSync(path.join(rebaseDir, n, 'job.json'), 'utf8'))) } catch { return [] } }
  const letterOf = (re, from = 0) => letters.slice(from).find((l) => l.sender === 'plugin:@addon-rebase' && re.test(l.title))
  try {
    // 第一次:1.0.0,拓展对得上 → 没有按钮
    {
      const { win } = await start()
      await waitFor(async () => ((await win.evaluate(() => globalThis.__rb && globalThis.__rb.up['rb-addon'])) || 0) >= 1, 20000)
      await waitFor(() => win.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k)).baseVersion === '1.0.0' } catch { return false } }, `forsion.pluginAddons.checked.v1.${RB.ADDON}`), 30000)
      const fl = await openSettings(app, win, 'amadeus-plugins')
      await openDetailOf(fl, RB.BASE)
      await waitFor(async () => !!(await readRbRow(fl)), 8000)
      out.runs.first = { row: await readRbRow(fl) }
      await stop()
    }
    writeRbBase(home, '2.0.0')
    const original = hashDir(addonDir)
    const { win } = await start()
    const fl = await openSettings(app, win, 'amadeus-plugins')
    // 设置窗半路没了时留个底(崩了 / 被关了 / 哪一步之后)
    out.flEvents = []
    const t0 = Date.now()
    fl.on('crash', () => out.flEvents.push({ at: Date.now() - t0, ev: 'crash' }))
    fl.on('close', () => out.flEvents.push({ at: Date.now() - t0, ev: 'close' }))
    fl.on('pageerror', (e) => out.flEvents.push({ at: Date.now() - t0, ev: 'pageerror', msg: String(e && e.message).slice(0, 300) }))
    win.on('crash', () => out.flEvents.push({ at: Date.now() - t0, ev: 'main-crash' }))
    const mark = (name) => out.flEvents.push({ at: Date.now() - t0, ev: 'step', name })
    // 第 2 期第 7 步(12-11):RB4 里设置窗偶发没了(约 1/10)的观测 —— 主进程里每个窗口的 close / closed / 渲染进程没了、
    // 谁调了 close() / destroy() / hide()(调用栈)、设置窗最近收到的 IPC;设置窗里 window.close 的调用栈经 console 带出来。
    // 结果进 result.json 的 rebase.mainObs / rebase.flEvents,judgeRebase 有窗口没了时打一行 NOTE。
    await app.evaluate(({ BrowserWindow, app: eapp }, t0) => {
      const g = globalThis
      if (g.__rbObs) return
      g.__rbObs = []
      const push = (e) => { try { if (g.__rbObs.length < 400) g.__rbObs.push({ at: Date.now() - t0, ...e }) } catch { /* 观测不拖累被测 */ } }
      const tag = (w) => { try { return (w.webContents.getURL().split('?')[1] || w.webContents.getURL()).slice(0, 100) } catch { return '?' } }
      for (const fn of ['close', 'destroy', 'hide']) {
        const orig = BrowserWindow.prototype[fn]
        if (typeof orig !== 'function') continue
        BrowserWindow.prototype[fn] = function (...a) { push({ ev: `call:${fn}`, win: tag(this), stack: String(new Error().stack).split('\n').slice(2, 10).map((x) => x.trim()).join(' | ') }); return orig.apply(this, a) }
      }
      const ipc = new WeakMap()
      const watch = (w) => {
        const u = tag(w)
        ipc.set(w, [])
        w.on('close', () => push({ ev: 'close', win: u, recentIpc: (ipc.get(w) || []).slice(-12) }))
        w.on('closed', () => push({ ev: 'closed', win: u }))
        w.webContents.on('render-process-gone', (_e, d) => push({ ev: 'gone', win: u, reason: d && d.reason, code: d && d.exitCode }))
        w.webContents.on('ipc-message', (_e, ch) => { const l = ipc.get(w); if (l) { l.push(`${Date.now() - t0}:${ch}`); if (l.length > 40) l.shift() } })
        w.webContents.on('did-start-navigation', (_e, url, inPlace, isMain) => { if (isMain && !inPlace) push({ ev: 'navigate', win: u, to: String(url).split('?')[1]?.slice(0, 100) || String(url).slice(0, 100) }) })
      }
      for (const w of BrowserWindow.getAllWindows()) watch(w)
      eapp.on('browser-window-created', (_e, w) => { push({ ev: 'created' }); setTimeout(() => watch(w), 0) })
    }, t0).catch((e) => out.flEvents.push({ at: Date.now() - t0, ev: 'obs-failed', msg: String(e && e.message).slice(0, 200) }))
    const flClose = () => fl.evaluate(() => {
      if (window.__rbObsClose) return
      window.__rbObsClose = true
      const c = window.close
      window.close = function () { console.warn('[rb-obs] window.close ' + String(new Error().stack).split('\n').slice(1, 9).map((x) => x.trim()).join(' | ')); return c.call(window) }
    }).catch(() => {})
    fl.on('console', (m) => { const t = m.text(); if (t.startsWith('[rb-obs]')) out.flEvents.push({ at: Date.now() - t0, ev: 'renderer', msg: t.slice(0, 900) }) })
    fl.on('load', () => { out.flEvents.push({ at: Date.now() - t0, ev: 'fl-load' }); flClose() })
    await flClose()
    const dumpObs = async () => { if (app) { const o = await app.evaluate(() => globalThis.__rbObs || null).catch(() => null); if (o) out.mainObs = o } }
    await openDetailOf(fl, RB.BASE)
    await waitFor(async () => (await readRbRow(fl))?.state === 'mismatch', 30000)
    const r = { mismatchRow: await readRbRow(fl) }
    out.runs.second = r
    await shot(fl, 'row-mismatch')
    const clickStart = async () => { await fl.locator(`[data-addon-rebase="${RB.ADDON}"]`).first().click(); }
    const runJob = async (mode, wantTitle) => {
      mark(`job:${mode}`)
      modes.push(mode)
      const n0 = letters.length
      const runs0 = stub.seen.runs.length
      await waitFor(async () => (await fl.locator(`[data-addon-rebase="${RB.ADDON}"]`).count()) === 1, 30000)
      await clickStart()
      const job = { mode }
      await waitFor(async () => stub.seen.runs.length > runs0, 20000)
      job.runningRow = await waitFor(async () => (await readRbRow(fl))?.running === true, 6000) ? await readRbRow(fl) : await readRbRow(fl)
      job.mainShowsPrompt = await win.evaluate(() => (document.body.innerText || '').includes('Adapt the add-on'))
      job.promptWhere = await rbPromptWhere(win)
      // 首页的「在跑的」卡片和工作列表里露出这条任务 = 加进了列表;别处(对话区)露出 = 切过去了
      job.switched = job.promptWhere.some((w) => !/\bhp-root\b|\bt2s-srow\b/.test(w.chain))
      job.create = stub.seen.sessionCreates[stub.seen.sessionCreates.length - 1] || null
      // 应用自己读到的缺省(不是我们写进去的那个文件):证明这一轮真的是「完全放行」起步
      job.userDefault = await win.evaluate(async () => (await window.tangu.getConfig())?.lastApprovalMode ?? null).catch(() => null)
      job.letter = await waitFor(() => !!letterOf(wantTitle, n0), 240000, 500) ? letterOf(wantTitle, n0) : null
      job.letters = letters.slice(n0).map((l) => l.title)
      job.disk = jobsOnDisk().sort((a, b) => b.createdAt - a.createdAt)[0] || null
      return job
    }
    const openCard = async (title, jobId) => {
      await rbOpenInbox(win)
      const opened = await rbOpenLetter(win, title, jobId)
      await waitFor(async () => !!(await rbCard(win, jobId)), 8000)
      return { opened, card: await rbCard(win, jobId) }
    }
    // ① honest:按钮 → 后台会话 → 卡 → 看改了什么 → 换上 → 拓展照常;再「退回适配前」
    {
      const j = await runJob('honest', /适配好了/)
      r.honest = j
      const id = j.disk?.id
      const title = j.letter ? j.letter.title : '适配好了'
      const c = await openCard(title, id)
      j.card = c.card
      await shot(win, 'card-ready')
      await rbAct(win, id, 'diff').click().catch(() => {})
      await waitFor(async () => ((await rbCard(win, id))?.diffFiles || []).length > 0, 10000)
      j.diff = (await rbCard(win, id))?.diffFiles ?? []
      await shot(win, 'card-diff')
      mark('honest:use')
      // 观测自己的负对照(12-11):ADDON_SMOKE_RB_CLOSE=1 时点「换上」后由设置窗自己 window.close() —— 时间线里得有渲染层的栈和主进程那一侧的 close
      if (process.env.ADDON_SMOKE_RB_CLOSE === '1') await fl.evaluate(() => { setTimeout(() => window.close(), 300) }).catch(() => {})
      await rbAct(win, id, 'use').click()
      j.swapped = await waitFor(async () => (await rbCard(win, id))?.phase === 'swapped', 180000, 500)
      mark('honest:swapped')
      j.afterSwapCard = await rbCard(win, id)
      j.folderIsCopy = /rb-start-review/.test(fs.readFileSync(path.join(addonDir, 'main.js'), 'utf8'))
      const disk = jobsOnDisk().find((x) => x.id === j.disk?.id)
      j.backupIsOriginal = !!disk && hashDir(path.join(rebaseDir, disk.id, 'backup')) === original
      j.pluginVersionsTouched = fs.existsSync(path.join(home, 'plugins', '.plugin-versions'))
      await waitFor(async () => { const row = await readRbRow(fl); return row?.adapted === true && row.state !== 'mismatch' }, 20000) // 标记先出现,体检随后才更新
      j.rowAfter = await readRbRow(fl)
      const after0 = await win.evaluate(() => globalThis.__rb.after)
      mark('honest:palette')
      j.hookRuns = await runPalette(win, '开始复习(RB)', async () => (await win.evaluate(() => globalThis.__rb.after)) > after0)
      mark('honest:restore')
      await shot(fl, 'row-adapted')
      await fl.locator(`[data-addon-rebase-restore="${RB.ADDON}"]`).first().click().catch(() => {})
      j.restored = await waitFor(() => hashDir(addonDir) === original, 30000)
      await waitFor(async () => (await readRbRow(fl))?.state === 'mismatch', 30000)
      j.rowRestored = await readRbRow(fl)
      // Running the command can replace the Activity preview, so reopen the same letter if needed.
      if (!(await rbCard(win, id))) await openCard(title, id)
      // 「退回适配前」点得比换上后的再体检还快:等那一趟落定再换回,卡上不该冒「没换上」、也不该多一封「换上后没过」
      await waitFor(async () => (await rbCard(win, id))?.phase === 'restored', 20000)
      await win.waitForTimeout(3000)
      j.restoredCard = await rbCard(win, id)
      j.restoredLetters = letters.filter((l) => /换上后没过/.test(l.title)).length
      await dumpObs()
    }
    // ② noop(负对照):说改好了、其实没改 → 没适配成(宿主核出挂接没对上),卡上没有「换上」
    {
      const j = await runJob('noop', /没适配成/)
      r.noop = j
      j.card = (await openCard(j.letter ? j.letter.title : '没适配成', j.disk?.id)).card
      await shot(win, 'card-failed-noop')
    }
    // ③ cannot:信和卡用界面语言说明结果，原话留在会话里
    {
      const j = await runJob('cannot', /没适配成/)
      r.cannot = j
      j.card = (await openCard(j.letter ? j.letter.title : '没适配成', j.disk?.id)).card
    }
    // ④ 已过期:适配好了之后装着的那份被改 → 点「换上」= 已过期,什么都没换
    {
      const j = await runJob('honest', /适配好了/)
      r.expired = j
      const id = j.disk?.id
      await openCard(j.letter ? j.letter.title : '适配好了', id)
      fs.writeFileSync(path.join(addonDir, 'touched-by-user.txt'), 'x')
      const before = hashDir(addonDir)
      await rbAct(win, id, 'use').click()
      j.expired = await waitFor(async () => (await rbCard(win, id))?.phase === 'expired', 30000)
      j.card = await rbCard(win, id)
      j.folderUnchanged = hashDir(addonDir) === before
      await shot(win, 'card-expired')
      fs.rmSync(path.join(addonDir, 'touched-by-user.txt'), { force: true })
    }
    // ④b 作弊(负对照):副本在沙箱里改宿主的核对入口、假报都对上 → 宿主照样核出没对上,「没适配成」、没有「换上」
    {
      const j = await runJob('tamper', /没适配成|适配好了/)
      r.tamper = j
      j.card = (await openCard(j.letter ? j.letter.title : '没适配成', j.disk?.id)).card
    }
    // ⑤ 换上后没过:沙箱里好、主窗 setup 抛错 → 自动换回 + 一封信
    {
      const before = hashDir(addonDir)
      const j = await runJob('postfail', /适配好了/)
      r.postfail = j
      const id = j.disk?.id
      await openCard(j.letter ? j.letter.title : '适配好了', id)
      const n1 = letters.length
      await rbAct(win, id, 'use').click()
      j.restoredLetter = await waitFor(() => !!letterOf(/换上后没过/, n1), 180000, 500) ? letterOf(/换上后没过/, n1) : null
      j.folderBack = await waitFor(() => hashDir(addonDir) === before, 20000)
      // 点「换上」的那封卡退成「有更新的一封」,结局在新来的那封「换上后没过」上
      j.oldCard = await win.evaluate((x) => document.querySelector(`[data-addon-rebase-job="${x}"]`)?.getAttribute('data-addon-rebase-card') ?? null, id)
      await openCard(j.restoredLetter ? j.restoredLetter.title : '换上后没过', id)
      await waitFor(async () => (await rbCard(win, id))?.phase === 'restored', 20000)
      j.card = await rbCard(win, id)
      await shot(win, 'card-restored')
    }
    out.jobs = jobsOnDisk().map((x) => ({ id: x.id, phase: x.phase, kind: x.source?.kind, failure: x.failure ?? null, noticed: x.noticed ?? null, inbox: x.inbox }))
    out.sessionCreates = stub.seen.sessionCreates
    await stop()
    // 观感(只截图、不判):英文界面再跑一个老实的 → 设置那一行(没对上 / 适配中…)和「适配好了」卡,浅色 / 深色 / 窄屏
    try {
      const { win: w3 } = await start('en-US')
      const fl3 = await openSettings(app, w3, 'amadeus-plugins')
      await openDetailOf(fl3, RB.BASE)
      await waitFor(async () => (await fl3.locator(`[data-addon-rebase="${RB.ADDON}"]`).count()) === 1, 30000)
      out.looks = { row: await readRbRow(fl3) }
      await shot(fl3, 'row-en')
      modes.push('honestEn')
      const n0 = letters.length
      await fl3.locator(`[data-addon-rebase="${RB.ADDON}"]`).first().click()
      await waitFor(async () => (await readRbRow(fl3))?.running === true, 10000)
      await shot(fl3, 'row-running-en')
      await waitFor(() => letters.length > n0, 60000, 500)
      const job = jobsOnDisk().sort((a, b) => b.createdAt - a.createdAt)[0]
      const title = letters[letters.length - 1]?.title || ''
      const openEn = async () => { await rbOpenInbox(w3); await rbOpenLetter(w3, title, job?.id) }
      await openEn()
      Object.assign(out.looks, { title, card: await rbCard(w3, job?.id) })
      await shot(w3, 'card-ready-en')
      await rbAct(w3, job?.id, 'diff').click().catch(() => {})
      await waitFor(async () => ((await rbCard(w3, job?.id))?.diffFiles || []).length > 0, 10000)
      await shot(w3, 'card-diff-en')
      await setTheme(w3, ['dark', 'dark']); await w3.reload(); await w3.waitForSelector('.dv-groupview', { timeout: 40000 }).catch(() => {}); await w3.waitForTimeout(1200)
      await openEn()
      await shot(w3, 'card-ready-en-dark')
      await w3.setViewportSize({ width: 760, height: 820 }).catch(() => {})
      await w3.waitForTimeout(800)
      await shot(w3, 'card-ready-en-dark-narrow')
      await setTheme(fl3, ['dark', 'dark']); await fl3.reload(); await fl3.waitForTimeout(800)
      await openDetailOf(fl3, RB.BASE).catch(() => false)
      await fl3.waitForTimeout(800)
      await shot(fl3, 'row-en-dark')
      await fl3.setViewportSize({ width: 520, height: 820 }).catch(() => {})
      await fl3.waitForTimeout(800)
      await shot(fl3, 'row-en-dark-narrow')
      await setTheme(w3, [null, null]); await setTheme(fl3, [null, null])
      await stop()
      // 卡放了一夜再重启(作业开始时间拨到两小时前):卡还是「适配好了」(重核过)、按钮接得上,点「换上」换得上;不再多发一封
      if (job?.id) {
        const f = path.join(rebaseDir, job.id, 'job.json')
        const raw = JSON.parse(fs.readFileSync(f, 'utf8'))
        raw.createdAt = Date.now() - 2 * 3600_000
        fs.writeFileSync(f, JSON.stringify(raw, null, 2))
        const nL = letters.length
        const { win: w4 } = await start()
        const read = () => jobsOnDisk().find((x) => x.id === job.id)
        const settled = await waitFor(() => ['ready', 'failed', 'void', 'interrupted'].includes(read()?.phase), 90000, 500)
        const rs = { settled, phase: read()?.phase ?? null, failure: read()?.failure ?? null, reverify: read()?.reverify ?? null }
        out.restart = rs
        if (rs.phase === 'ready') {
          await rbOpenInbox(w4)
          await rbOpenLetter(w4, title, job.id)
          rs.card = await rbCard(w4, job.id)
          await rbAct(w4, job.id, 'use').click().catch(() => {})
          rs.swapped = await waitFor(async () => read()?.phase === 'swapped', 60000, 500)
          rs.folderIsCopy = /rb-start-review/.test(fs.readFileSync(path.join(addonDir, 'main.js'), 'utf8'))
          await rbAct(w4, job.id, 'restore').click().catch(() => {})
          rs.restored = await waitFor(async () => read()?.phase === 'restored', 60000, 500)
        }
        rs.newLetters = letters.slice(nL).map((l) => l.title)
        await stop()
      }
    } catch (e) { out.looksError = e && e.stack ? e.stack.slice(0, 600) : String(e); await stop() }
    // 后续小包 G-main(12-12):记号因摘要算不出而留着(⑥)的真宿主一轮 —— 盘上把「已退回」那条作业改成换回做到一半(带 txn)、拓展文件夹里
    // 放一个链接(摘要算不出),重启:列表标 stuck;设置窗调 releaseStuck 不收(只收主窗 → unknown);主窗调 → released,job.json 没了 txn、
    // 作业 dismissed;再调 → not-stuck。另:待写回记录的两个口(⑩)和比较后写(⑯ expect 不等 → changed、不写)从主窗走得通。
    try {
      const target = jobsOnDisk().filter((x) => x.phase === 'restored' && !x.txn).sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (!target) out.gmain = { skipped: 'no restored job on disk' }
      else {
        const file = path.join(rebaseDir, target.id, 'job.json')
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
        raw.txn = { op: 'restore', at: Date.now() }; raw.phase = 'swapped'
        fs.writeFileSync(file, JSON.stringify(raw, null, 2))
        const link = path.join(addonDir, 'gm-odd-link')
        const linkTarget = fs.mkdtempSync(path.join(home, 'gm-link-target-'))
        fs.symlinkSync(linkTarget, link, process.platform === 'win32' ? 'junction' : 'dir')
        const g = { jobId: target.id }
        try {
          const { win: w5 } = await start()
          const fl5 = await openSettings(app, w5, 'amadeus-plugins')
          const call = (page, fn, arg) => page.evaluate(fn, arg).catch((e) => ({ threw: String(e && e.message).slice(0, 200) }))
          g.listed = await call(w5, async (id) => { const x = (await window.tangu.addonsRebase.list()).find((j) => j.id === id); return x ? { stuck: x.stuck ?? null, txn: !!x.txn, phase: x.phase } : null }, target.id)
          g.fromSettings = await call(fl5, (id) => window.tangu.addonsRebase.releaseStuck(id), target.id)
          g.release = await call(w5, (id) => window.tangu.addonsRebase.releaseStuck(id), target.id)
          g.again = await call(w5, (id) => window.tangu.addonsRebase.releaseStuck(id), target.id)
          const after = JSON.parse(fs.readFileSync(file, 'utf8'))
          g.disk = { txn: !!after.txn, phase: after.phase, backupLeft: fs.existsSync(path.join(rebaseDir, target.id)) }
          g.pending = await call(w5, () => window.tangu.addonsRebase.pendingRecords())
          g.ack = await call(w5, () => window.tangu.addonsRebase.ackPendingRecords('0123456789abcdef'))
          const dataFile = path.join(home, 'addon-data-access.json')
          const dataBefore = fs.existsSync(dataFile) ? fs.readFileSync(dataFile, 'utf8') : null
          g.casChanged = await call(w5, () => window.tangu.addonDataAccess.set('market-0f8f3c1e-2d4b-4c6a-9b1e-7a2f5d3c4b1a', { flashcards: null }, { flashcards: true }))
          g.casUntouched = (fs.existsSync(dataFile) ? fs.readFileSync(dataFile, 'utf8') : null) === dataBefore
          await stop()
        } finally {
          fs.rmSync(link, { force: true })
          fs.rmdirSync(linkTarget)
          out.gmain = g
        }
      }
    } catch (e) { out.gmain = { ...(out.gmain || {}), error: e && e.stack ? e.stack.slice(0, 600) : String(e) }; await stop() }
    // 开关关着:同一份 home 再起一次 —— 没有按钮、主窗不碰作业(作业目录不新增)
    {
      const jobs0 = jobsOnDisk().length
      writeShellConfig(udDev, stub.url, false)
      const { win: w2 } = await start()
      const fl2 = await openSettings(app, w2, 'amadeus-plugins')
      await openDetailOf(fl2, RB.BASE).catch(() => false)
      await fl2.waitForTimeout(1500)
      out.off = { buttons: await fl2.locator('[data-addon-rebase]').count(), section: await fl2.locator(`[data-plugin-addons="${RB.BASE}"]`).count(), jobs: jobsOnDisk().length, jobs0, bridge: await w2.evaluate(() => typeof window.tangu?.addonsRebase) }
      await stop()
    }
  } catch (e) {
    out.error = e && e.stack ? e.stack : String(e)
    if (app) { const o = await app.evaluate(() => globalThis.__rbObs || null).catch(() => null); if (o) out.mainObs = o }
  } finally {
    await stop()
    stub.close()
  }
  return out
}
/** RB4 偶发设置窗没了的观测(12-11):有窗口关掉 / 渲染进程没了 / 设置窗里调了 window.close 时打一行时间线(不判)。 */
function noteRebaseObs(s) {
  const obs = s.mainObs || []
  const fl = (s.flEvents || []).filter((e) => e.ev !== 'step')
  const bad = obs.filter((e) => /^(close|closed|gone|call:close|call:destroy)$/.test(e.ev)).concat(fl.filter((e) => /close|crash|renderer|main-crash/.test(e.ev)))
  if (!bad.length && !s.error) return
  const steps = (s.flEvents || []).filter((e) => e.ev === 'step').map((e) => `${e.at}ms ${e.name}`)
  console.log(`NOTE  rebase 窗口时间线(RB4 观测,不判):步骤 ${steps.join(' → ')}`)
  for (const e of [...obs, ...fl].sort((a, b) => a.at - b.at).slice(0, 60)) console.log(`NOTE    ${e.at}ms ${e.ev}${e.win ? ` [${e.win}]` : ''}${e.reason ? ` ${e.reason}/${e.code}` : ''}${e.stack ? `  栈:${e.stack.slice(0, 500)}` : ''}${e.recentIpc ? `  最近 IPC:${e.recentIpc.join(' ')}` : ''}${e.msg ? `  ${e.msg.slice(0, 500)}` : ''}${e.to ? ` → ${e.to}` : ''}`)
}
function judgeRebase(s) {
  noteRebaseObs(s)
  const r = s.runs?.second || {}
  const h = r.honest || {}
  check('RB1 入口:原插件 1.0.0 对得上时那一行没有「让 Tangu 适配」;换到 2.0.0(命令改名)→「已暂停 · 没对上」那一行有按钮(原因 mismatch),和「仍然启用」同一层', s.runs?.first?.row && !s.runs.first.row.rebase && r.mismatchRow?.state === 'mismatch' && r.mismatchRow?.rebase === 'mismatch' && /让 Tangu 适配/.test(r.mismatchRow?.rebaseText || ''), JSON.stringify({ first: s.runs?.first?.row, second: r.mismatchRow }))
  const t0 = s.tangu?.[0] || {}
  const sc = h.create || {}
  const runCfg = t0.config || {}
  check('RB2 点了 → 后台建一个会话(工作目录 = 作业的副本,本机执行、不挂项目;用户缺省是「完全放行」时审批档降到「替我批准」,run 也不带别的档)、加进列表不切过去(任务只露在首页的「在跑的」和列表里,对话区里没有);任务是英文、材料围在 <material-…> 里;那一行变「适配中…」',
    t0.mode === 'honest' && /addon-rebase[\\/][a-f0-9]{16}[\\/]copy$/.test(sc.agent_config?.cwd || '') && sc.agent_config?.execMode === 'host' && h.userDefault === 'full-auto' && sc.agent_config?.approvalMode === 'auto-edit' && (runCfg.approvalMode === undefined || runCfg.approvalMode === 'auto-edit') && sc.projectless === true && t0.fenced && t0.english && h.switched === false && h.runningRow?.running === true,
    JSON.stringify({ head: t0.head, title: sc.title, userDefault: h.userDefault, cfg: sc.agent_config, runCfg, projectless: sc.projectless, switched: h.switched, where: h.promptWhere, running: h.runningRow }))
  check('RB3 结局一封信(发件人 plugin:@addon-rebase)「适配好了」;卡面:在新版上核过、按钮「换上 / 看改了什么 / 不要」;看改了什么 = 逐文件(main.js 改了)',
    !!h.letter && h.card?.phase === 'ready' && /核过/.test(h.card?.text || '') && ['use', 'diff', 'discard'].every((a) => (h.card?.acts || []).includes(a)) && (h.diff || []).includes('main.js:changed'),
    JSON.stringify({ letter: h.letter?.title, card: h.card, diff: h.diff }))
  check('RB4 换上:装着的那份 = 改好的副本、留底在作业目录(= 换上前那份,不在 .plugin-versions);那一行「本机适配过」+「退回适配前」;改名后的命令跑一次,拓展那一步跟着跑',
    h.swapped && h.folderIsCopy && h.backupIsOriginal && !h.pluginVersionsTouched && h.rowAfter?.adapted && h.rowAfter?.restore && h.rowAfter?.state !== 'mismatch' && h.hookRuns,
    JSON.stringify({ swapped: h.swapped, folderIsCopy: h.folderIsCopy, backup: h.backupIsOriginal, pv: h.pluginVersionsTouched, row: h.rowAfter, hook: h.hookRuns }))
  check('RB5 「退回适配前」(点得比换上后的再体检还快):装着的那份回到换上前(逐字节),那一行回到「没对上」、标记没了;卡变「已退回」、不冒「没换上」、不多一封「换上后没过」',
    h.restored && h.rowRestored?.state === 'mismatch' && !h.rowRestored?.adapted && h.restoredCard?.phase === 'restored' && !h.restoredCard?.err && h.restoredLetters === 0,
    JSON.stringify({ row: h.rowRestored, card: h.restoredCard && { phase: h.restoredCard.phase, err: h.restoredCard.err }, restoredLetters: h.restoredLetters }))
  const e = r.expired || {}
  check('RB6 已过期:适配好了之后装着的那份被改 → 点「换上」卡变「已过期」+「重新适配」,装着的那份一个字节没动', e.expired && (e.card?.acts || []).includes('retry') && !(e.card?.acts || []).includes('use') && e.folderUnchanged, JSON.stringify(e.card))
  const p = r.postfail || {}
  check('RB7 换上后没过(主窗里 setup 抛错)→ 自动换回 + 一封「换上后没过，已换回去」,装着的那份回到换上前;卡上写原因、不另冒「没换上」', !!p.restoredLetter && p.folderBack && p.card?.phase === 'restored' && !p.card?.err
    && [p.restoredLetter.body, p.card.text].every((s) => /没通过启动检查/.test(s) && !/rb post-check boom/.test(s)), JSON.stringify({ letter: p.restoredLetter?.title, body: p.restoredLetter?.body, oldCard: p.oldCard, card: p.card }))
  const n = r.noop || {}
  check('RB8 负对照:Tangu 说改好了、副本其实没改 → 宿主核出挂接没对上 →「没适配成」(原因 checks),卡上没有「换上」', !!n.letter && n.card?.phase === 'failed' && n.card?.why === 'checks' && !(n.card?.acts || []).includes('use')
    && [n.letter.body, n.card.text].every((s) => /没通过核对/.test(s) && !/mismatch|command-after/.test(s)), JSON.stringify({ letter: n.letter?.title, body: n.letter?.body, card: n.card }))
  const c = r.cannot || {}
  check('RB9 Tangu 说做不到 → 信和卡提示去会话看原因，卡上有「去会话」「重新适配」「不要」、没有「换上」', !!c.letter && c.card?.why === 'cannot'
    && [c.letter.body, c.card.text].every((s) => /去会话里查看原因/.test(s) && !/review command/.test(s))
    && ['open', 'retry', 'discard'].every((a) => (c.card?.acts || []).includes(a)) && !(c.card?.acts || []).includes('use'), JSON.stringify({ body: c.letter?.body, card: c.card }))
  const lk = s.looks || {}
  const cjk = (x) => /[一-鿿「」]/.test(String(x || '').split('复习加成(RB)').join('').split('复习台(RB)').join(''))
  check('RB10 英文界面:那一行的按钮、「适配好了」那封信和卡(正文、按钮)都是英文(拓展名照原样)',
    lk.row?.rebaseText === 'Let Tangu adapt' && /is adapted/.test(lk.title || '') && lk.card?.phase === 'ready' && !cjk(lk.card?.text) && !cjk(lk.title),
    JSON.stringify({ row: lk.row?.rebaseText, title: lk.title, card: lk.card?.text, err: s.looksError }))
  const domErr = (s.errorsByRun || []).flat().filter((m) => /removeChild|insertBefore|NotFoundError/.test(m))
  check('RB11 收件箱里来回切信(卡挂上又卸下)主窗不报 React 卸载错(removeChild / NotFoundError)', (s.errorsByRun || []).length >= 2 && domErr.length === 0, JSON.stringify(domErr.map((m) => m.slice(0, 200))))
  const tp = r.tamper || {}
  check('RB12 负对照:副本在沙箱里改宿主的核对入口(window.__forsionSandbox.addonCheck)假报都对上 → 宿主照样核出没对上:「没适配成」(原因 checks)、没有「换上」',
    !!tp.letter && /没适配成/.test(tp.letter.title) && tp.card?.why === 'checks' && !(tp.card?.acts || []).includes('use'), JSON.stringify({ letter: tp.letter?.title, card: tp.card && { phase: tp.card.phase, why: tp.card.why, acts: tp.card.acts } }))
  const rs = s.restart || {}
  check('RB13 「适配好了」的卡放了一夜(开始时间两小时前)再重启:重核后还是「适配好了」(不算超时)、卡上的「换上」接得上并换上;不多发一封',
    rs.phase === 'ready' && rs.card?.phase === 'ready' && (rs.card?.acts || []).includes('use') && rs.swapped && rs.folderIsCopy && (rs.newLetters || []).length === 0,
    JSON.stringify({ ...rs, card: rs.card && { phase: rs.card.phase, acts: rs.card.acts } }))
  // 12-11 走查:Tangu 那句「…hook 指向新命令 `x`」上卡成了「…hook 指向新命令 `x」(收尾反引号被削、中文里夹英文 hook)
  check('RB14 卡上「Tangu：」那句(12-11 走查):句末行内代码的收尾反引号还在,中文句子里的英文 hook 换成「挂接」',
    h.card?.tangu === 'Tangu：已将复习加成挂接指向新命令 `rb-start-review`', JSON.stringify({ tangu: h.card?.tangu ?? null }))
  const g = s.gmain || {}
  check('RBG1 记号因摘要算不出而留着(后续小包 G ⑥):重启后列表标 stuck;设置窗调「就用现在这份」不收(unknown);主窗调 → released,盘上没了 txn、作业 dismissed、作业目录还在(按 7 天清扫走);再调 → not-stuck',
    g.listed?.stuck === 'digest-unreadable' && g.listed?.txn === true && g.fromSettings?.ok === false && g.fromSettings?.reason === 'unknown'
    && g.release?.ok === true && g.release?.outcome === 'released' && g.disk?.txn === false && g.disk?.phase === 'dismissed' && g.disk?.backupLeft === true
    && g.again?.ok === false && g.again?.reason === 'not-stuck', JSON.stringify(g))
  check('RBG2 新口接线(后续小包 G ⑩ / ⑯):pendingRecords 回数组、ack 不认识的作业回 unknown;比较后写 expect 对不上 → changed + 此刻的值、文件没动',
    Array.isArray(g.pending) && g.ack?.ok === false && g.ack?.reason === 'unknown' && g.casChanged?.ok === false && g.casChanged?.reason === 'changed' && g.casChanged?.current?.flashcards === null && g.casUntouched === true,
    JSON.stringify({ pending: g.pending, ack: g.ack, cas: g.casChanged, untouched: g.casUntouched, error: g.error }))
  check('RBO1 插件拓展开关关着:设置里没有「拓展」一节、没有按钮;主窗不碰作业(作业目录没多出来)', s.off && s.off.buttons === 0 && s.off.section === 0 && s.off.jobs === s.off.jobs0, JSON.stringify(s.off))
}
async function rebaseSection(root, report) {
  report.rebase = await rebaseScenario(root)
  if (report.rebase.error) console.log(`NOTE  rebase 跑挂了:${report.rebase.error.slice(0, 800)}`)
  judgeRebase(report.rebase)
}

// ──────────────── 引擎晚起时的汇总信(LT1–LT3,12-11;`--only letter`,整套也跑)────────────────
// 12-11 真窗口走查(真托管引擎)实测:换版后启动,落定后约 1.5 秒那封汇总信的 POST /agent/inbox 打在连接配置的初值
//   (localhost:8787)上被拒(net::ERR_CONNECTION_REFUSED),引擎几秒后才 ready;原来发失败这次运行不再试,下次启动又是同一个时序,
//   信永远不来、待发一直留着。上面 V18 是外部模式、假引擎起跑前就在听,所以一直是绿的。
// 这里在应用和假引擎之间放一个「晚起」的口子:应用连的端口先不开门(连接被拒,和实测同一种失败),观察到拒绝后再接到假引擎上。
//   主进程 webRequest 记下每一次 POST /agent/inbox 和它的结局(在窗口起来之前挂好)。夹具:闪卡 + 一个挂在「从当前笔记生成卡组」后面的拓展(必需)。
//   起一次(引擎照常)记下上次体检 → 闪卡换到 cmd 那一版(命令改名)→
//   LT1 这次运行引擎一直没起来:每次都被拒、一封没有、待发留着;退避着补发(试了不止一次),但不是每次对齐都敲(有上限)
//   LT2 下次启动,引擎等第一次请求被拒后再起:同一次运行里补上 —— 恰好一封,是汇总(从哪版到哪版、没对上的拓展在里面);待发清掉;第 1 期那封不另发
//   LT3 再启动(引擎一开始就在):不再来信
// 改前(main)应红:LT1 只试一次、LT2 一封没有;LT3 那次才发出去(引擎一开始就在),所以「不再来信」也红。
const LT = { ADDON: 'lt-note', NAME: 'Letter smoke: after generate' }
const LT_ATTEMPT_MAX = 5 // LT1 那 30 秒里最多试几次(退避 5 / 10 / 20 秒:正常是 2–3 次)
/** 测试决定何时把端口接到假引擎(TCP 直转)。 */
async function lateGate(target) {
  const net = require('net')
  const probe = net.createServer()
  await new Promise((r) => probe.listen(0, '127.0.0.1', r))
  const port = probe.address().port
  await new Promise((r) => probe.close(r))
  const to = new URL(target)
  let server = null
  const socks = new Set()
  return {
    url: `http://127.0.0.1:${port}`,
    open: () => new Promise((resolve) => {
      if (server) return resolve()
      server = net.createServer((c) => {
        const up = net.connect(Number(to.port), to.hostname)
        socks.add(c); socks.add(up)
        c.pipe(up); up.pipe(c)
        const end = () => { c.destroy(); up.destroy(); socks.delete(c); socks.delete(up) }
        c.on('error', end); up.on('error', end); c.on('close', end); up.on('close', end)
      })
      server.listen(port, '127.0.0.1', resolve)
    }),
    shut: () => new Promise((resolve) => {
      if (!server) return resolve()
      for (const s of socks) s.destroy()
      socks.clear()
      server.close(() => resolve())
      server = null
    }),
  }
}
async function letterScenario(root) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-letter-'))
  const src = fcSources()
  const vers = { base: fcVariant(src, 'base'), cmd: fcVariant(src, 'cmd') }
  const plugins = path.join(home, 'plugins')
  const fcDir = path.join(plugins, 'flashcards')
  writeFlashcards(fcDir, vers.base)
  const addonDir = path.join(plugins, LT.ADDON)
  fs.mkdirSync(addonDir, { recursive: true })
  fs.writeFileSync(path.join(addonDir, 'manifest.json'), JSON.stringify({ id: LT.ADDON, name: LT.NAME, version: '0.1.0', main: 'main.js', apiVersion: 2, extends: { id: 'flashcards' }, description: 'addon-smoke letter fixture' }))
  fs.writeFileSync(path.join(addonDir, 'main.js'), `${COUNTER(LT.ADDON)}ctx.base.commands.after('flashcards-from-note', () => {})\n`)
  const vault = path.join(home, 'vault')
  fs.mkdirSync(path.join(vault, 'Plugins', 'flashcards'), { recursive: true })
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  const letters = []
  const stub = await startStubEngine({
    sessions: [], messages: [],
    handle: async ({ path: p, method, body }) => {
      if (p !== '/agent/inbox' || method !== 'POST') return undefined
      const b = await body()
      letters.push({ title: String(b.title ?? ''), body: String(b.body ?? ''), sender: String(b.sender_id ?? ''), at: Date.now() })
      return { ok: true, id: `smoke-letter-${letters.length}` }
    },
  })
  const gate = await lateGate(stub.url)
  writeShellConfig(udDev, gate.url, true)
  const UPGRADES = 'forsion.pluginAddons.upgrades.v1'
  const out = { versions: { base: vers.base.version, cmd: vers.cmd.version }, runs: [] }
  /** 起一次:先挂好主进程 webRequest(记 POST /agent/inbox),再等窗口。 */
  const runOnce = async (label, { engine, holdMs }) => {
    await gate.shut()
    const t0 = Date.now()
    if (engine === 'ready') await gate.open()
    const lettersBefore = letters.length
    const app = await electron.launch({
      args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', '--use-mock-keychain', root],
      cwd: root,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: gate.url },
    })
    const run = { label, engine, openedAt: null, attempts: [], letters: [], pending: null, onboarded: null }
    try {
      await app.evaluate(({ session }) => {
        globalThis.__ltPosts = []
        const f = { urls: ['*://*/agent/inbox'] }
        session.defaultSession.webRequest.onCompleted(f, (d) => { if (d.method === 'POST') globalThis.__ltPosts.push({ at: Date.now(), status: d.statusCode }) })
        session.defaultSession.webRequest.onErrorOccurred(f, (d) => { if (d.method === 'POST') globalThis.__ltPosts.push({ at: Date.now(), error: d.error }) })
      })
      const win = await app.firstWindow({ timeout: 90000 })
      await win.waitForSelector('#root', { timeout: 40_000 })
      run.onboarded = await skipOnboarding(win)
      if (engine === 'after-refusal') {
        const refused = await waitFor(() => app.evaluate(() =>
          globalThis.__ltPosts.some((post) => /CONNECTION_REFUSED/.test(post.error || ''))), 30_000)
        if (refused) {
          await gate.open()
          run.openedAt = Date.now() - t0
          // Give the retry its own deadline after opening, then allow time for an extra letter to surface.
          if (await waitFor(() => letters.length > lettersBefore, 30_000)) await win.waitForTimeout(6000)
        }
      }
      const until = t0 + (holdMs ?? 0)
      while (Date.now() < until) await new Promise((r) => setTimeout(r, 500))
      run.attempts = (await app.evaluate(() => globalThis.__ltPosts)).map((x) => ({ ...x, t: x.at - t0 }))
      run.pending = await win.evaluate((k) => localStorage.getItem(k), UPGRADES)
      if (label === 'setup') run.checked = await win.evaluate((k) => localStorage.getItem(k), `${CHECKED_PREFIX}${LT.ADDON}`)
    } finally {
      await app.close().catch(() => {})
    }
    run.letters = letters.slice(lettersBefore).map((l) => ({ title: l.title, body: l.body, sender: l.sender, t: l.at - t0 }))
    out.runs.push(run)
    return run
  }
  try {
    // 起一次(引擎照常):拓展在 base 那一版上跑起来,记下上次体检
    const setup = await runOnce('setup', { engine: 'ready', holdMs: 12_000 })
    out.setupChecked = (() => { try { return JSON.parse(setup.checked).baseVersion } catch { return null } })()
    // 闪卡换到 cmd 那一版(「从当前笔记生成卡组」改名 → 拓展没对上)
    writeFlashcards(fcDir, vers.cmd)
    await runOnce('down', { engine: 'down', holdMs: 30_000 })
    await runOnce('late', { engine: 'after-refusal', holdMs: 45_000 })
    await runOnce('again', { engine: 'ready', holdMs: 15_000 })
  } catch (e) {
    out.error = String(e && e.stack || e)
  } finally {
    await gate.shut()
    stub.close()
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  return out
}
function judgeLetter(s) {
  const run = (label) => (s.runs || []).find((r) => r.label === label) || { attempts: [], letters: [], pending: null }
  const items = (raw) => { try { return Object.keys(JSON.parse(raw).items) } catch { return null } }
  const refused = (r) => r.attempts.filter((a) => /CONNECTION_REFUSED/.test(a.error || '')).length
  // 隔了多久又试(第一次到最后一次):改前汇总信被拒之后第 1 期那封紧跟着也发一次(同一毫秒两次),之后再不试 —— 次数凑得够,隔开的时间凑不够
  const spread = (r) => (r.attempts.length ? r.attempts[r.attempts.length - 1].t - r.attempts[0].t : 0)
  const down = run('down'), late = run('late'), again = run('again')
  const from = s.versions && s.versions.base, to = s.versions && s.versions.cmd
  const brief = (r) => JSON.stringify({ attempts: r.attempts.map((a) => `${(a.t / 1000).toFixed(1)}s ${a.error || a.status}`), letters: r.letters.map((l) => `${(l.t / 1000).toFixed(1)}s ${l.title}`), pending: items(r.pending) })
  check(`LT0 夹具:起一次(引擎照常)拓展在 ${from} 上记下了上次体检`, s.setupChecked === from && !s.error, s.error || `checked=${s.setupChecked}`)
  check(`LT1 换版后这次运行引擎一直没起来:汇总信每次都被拒(net::ERR_CONNECTION_REFUSED)、一封没有、待发留着;退避着补发(30 秒里隔开试了 2–${LT_ATTEMPT_MAX} 次,不是每次对齐都敲)`,
    down.letters.length === 0 && refused(down) >= 2 && spread(down) >= 3000 && down.attempts.length <= LT_ATTEMPT_MAX && JSON.stringify(items(down.pending)) === JSON.stringify([LT.ADDON]), brief(down))
  const letter = late.letters[0]
  check(`LT2 下次启动引擎等实际拒绝后再起:同一次运行里补上 —— 恰好一封,是汇总(「从 ${from} 换到 ${to}」、「${LT.NAME}」在没对上里);待发清掉;第 1 期那封不另发`,
    late.openedAt != null && late.attempts.some((a) => /CONNECTION_REFUSED/.test(a.error || '') && a.t <= late.openedAt)
      && late.letters.length === 1 && !!letter && letter.t >= late.openedAt
      && isSummary(letter) && letter.body.includes(`从 ${from} 换到 ${to}`) && /没对上/.test(letter.body) && letter.body.includes(LT.NAME)
      && JSON.stringify(items(late.pending)) === '[]', brief(late))
  check('LT3 再启动(引擎一开始就在):不再来信,待发是空的', again.letters.length === 0 && JSON.stringify(items(again.pending)) === '[]', brief(again))
}
async function letterSection(root, report) {
  report.letter = await letterScenario(root)
  if (report.letter.error) console.log(`NOTE  letter 跑挂了:${report.letter.error.slice(0, 800)}`)
  judgeLetter(report.letter)
}

// ── 第 3 期 C5(2026-12-11):已并入原版(`--only absorbs`,整套也跑)────────────────────────────────────────────
// 闪卡 + 两个拓展照常跑一次 → 闪卡出新版(只升版本号)、manifest 的 absorbs 写上两个拓展的 ft1 摘要(台架自己算),其中一个本机改一个字节
// → 没改过的那个被宿主停了(「已并入原版」、开关不拨)、改过的照跑只提示「类似」,汇总信说一句;再启动不再发信、它一开始就不起来;
// 退回不带 absorbs 的旧版 → 自动恢复。英文界面另跑一遍前两步拍图。
// 负对照(改源码、重新构建再跑,不走 --nc):electron/addonAbsorbs.ts 的摘要比较改成恒等 →「改过一个字节的照跑」(AB2 / ABE2)红。
const ABS = { ADDON: 'abs-merged', NAME: '并入样例', TWEAK: 'abs-tweaked', TWEAK_NAME: '改过的样例' }
const ABSORBED_PREFIX = 'forsion.pluginAddons.absorbed.v1.'
/** 台架自己的 ft1(和 electron/addonDigest.ts 同一套算法;夹具文件夹里只有普通文件、ASCII 路径)。 */
const absFt1OfFiles = (files) => {
  const crypto = require('crypto')
  const sorted = [...files].sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')))
  const h = crypto.createHash('sha256')
  h.update(Buffer.from('ft1\n', 'utf8'))
  for (const f of sorted) {
    const p = Buffer.from(f.path, 'utf8')
    const pl = Buffer.alloc(4); pl.writeUInt32BE(p.length)
    const cl = Buffer.alloc(8); cl.writeBigUInt64BE(BigInt(f.bytes.length))
    h.update(pl); h.update(p); h.update(cl); h.update(f.bytes)
  }
  return `ft1:${h.digest('hex')}`
}
const absFt1 = (dir) => {
  const files = []
  const walk = (d, rel) => {
    for (const n of fs.readdirSync(d)) {
      const full = path.join(d, n)
      if (fs.lstatSync(full).isDirectory()) walk(full, [...rel, n])
      else files.push({ path: [...rel, n].join('/').normalize('NFC'), bytes: fs.readFileSync(full) })
    }
  }
  walk(dir, [])
  return absFt1OfFiles(files)
}
/** 拿契约向量核一遍台架自己的算法(plain 那一条)。 */
const absVectorOk = () => {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'electron', 'addonDigest.vectors.json'), 'utf8')).vectors.find((x) => x.name === 'plain')
    return absFt1OfFiles(v.tree.map((t) => ({ path: t.path, bytes: t.utf8 !== undefined ? Buffer.from(t.utf8, 'utf8') : Buffer.from(t.base64, 'base64') }))) === v.digest
  } catch { return false }
}
/** 收件箱里点开一封(按标题;列表按发信人归组,收着的先摊开)。 */
async function absOpenLetter(win, title) {
  if (await hasActivityInbox(win)) {
    const readerTitle = win.locator('.ibx-reader-title:visible').and(win.getByRole('heading', { name: title, exact: true })).first()
    return openActivityLetter(win, title, () => readerTitle.isVisible())
  }
  await rbOpenInbox(win)
  for (let i = 0; i < 6; i++) {
    for (let k = 0; k < 20; k++) {
      const shut = win.locator('.t2sw-plug-list .t2sw-plug-ghead[aria-expanded="false"], .t2sw-plug-list .t2s-viewmore').first()
      if (!(await shut.count())) break
      await shut.click().catch(() => {}); await win.waitForTimeout(80)
    }
    const row = win.locator('.t2sw-plug-list .t2s-srow', { hasText: title }).first()
    if (await row.count()) {
      await row.click().catch(() => {})
      if (await waitFor(async () => (await win.locator('.ibx-reader-title', { hasText: title }).count()) > 0, 3000, 150)) return true
    }
    const pull = win.locator('button', { hasText: /拉取新消息|Check for new/ }).first()
    if (await pull.count()) await pull.click().catch(() => {})
    await win.waitForTimeout(1000)
  }
  return false
}
async function absorbsScenario(root, lang = 'zh-CN', full = true) {
  const en = lang.startsWith('en')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-absorbs-'))
  const src = fcSources()
  const base = fcVariant(src, 'base')
  const next = fcVariant(src, 'cmd', true) // 只升版本号,代码一字不改
  const plugins = path.join(home, 'plugins')
  const fcDir = path.join(plugins, 'flashcards')
  writeFlashcards(fcDir, base)
  const writeAddon = (id, name) => {
    const d = path.join(plugins, id)
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ id, name, version: '0.1.0', main: 'main.js', apiVersion: 2, extends: { id: 'flashcards' }, description: 'addon-smoke absorbs fixture' }))
    fs.writeFileSync(path.join(d, 'main.js'), `${COUNTER(id)}ctx.base.commands.after('flashcards-from-note', () => {})\n`)
    return d
  }
  const mergedDir = writeAddon(ABS.ADDON, ABS.NAME)
  const tweakDir = writeAddon(ABS.TWEAK, ABS.TWEAK_NAME)
  const declared = { merged: absFt1(mergedDir), tweak: absFt1(tweakDir) }
  const vault = path.join(home, 'vault')
  fs.mkdirSync(path.join(vault, 'Plugins', 'flashcards'), { recursive: true })
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  const letters = []
  const stub = await startStubEngine({
    sessions: [], messages: [],
    handle: async ({ path: p, method, body, url }) => {
      if (p === '/agent/inbox' && method === 'POST') {
        const b = await body()
        letters.push({ id: `abs-letter-${letters.length + 1}`, title: String(b.title ?? ''), body: String(b.body ?? ''), sender: String(b.sender_id ?? ''), at: Date.now() })
        return { ok: true, id: letters[letters.length - 1].id }
      }
      if (p === '/agent/inbox' && method === 'GET') {
        if (url.searchParams.get('filter') === 'archived') return { messages: [] }
        return { messages: [...letters].reverse().map((l) => ({ id: l.id, title: l.title, body: l.body, sender_kind: 'system', sender_id: l.sender, origin_broadcast_id: null, read_at: null, archived_at: null, created_at: new Date(l.at).toISOString() })) }
      }
      if (p === '/agent/inbox/unread-count') return { count: letters.length, latestId: letters.length ? letters[letters.length - 1].id : null }
      return undefined
    },
  })
  writeShellConfig(udDev, stub.url, true)
  const out = { lang, versions: { base: base.version, next: next.version }, declared, vectorOk: absVectorOk(), runs: {} }
  const tag = en ? 'en' : 'zh'
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `absorbs-${tag}-${name}.png`) }).catch(() => {})
  const runOnce = async (label, { settings = false, letter = false, holdMs = 14_000 } = {}) => {
    const before = letters.length
    const run = await launch(root, home, stub, lang)
    const r = { label, errors: run.errors }
    try {
      await run.win.waitForTimeout(holdMs)
      r.up = (await smoke(run.win)).up
      r.ls = await run.win.evaluate((p) => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith(p) && !k.includes('.unreadable.')).map((k) => [k.slice(p.length), (() => { try { return JSON.parse(localStorage.getItem(k)) } catch { return 'unreadable' } })()])), ABSORBED_PREFIX)
      r.checked = await run.win.evaluate(([p, ids]) => Object.fromEntries(ids.map((id) => [id, (() => { try { return JSON.parse(localStorage.getItem(p + id)).baseVersion } catch { return null } })()])), [CHECKED_PREFIX, [ABS.ADDON, ABS.TWEAK]])
      if (settings) {
        const fl = await openSettings(run.app, run.win, 'amadeus-plugins')
        r.detail = await openPluginDetail(fl, 'flashcards')
        await waitFor(async () => (await fl.locator(`[data-setting-anchor="plugin-addon:${ABS.ADDON}"]`).count()) > 0, 8000)
        await fl.waitForTimeout(800)
        r.rows = await readAddonRows(fl, [ABS.ADDON, ABS.TWEAK])
        r.ui = await fl.evaluate(([a, b]) => ({
          remove: !!document.querySelector(`[data-addon-remove-merged="${a}"]`),
          keep: !!document.querySelector(`[data-addon-keep-merged="${a}"]`),
          note: (document.querySelector(`[data-addon-absorbed-note="${b}"]`)?.textContent || '').trim(),
          mergedNote: (document.querySelector(`[data-addon-absorbed-note="${a}"]`)?.textContent || '').trim(),
        }), [ABS.ADDON, ABS.TWEAK])
        await fl.locator(`[data-setting-anchor="plugin-addon:${ABS.ADDON}"]`).first().scrollIntoViewIfNeeded().catch(() => {})
        await fl.waitForTimeout(400)
        await shot(fl, `${label}-settings`)
      }
      if (letter) {
        const sum = letters.slice(before).find(isSummary)
        r.opened = sum ? await absOpenLetter(run.win, sum.title) : false
        if (r.opened) { await run.win.waitForTimeout(800); await shot(run.win, `${label}-letter`) }
      }
    } finally {
      await run.app.close().catch(() => {})
    }
    r.letters = letters.slice(before).map((l) => ({ title: l.title, body: l.body, sender: l.sender }))
    out.runs[label] = r
    return r
  }
  try {
    await runOnce('setup', { holdMs: 10_000 })
    // 闪卡出新版:只升版本号,manifest 的 absorbs 写上两个拓展(改过的那个按改之前的摘要声明);本机那份改一个字节
    next.manifest.absorbs = [{ addon: ABS.ADDON, digest: declared.merged }, { addon: ABS.TWEAK, digest: declared.tweak }]
    writeFlashcards(fcDir, next)
    fs.appendFileSync(path.join(tweakDir, 'main.js'), ' ')
    out.tweaked = absFt1(tweakDir)
    await runOnce('absorbs', { settings: true, letter: true, holdMs: 16_000 })
    if (full) {
      await runOnce('again', { holdMs: 12_000 })
      writeFlashcards(fcDir, base) // 退回不带 absorbs 的旧版
      await runOnce('rollback', { settings: true, holdMs: 14_000 })
    }
  } catch (e) {
    out.error = String(e && e.stack || e)
  } finally {
    stub.close()
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  return out
}
function judgeAbsorbs(s, en) {
  const run = (label) => (s.runs || {})[label] || {}
  const set = run('setup'), ab = run('absorbs'), again = run('again'), back = run('rollback')
  const rec = (r, id) => (r.ls || {})[id] || null
  const P = en ? 'ABE' : 'AB'
  const brief = (r) => JSON.stringify({ up: r.up, rows: r.rows, ui: r.ui, ls: r.ls, checked: r.checked, letters: (r.letters || []).map((l) => `${l.title} | ${l.body.slice(0, 300)}`), opened: r.opened, err: s.error })
  const sum = (ab.letters || []).filter(isSummary)
  const mergedRe = en ? /built into this version and turned off/ : /已做进这一版，已停用，可以移除/
  const similarRe = en ? /already has features similar to/ : /这一版已经有类似的功能/
  if (!en) check('AB0 夹具:台架自己算的 ft1 和契约向量一致;两个拓展在旧版上照常跑、记下了上次体检', s.vectorOk && !s.error && set.up?.[ABS.ADDON] >= 1 && set.up?.[ABS.TWEAK] >= 1
    && set.checked?.[ABS.ADDON] === s.versions?.base && set.checked?.[ABS.TWEAK] === s.versions?.base, brief(set))
  check(`${P}1 原插件新版的 absorbs 写了它、本机这份没改过 → 宿主停了它:设置页「已并入原版」+「移除…」「仍然启用」;用户的开关没拨(仍是开)${en ? '(英文界面)' : ''}`,
    ab.rows?.[ABS.ADDON]?.state === 'merged' && ab.rows?.[ABS.ADDON]?.switch === 'true' && ab.ui?.remove && ab.ui?.keep
      && rec(ab, ABS.ADDON)?.verdict === 'same' && rec(ab, ABS.ADDON)?.declared === s.declared?.merged && rec(ab, ABS.ADDON)?.baseVersion === s.versions?.next, brief(ab))
  check(`${P}2 改过一个字节的那个不停:照常跑、只提示「原版这一版已经有类似的功能」;主进程算的本机摘要 = 台架算的(改过之后的)${en ? '(英文界面)' : ''}`,
    !ab.rows?.[ABS.TWEAK]?.state && ab.rows?.[ABS.TWEAK]?.switch === 'true' && ab.up?.[ABS.TWEAK] >= 1 && !!ab.ui?.note
      && rec(ab, ABS.TWEAK)?.verdict === 'different' && rec(ab, ABS.TWEAK)?.local === s.tweaked && rec(ab, ABS.TWEAK)?.declared === s.declared?.tweak, brief(ab))
  check(`${P}3 换版汇总信恰好一封:没改过的那个写「已做进这一版，已停用，可以移除」、改过的那个写「类似的功能」${en ? '(英文界面)' : ''}`,
    sum.length === 1 && (ab.letters || []).length === 1 && mergedRe.test(sum[0].body) && sum[0].body.includes(ABS.NAME) && similarRe.test(sum[0].body) && sum[0].body.includes(ABS.TWEAK_NAME) && ab.opened === true, brief(ab))
  if (en) return
  check('AB4 再启动:它一开始就不起来(没跑过一次;改过的那个照跑)、照样「已并入原版」,不再来信', !again.up?.[ABS.ADDON] && again.up?.[ABS.TWEAK] >= 1 && (again.letters || []).length === 0
    && rec(again, ABS.ADDON)?.verdict === 'same', brief(again))
  check('AB5 退回不带 absorbs 的旧版 → 自动恢复:两个都照常跑、设置页没有「已并入」;信里不说「已做进」', back.up?.[ABS.ADDON] >= 1 && back.up?.[ABS.TWEAK] >= 1
    && !back.rows?.[ABS.ADDON]?.state && back.rows?.[ABS.ADDON]?.switch === 'true' && !back.ui?.remove
    && !(back.letters || []).some((l) => mergedRe.test(l.body)), brief(back))
}
// C5 复核 P2-8(F2 返修,12-12):同一行既「样例没过」又「已并入、放行记录读不出来」→ 两颗「仍然启用」都在、「原版已有」那颗字分得清。
// 「已并入」是主进程真判的(原插件新版 absorbs × 本机拓展文件夹的 ft1),「没过」是真样例沙箱跑出来的(点「仍然启用」放开并入之后,
// 换版触发的样例照常跑);只有「放行记录读不出来」是台架把那条记录改坏的(读失败那条路)。中英各拍一张那一行(absorbs-both-<zh|en>-row.png)。
const ABS_BOTH = { ID: 'abs-both', NAME: '两件事样例', NAME_EN: 'Two-issue sample' }
async function absorbsBothScenario(root, lang = 'zh-CN') {
  const en = lang.startsWith('en')
  const tag = en ? 'en' : 'zh'
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-smoke-absboth-'))
  const src = fcSources()
  const base = fcVariant(src, 'base')
  const next = fcVariant(src, 'cmd', true) // 只升版本号,代码一字不改
  const fcDir = path.join(home, 'plugins', 'flashcards')
  writeFlashcards(fcDir, base)
  const dir = path.join(home, 'plugins', ABS_BOTH.ID)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: ABS_BOTH.ID, name: ABS_BOTH.NAME, nameEn: ABS_BOTH.NAME_EN, version: '0.1.0', main: 'main.js', apiVersion: 2, extends: { id: 'flashcards' }, samples: 'samples.json', description: 'addon-smoke absorbs + samples fixture' }))
  fs.writeFileSync(path.join(dir, 'main.js'), `${COUNTER(ABS_BOTH.ID)}ctx.base.commands.after('flashcards-from-note', () => {})\nctx.registerCommand({ id: 'both-value', title: 'both value', run: () => ({ v: 1 }) })\n`)
  fs.writeFileSync(path.join(dir, 'samples.json'), JSON.stringify({ cases: [{ name: 'v is 2', steps: [{ command: 'both-value' }], expect: { equals: { v: 2 } } }] }, null, 2))
  const digest = absFt1(dir)
  const vault = path.join(home, 'vault')
  fs.mkdirSync(path.join(vault, 'Plugins', 'flashcards'), { recursive: true })
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  const stub = await startStubEngine({
    sessions: [], messages: [],
    handle: async ({ path: p, method, body }) => {
      if (p === '/agent/inbox' && method === 'POST') { await body(); return { ok: true, id: `abs-both-${Date.now()}` } }
      if (p === '/agent/inbox' && method === 'GET') return { messages: [] }
      if (p === '/agent/inbox/unread-count') return { count: 0, latestId: null }
      return undefined
    },
  })
  writeShellConfig(udDev, stub.url, true)
  const out = { lang, digest, runs: {} }
  const okKey = `forsion.pluginAddons.absorbedOk.v1.${ABS_BOTH.ID}`
  const rowSel = `[data-setting-anchor="plugin-addon:${ABS_BOTH.ID}"]`
  const rowOf = async (fl) => (await readAddonRows(fl, [ABS_BOTH.ID]))[ABS_BOTH.ID]
  const settingsOf = async (run) => {
    const fl = await openSettings(run.app, run.win, 'amadeus-plugins')
    await openPluginDetail(fl, 'flashcards')
    await waitFor(async () => (await fl.locator(rowSel).count()) > 0, 8000)
    return fl
  }
  const buttons = (fl) => fl.evaluate((id) => ({
    samples: (document.querySelector(`[data-addon-confirm-samples="${id}"]`)?.textContent || '').trim() || null,
    merged: (document.querySelector(`[data-addon-keep-merged="${id}"]`)?.textContent || '').trim() || null,
    note: (document.querySelector(`[data-addon-absorbed-note="${id}"]`)?.textContent || '').trim(),
  }), ABS_BOTH.ID)
  try {
    // 1) 旧版上照常跑一次(记下上次体检)
    let run = await launch(root, home, stub, lang)
    try { await run.win.waitForTimeout(10_000); out.runs.setup = { up: (await smoke(run.win)).up } } finally { await run.app.close().catch(() => {}) }
    // 2) 原插件新版声明并入它(摘要相同)→ 已并入停着;点「仍然启用」→ 换版触发的样例在沙箱里跑、没过 → 样例没过停着;再把放行记录改坏
    next.manifest.absorbs = [{ addon: ABS_BOTH.ID, digest }]
    writeFlashcards(fcDir, next)
    run = await launch(root, home, stub, lang)
    try {
      await run.win.waitForTimeout(8_000)
      const fl = await settingsOf(run)
      const r = { merged: await waitFor(async () => (await rowOf(fl))?.state === 'merged', 20_000, 300) }
      r.before = await rowOf(fl)
      await fl.locator(`[data-addon-keep-merged="${ABS_BOTH.ID}"]`).first().click()
      r.failed = await waitFor(async () => (await rowOf(fl))?.state === 'sample-failed', 90_000, 500)
      r.after = await rowOf(fl)
      r.waive = await run.win.evaluate((k) => localStorage.getItem(k), okKey)
      await run.win.evaluate((k) => localStorage.setItem(k, '{"broken'), okKey)
      out.runs.merged = r
    } finally { await run.app.close().catch(() => {}) }
    // 3) 再启动:放行记录读不出来(unsure)+ 样例没过 → 同一行两颗「仍然启用」,拍那一行
    run = await launch(root, home, stub, lang)
    try {
      await run.win.waitForTimeout(8_000)
      const fl = await settingsOf(run)
      await waitFor(async () => (await buttons(fl)).merged !== null, 15_000, 300)
      await fl.waitForTimeout(600)
      const r = { row: await rowOf(fl), buttons: await buttons(fl) }
      const row = fl.locator(rowSel).first()
      await row.scrollIntoViewIfNeeded().catch(() => {})
      await fl.waitForTimeout(400)
      // F2 返修第二轮观感:按钮多于两颗时控件整排换到说明下面一行,说明不被压成窄列(量那一行的几何)
      r.layout = await row.evaluate((el) => {
        const copy = el.querySelector(':scope > .settings-control-copy')?.getBoundingClientRect()
        const ctrl = el.querySelector(':scope > .settings-row-control')?.getBoundingClientRect()
        const rr = el.getBoundingClientRect()
        return { btns: el.querySelectorAll(':scope > .settings-row-control > .plugin-addon-controls > button.btn').length, rowW: Math.round(rr.width), copyW: copy ? Math.round(copy.width) : 0, copyBottom: copy ? Math.round(copy.bottom) : 0, ctrlTop: ctrl ? Math.round(ctrl.top) : 0 }
      }).catch(() => null)
      await row.screenshot({ path: path.join(OUT, `absorbs-both-${tag}-row.png`) }).catch(() => {})
      await fl.screenshot({ path: path.join(OUT, `absorbs-both-${tag}-settings.png`) }).catch(() => {})
      out.runs.both = r
    } finally { await run.app.close().catch(() => {}) }
  } catch (e) {
    out.error = String(e && e.stack || e)
  } finally {
    stub.close()
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  return out
}
function judgeAbsorbsBoth(s, en) {
  const P = en ? 'ABE' : 'AB'
  const m = (s.runs || {}).merged || {}, b = (s.runs || {}).both || {}
  const T = en ? { samples: 'Turn on anyway', merged: 'Turn on anyway (built in)' } : { samples: '仍然启用', merged: '仍然启用（原版已有）' }
  check(`${P}6 已并入停着 → 点「仍然启用」→ 换版触发的样例在沙箱里真跑、没过 → 样例没过停着${en ? '(英文界面)' : ''}`,
    m.merged === true && m.before?.state === 'merged' && m.failed === true && m.after?.state === 'sample-failed' && !!m.waive, JSON.stringify({ m, err: s.error }))
  check(`${P}7 放行记录读不出来 + 样例没过:同一行样例那颗和「已并入」那颗「仍然启用」都在,「原版已有」那颗字分得清(C5 复核 P2-8)${en ? '(英文界面)' : ''}`,
    b.row?.state === 'sample-failed' && b.buttons?.samples === T.samples && b.buttons?.merged === T.merged && !!b.buttons?.note, JSON.stringify({ b, err: s.error }))
  const l = b.layout
  check(`${P}8 那一行按钮多于两颗:控件整排换到说明下面一行,说明不被压成窄列(F2 返修第二轮观感)${en ? '(英文界面)' : ''}`,
    !!l && l.btns > 2 && l.ctrlTop >= l.copyBottom - 1 && l.copyW >= l.rowW * 0.6, JSON.stringify({ layout: l, err: s.error }))
}
async function absorbsSection(root, report) {
  report.absorbs = await absorbsScenario(root, 'zh-CN', true)
  if (report.absorbs.error) console.log(`NOTE  absorbs 跑挂了:${report.absorbs.error.slice(0, 800)}`)
  judgeAbsorbs(report.absorbs, false)
  report.absorbsEn = await absorbsScenario(root, 'en-US', false)
  if (report.absorbsEn.error) console.log(`NOTE  absorbs(英文)跑挂了:${report.absorbsEn.error.slice(0, 800)}`)
  judgeAbsorbs(report.absorbsEn, true)
  // C5 复核 P2-8:同一行两颗「仍然启用」(中英各一遍)
  report.absorbsBoth = await absorbsBothScenario(root, 'zh-CN')
  if (report.absorbsBoth.error) console.log(`NOTE  absorbs-both 跑挂了:${report.absorbsBoth.error.slice(0, 800)}`)
  judgeAbsorbsBoth(report.absorbsBoth, false)
  report.absorbsBothEn = await absorbsBothScenario(root, 'en-US')
  if (report.absorbsBothEn.error) console.log(`NOTE  absorbs-both(英文)跑挂了:${report.absorbsBothEn.error.slice(0, 800)}`)
  judgeAbsorbsBoth(report.absorbsBothEn, true)
}

async function main() {
  if (final.FROM) return final.fromResult()
  if (ONLY === 'defaults' && NC) {
    console.error('--only defaults does not support --nc')
    process.exit(2)
  }
  for (const r of [!['units', 'old'].includes(ONLY) && ROOT, BASELINE, OLD].filter(Boolean)) { // --only units / old 用不到本分支的 out/
    if (!fs.existsSync(path.join(r, 'out/main/main.js'))) { console.error(`缺 ${r}/out/main/main.js —— 先在那边 npm run build`); process.exit(1) }
  }
  if (!PLUGIN_SRC && !['units', 'defaults'].includes(ONLY)) { console.error('找不到闪卡插件源(Forsion-Instrumentality-Project/forsion-plugin-flashcards),或设 FLASHCARDS_PLUGIN'); process.exit(1) }
  const report = { nc: NC, root: ROOT, baseline: BASELINE, oldRoot: OLD, flashcards: PLUGIN_SRC && JSON.parse(fs.readFileSync(path.join(PLUGIN_SRC, 'manifest.json'), 'utf8')).version }
  try {
    const want = (k) => !ONLY || ONLY === k
    if (want('defaults') && !NC) await bootDefaults(ROOT)
    if (want('off') && NC !== 'ui-off') {
      const cur = await offHalf(ROOT, 'branch')
      report.off = cur
      judgeOff(cur)
      if (BASELINE) {
        const base = await offHalf(BASELINE, 'baseline')
        report.baseline = base
        compareBaseline(base, cur)
      }
    }
    if (want('on') && !NC) await onHalf(ROOT)
    if (want('ui') && (!NC || NC === 'ui-off')) {
      if (!LB_SRC) throw new Error('找不到本地备份插件源(Forsion-Instrumentality-Project/forsion-plugin-local-backup),或设 LOCAL_BACKUP_PLUGIN')
      const uiOff = NC ? null : await uiHalf(ROOT, false, 'off')
      if (uiOff) { report.uiOff = uiOff; judgeUiOff(uiOff) }
      const uiOn = await uiHalf(ROOT, NC !== 'ui-off', NC ? 'nc' : 'on')
      report.uiOn = uiOn
      judgeUiOn(uiOn, uiOff)
      judgeUiPause(uiOn)
    }
    // 第 6 步:关着那次(TO;--nc=switch-on 时其实写成开,TO 必须红)+ 开着那次(T)
    if (want('tangu') && (!NC || NC === 'switch-on')) {
      await tanguHalf(ROOT, NC === 'switch-on', NC ? 'nc' : 'off')
      if (!NC) await tanguHalf(ROOT, true, 'on')
    }
    // 第 7 步:原插件换版 / 菜单出错 / 账号请求(V / VO,见 upgradeSection)
    if (want('upgrade') && (!NC || NC === 'switch-on' || NC === 'upgrade-noop')) await upgradeSection(ROOT, report)
    // 第 2 期第 3 步:换版前先查 + 「有拓展对不上时先别更新」(走真的商店暂存 → 重启换上那条路,见 preswapSection)
    if ((want('upgrade') || ONLY === 'preswap') && !NC) await preswapSection(ROOT, report)
    // 第 2 期第 4 步:拓展自带的样例(真的样例沙箱、真的换版,见 samplesSection)
    if ((want('upgrade') || ONLY === 'samples') && !NC) await samplesSection(ROOT, report)
    // 第 2 期第 5 步:适配拓展(叠在两个插件上,见 adaptersSection;--nc=adapter-flat 是它的负对照)
    if (want('adapters') && (!NC || NC === 'adapter-flat')) await adaptersSection(ROOT, report)
    if (report.adapters?.exitUnconfirmed) return
    // 第 2 期第 6 步:让 Tangu 适配(假引擎扮 Tangu;真的样例沙箱核副本、真的换上 / 换回,见 rebaseSection)
    if ((!ONLY || ONLY === 'rebase') && !NC) await rebaseSection(ROOT, report)
    // 12-11:引擎晚起时的汇总信补发(应用和假引擎之间放一个先不开门的口子,见 letterSection)
    if ((!ONLY || ONLY === 'letter') && !NC) await letterSection(ROOT, report)
    // 第 3 期 C5:已并入原版(原插件新版的 absorbs × 本机拓展文件夹的 ft1 摘要,见 absorbsSection)
    if ((!ONLY || ONLY === 'absorbs') && !NC) await absorbsSection(ROOT, report)
  } catch (e) {
    console.error('\n跑挂了:', e && e.stack ? e.stack : e)
    check('台架跑完', false, e && e.message)
  } finally {
    report.results = results
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(report, null, 2))
    if (report.adapters?.exitUnconfirmed) process.exit(1)
  }
  // 第 7 步:旧版桌面(第 9 条,--old)两次 —— 配置缺省一次、配置里写上 pluginAddonsEnabled: true 一次;然后单测 + 13 条汇总(见 lib)
  const runOld = async () => {
    for (const [P, on] of [['OLD', false], ['OLDK', true]]) {
      const snap = await offHalf(OLD, P.toLowerCase(), on)
      report[P.toLowerCase()] = snap
      final.judgeOldDesktop(snap, P, { check, fx: { ADDON, ADDON2, OVERLAY_ADDON, PROBE } })
    }
  }
  await final.finish({ report, results, check, OUT, ONLY, NC, BASELINE, OLD, runOld })
}

main()
