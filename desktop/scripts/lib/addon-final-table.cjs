/**
 * 插件拓展第 1 期第 7 步「总检查」:方案第五节 13 条的对照表 + 单测执行 + 旧版(第 9 条)探针 —— 给 addon-smoke.electron.cjs 用。
 * 第 2 期第 7 步总检查(12-11)起:第 2 期第 1–6 步各单列一条 —— 第 16–19 条 = 第 1–4 步(原来夹在第 6 条里),第 14 条 = 第 5 步,第 15 条 = 第 6 步。
 *
 * 冒烟脚本整套跑完(或 --only units / --only old)后交到 finish():
 *   ① --old <拓展进 main 之前的 desktop 目录>:旧版桌面的「关着」那半由冒烟脚本跑(OLD* / OLDK*),这里另起一个子进程
 *      装载旧版引擎的 bundles.ts、旧版手机的 pluginHost.ts(esbuild 现打,环境变量洗干净、TANGU_HOME / HOME 指临时目录)。
 *   ② 单测:desktop 的 vitest(JSON reporter)、tangu-agent 的 vitest(bundles.test.ts)、mobile 的 plugin-host.test.cjs(读 PASS / FAIL 行)。
 *   ③ 汇总:13 条逐条拆成分句,每个分句对到冒烟 id(按名字开头的 id 认)和单测(按文件 + 测试名里的一段字认)。
 *      判定是硬的:分句映射的用例这次一条没匹配到、被跳过、改了名、或者红了 → 这个分句红;DEFERRED / GAP 单列,不算过也不算红。
 *      结尾打印 13 行 + DEFERRED / GAP 清单;整套(不带 --only)时另核用例 id 集合(main 上那 75 条 + 带 --baseline 的 B1–B4 +
 *      带 --old 的旧版那几条 + V_SLOTS 里填了的),缺一条单独报红。
 *
 * 汇总器自己的负对照:--nc=drop-case=<冒烟 id> 或 --nc=drop-case=unit:<测试名里的一段字> 把那几条从结果里拿掉,对应的分句必须变红。
 * 不重跑、只拿上次的 result.json 重新汇总:--from-result <result.json>(可以配 --nc=drop-case=…)。
 *
 * 一条命令跑完 13 条(三份构建都要先 npm run build;旧版 = 拓展进 main 之前的提交,#1037 合并的第一父 55223a705):
 *   npm run check:addons -- --baseline <main 的检出>/desktop --old <旧版检出>/desktop
 * 不带 --old 时第 9 条的旧版那几句「没跑到」= 红(按上面的硬规矩);不带 --baseline 时 B1–B4 那一句记 SKIP。
 * 旧版那几条的负对照:--only old --old <main 的检出>/desktop —— 那份认 pluginAddonsEnabled,OLDK2 / OLDK3 / OLDK5 必须红;
 *   --only old --old <旧版>/desktop --nc=old-plain —— 只跑探针,「拓展包」写成普通插件,OLDE3 / OLDM1 必须红。
 */
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const DESKTOP = path.resolve(__dirname, '../..')
const GENESIS = path.dirname(DESKTOP)

const argOf = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : null }
/** --nc=drop-case=<id> / --nc=drop-case=unit:<字>:只给汇总器的负对照用(冒烟各段照常跑,结果交到汇总之前拿掉)。 */
const DROP = (process.argv.find((a) => a.startsWith('--nc=drop-case=')) || '').slice('--nc=drop-case='.length) || null
const FROM = argOf('from-result')

// ───────────────────────────── 用例 id ─────────────────────────────
const range = (p, a, b) => Array.from({ length: b - a + 1 }, (_, i) => `${p}${a + i}`)
/** main(1569aa6b5)上 check:addons 的 75 条:前五步 62 条 + 第 6 步 13 条(T / TO 是模板拼的,对源码数不到)。 */
const MAIN_IDS = [
  ...range('O', 1, 9), 'SO', 'LO', ...range('N', 1, 11), ...range('C', 1, 5), ...range('L', 1, 6), ...range('S', 1, 13),
  ...range('UO', 1, 3), ...range('U', 1, 13), ...range('T', 1, 8), ...range('TO', 1, 4), 'TO8',
]
const BASELINE_IDS = range('B', 1, 4)
/** 第 7 步旧版那几条:旧版桌面两次(配置缺省 / 配置写了 pluginAddonsEnabled: true)、旧版引擎、现行引擎对照、旧版手机;OLDE2 是 GAP 探针。 */
const OLD_DESKTOP_N = 6
const OLD_IDS = [...range('OLD', 1, OLD_DESKTOP_N), ...range('OLDK', 1, OLD_DESKTOP_N), 'OLDE1', 'OLDE2', 'OLDE3', 'OLDM1']

/**
 * 冒烟 V / VO 段(第 7 步另一包:原插件换版、菜单出错、真鼠标拖动 …,`--only upgrade`)合进来之后在这里填 id。
 * 填之前这一槽红(「待补」),填了按 id 认;合并时照 V 段实际的 id 补,用不上的槽连同表里引用它的那一处一起删。
 */
const V_SLOTS = {
  menuError: ['V13'], // 第 5 条:菜单里拓展加的那一项点了出错 → 错记到拓展头上,连错三次只停它
  rename: ['V2', 'V4', 'V5'], // 第 6 条:原插件换版把命令改名 → 只停挂在它上面的拓展、收件箱一封信;退回旧版自动恢复
  eventDrop: ['V9', 'V10', 'V11', 'V12'], // 第 6 条(体检同一套):原插件换版删掉一个声明过的活动 → 只停这一条;再记一次 / 退回旧版自动复原
  className: ['V6', 'V7', 'V8'], // 第 11 条:原插件改了一个类名 → 只有挂在那里的那一条「没对上」
  extendBase: ['V14'], // 第 13 条:叠在 Extend 上的拓展 → ctx.account 没有 request
  accountDecl: ['V14'], // 第 13 条:manifest 里写了账号声明的拓展 → 照样没有 request
}

/** V / VO 段合进来之后在这里列它跑出来的全部 id(含不对到 13 条的,比如真鼠标拖动排序):整套时核用例集合用,缺一条就红。 */
const UPGRADE_IDS = [...range('V', 1, 32), ...range('VO', 1, 7)] // V15 / V16:第 2 期第 1 步(按版本落盘的两份记录);V17 / V18:第 2 期第 2 步(数据格式变了、换版汇总信);V19–V24 / VO7:第 2 期第 3 步(换版前先查、先别更新);V25–V32:第 2 期第 4 步(拓展自带的样例;V29–V32 为 12-09 补的落点 / 读数据闸 / 异步 setup / 对话框)

/** 第 2 期第 5 步(2026-12-09):适配拓展那一段(`--only adapters`,整套也跑)。整套时核用例集合用。 */
const ADAPTER_IDS = range('AD', 1, 7)

/** 第 2 期第 6 步(2026-12-11):让 Tangu 适配那一段(`--only rebase`,整套也跑)。整套时核用例集合用。 */
const REBASE_IDS = [...range('RB', 1, 14), 'RBO1', 'RBG1', 'RBG2']

/** 12-11:引擎晚起时的汇总信那一段(`--only letter`,整套也跑;LT0 是夹具)。整套时核用例集合用。 */
const LETTER_IDS = range('LT', 0, 3)

/** 第 3 期 C5(2026-12-11):已并入原版那一段(`--only absorbs`,整套也跑;AB0 是夹具,ABE 是英文界面那一遍)。整套时核用例集合用。 */
const ABSORBS_IDS = [...range('AB', 0, 8), ...range('ABE', 1, 3), ...range('ABE', 6, 8)]

/** 冒烟结果的 id:名字开头那一段(O1 / SO / UO1 / TO8 / OLDK3 / V2 …);「台架跑完」这类没有 id。 */
const idOf = (name) => (String(name).match(/^([A-Z]{1,5}\d{0,3})(?=\s)/) || [])[1] || null

// ───────────────────────────── 单测文件 ─────────────────────────────
const UNIT_FILES = {
  addons: ['desktop', 'frontend/src/amadeus/plugins/addons/addons.test.ts'],
  commands: ['desktop', 'frontend/src/amadeus/plugins/addons/commands.test.ts'],
  control: ['desktop', 'frontend/src/amadeus/plugins/addons/control.test.ts'],
  data: ['desktop', 'frontend/src/amadeus/plugins/addons/data.test.ts'],
  view: ['desktop', 'frontend/src/amadeus/plugins/addons/view.test.ts'],
  viewAnchors: ['desktop', 'frontend/src/amadeus/plugins/addons/viewAnchors.test.ts'],
  menu: ['desktop', 'frontend/src/amadeus/plugins/addons/menu.test.ts'],
  gate: ['desktop', 'shared/amadeus/addonGate.test.ts'],
  ipc: ['desktop', 'electron/amadeus/ipc.addons.test.ts'],
  market: ['desktop', 'electron/marketplaceUpgrade.test.ts'],
  // 第 2 期第 1 步(2026-12-08):整体状态的优先级表、按版本落盘的拓展面快照与上次体检
  state: ['desktop', 'frontend/src/amadeus/plugins/addons/state.test.ts'],
  surface: ['desktop', 'frontend/src/amadeus/plugins/addons/surface.test.ts'],
  // 第 2 期第 2 步(2026-12-08):数据格式变了的比对与两份记录、换版汇总信、真 store 上的升级后体检全套
  dataCheck: ['desktop', 'frontend/src/amadeus/plugins/addons/dataCheck.test.ts'],
  summary: ['desktop', 'frontend/src/amadeus/plugins/addons/summary.test.ts'],
  upgrade: ['desktop', 'frontend/src/amadeus/plugins/addons/upgrade.test.ts'],
  // 第 2 期第 3 步(2026-12-09):换版前先查(渲染层)、「先别更新」的落盘与换上(主进程商店更新器)
  preswap: ['desktop', 'frontend/src/amadeus/plugins/addons/preswap.test.ts'],
  marketUpdates: ['desktop', 'electron/marketPluginUpdates.test.ts'],
  marketUpdateFaults: ['desktop', 'electron/marketPluginUpdates.faults.test.ts'],
  // 第 2 期第 4 步(2026-12-09):拓展自带的样例 —— 格式与比对、命令的返回值(共用)、主进程的运行器、样例自己的沙箱槽位、渲染层的先扣着再启用、plugin_sandbox 工具
  samplesShared: ['desktop', 'shared/addonSamples.test.ts'],
  samplesRunner: ['desktop', 'electron/addonSamples.test.ts'],
  sandbox: ['desktop', 'electron/pluginSandbox.test.ts'],
  samples: ['desktop', 'frontend/src/amadeus/plugins/addons/samples.test.ts'],
  sandboxChild: ['desktop', 'electron/sandboxChild.test.ts'],
  sandboxTool: ['agent', 'src/tools/builtin/pluginSandbox.test.ts'],
  // 第 2 期第 5 步(2026-12-09):适配拓展 —— ctx.bases、等它装上、两边各算各的、卸载、读数据的闸、防绕圈;门禁;沙箱窗口
  adapter: ['desktop', 'frontend/src/amadeus/plugins/addons/adapter.test.ts'],
  sandboxAdapter: ['desktop', 'frontend/src/sandbox/sandboxAdapter.test.ts'],
  // 第 7 步总检查补上(12-11):第 5 步在沙箱卡 / 右栏 / 顶条那组单测里加的「状态 addons 两项」(逐个原插件一行、缺一个只说人话)
  sandboxAddonUi: ['desktop', 'frontend/src/sandbox/sandboxAddonUi.test.ts'],
  // 第 2 期第 6 步(2026-12-11):让 Tangu 适配 —— 摘要契约、宿主自己比的那几样、主进程的作业(核对 / 换上 / 换回)、渲染层(入口 / 信 / 记录 / 读数据判定 / 模型够不到换上)
  digest: ['desktop', 'electron/addonDigest.test.ts'],
  rebaseContract: ['agent', 'src/contracts/addonRebase.test.ts'],
  rebase: ['desktop', 'electron/addonRebase.test.ts'],
  rebaseUi: ['desktop', 'frontend/src/amadeus/plugins/addons/rebase.test.ts'],
  sampleStep: ['desktop', 'frontend/src/sandbox/sandboxSampleStep.test.ts'],
  bundles: ['agent', 'src/plugins/bundles.test.ts'],
  mobile: ['mobile', 'scripts/plugin-host.test.cjs'],
  // 第 3 期 C5(2026-12-11):已并入原版 —— 主进程的判定(读 absorbs、算摘要)、渲染层的停 / 恢复 / 信
  absorbsMain: ['desktop', 'electron/addonAbsorbs.test.ts'],
  absorbs: ['desktop', 'frontend/src/amadeus/plugins/addons/absorbs.test.ts'],
}
/** 单测匹配:文件 + describe 里的一段字(d)+ 测试标题里的一段字(t);至少 min 条、条条 passed。 */
const u = (f, t, opts = {}) => ({ f, t, d: opts.d ?? null, min: opts.min ?? 1 })
const ud = (f, d, min) => ({ f, t: null, d, min })

// ───────────────────────────── 13 条对照表 ─────────────────────────────
/** 分句:smoke = 冒烟 id,v = V_SLOTS 的槽,units = 单测;status: 'DEFERRED' / 'GAP' 的不判,只列;when: 'baseline' 只在带 --baseline 时要。 */
const CLAUSES = [
  { n: 1, text: '拓展开、关、出错前后:原插件的 setup 调用次数不变,它开着的标签页还在', parts: [
    { text: '拓展关、开前后:原插件 setup 次数不变,复习台还是原来那个', smoke: ['N2', 'N5', 'N6', 'L5'], units: [u('addons', '检查第 1 条')] },
    { text: '拓展出错(setup 抛错 / 真连错三次被停)前后:同上', smoke: ['S11', 'S12'], units: [u('addons', '检查第 1 条')] },
  ] },
  { n: 2, text: '六个入口各触发一次同一个命令:「前面问一句」取消 / 出错 / 一直不返回,原动作分别跑 0 / 1 / 1 次', parts: [
    { text: '各入口(命令面板 / 快捷键 / 详情页按钮 / Agent / 发布 / 沙箱 / 开发台架)× 取消 / 出错 / 不返回 → 0 / 1 / 1', units: [ud('commands', 'A 检查第 2 条', 7)] },
    { text: '真窗口里命令面板、默认键两个入口都经过挂接(前后各一次、原动作各一次)', smoke: ['C2', 'C3'] },
  ] },
  { n: 3, text: '原动作自己写完文件再报错:文件只写了一次,宿主没有补跑。「后面接一步」出错:调用方拿到的仍是原动作的结果', parts: [
    { text: '原动作写完文件再报错:文件只写一次,宿主不补跑', units: [u('commands', '原动作写完文件再报错')] },
    { text: '「后面接一步」出错:调用方拿到的仍是原动作的结果', units: [u('commands', '后面那一步出错:调用方拿到的仍是原动作的结果')] },
  ] },
  { n: 4, text: '拓展停用后:那条命令的标题、快捷键、行为和装拓展之前逐项相同。还在等某一步时被停掉:迟到的回调作废', parts: [
    { text: '停用后标题、快捷键、行为和装拓展之前逐项相同', smoke: ['C4', 'C5'], units: [u('commands', '标题、默认键、关键词、函数引用、隐藏的那条、派发结果都回到装拓展之前')] },
    { text: '等某一步时被停掉:迟到的回调作废', units: [u('commands', '拓展还在等前面那一步时被停掉'), u('addons', '那次装载没了的迟到回调作废')] },
  ] },
  { n: 5, text: '60 秒内 3 次异步里的错:只停责任拓展;同一插件上别的拓展和原插件照常。原插件自己的错不算到拓展头上', parts: [
    { text: '连错三次只停责任拓展,别的拓展、原插件照常(命令后一步、on() 回调、菜单项三路)', smoke: ['S11', 'S12'], v: ['menuError'],
      units: [u('control', '60 秒内 3 次异步里的错'), u('control', '同步抛错(界面回调那一路)也算')] },
    { text: '原插件自己的错不算到拓展头上', units: [u('control', '原插件自己的错不算到拓展头上')] },
  ] },
  { n: 6, text: '原插件换版本把某个命令改名:只有挂在它上面的拓展暂停;退回旧版后自动恢复。只改了标题的:放行。同名字段换了单位:样例不过,暂停', parts: [
    { text: '命令改名:只停挂在它上面的拓展,退回旧版自动恢复', v: ['rename'], units: [u('control', '原插件换版把命令改名')] },
    { text: '只改了标题的:放行', smoke: ['V3'], units: [u('control', '只改标题的放行')] },
    { text: '(体检同一套,12-05 补)删掉一个声明过的活动:只停这一条;这一版记过 / 退回旧版自动复原', v: ['eventDrop'],
      units: [u('control', '原插件新版删掉一个声明过的活动名'), u('control', '没声明但这一版真记过 → 对上'), u('control', '听原插件没声明的活动名不算没对上')] },
    { text: '同名字段换了单位:样例不过,暂停(第 2 期第 4 步:拓展自带的样例在单独的沙箱里跑,没过 →「已暂停 · 样例没过」、原插件照常、汇总信一类;「仍然启用」按拓展版本 @ 原插件版本落盘)',
      smoke: ['V25'], units: [u('samples', '没过 → 「已暂停 · 样例没过」'), u('samples', '「仍然启用」按「拓展版本 @ 原插件版本」记'), u('samples', '重启后才点「仍然启用」'),
        u('samples', '没放行就退回上次体检那一版'), u('samplesShared', 'contains:对象只比写了的键'), u('samplesRunner', '没过:第一条没过就停'),
        u('state', '样例(第 2 期第 4 步)'), u('summary', '样例(第 2 期第 4 步)')] },
  ] },
  { n: 7, text: '声明读失败 / 原插件关了数据读取 / 钥匙串 / 商店来的拓展 / 本地副本 / 开了同步的 JSON', parts: [
    { text: '声明读失败:拓展包的入口 / 清单读不出来 → 不启用(桌面、引擎)', units: [u('ipc', '③ 开着也拒'), u('ipc', '③b 引擎那一半按顶层文件夹名认'), u('bundles', '清单在却读不出来')] },
    { text: '声明读失败:本机记录(停住 / 体检 / 锚点记账 / 读过的字段)读不出来 = 不知道,不停、不拿空的写回',
      units: [u('control', '读不出来 = 不知道:不停住任何拓展'), u('control', '读不出来的停住记录 = 没停住'), u('control', '记录读不出来 = 不知道:不判没对上'),
        u('view', '记账存在 localStorage;读不出来 = 不知道'), u('data', '本机那份读不出来:这次只记在内存里'),
        // 第 2 期第 1 步:拓展面快照 / 上次体检读不出来 = 不知道(不写、不覆盖、比较返回「不知道」);沙箱里一个字不写进 localStorage
        u('surface', '坏数据'), u('surface', '比不出来'), u('surface', '快照 / 上次体检读不出来'), u('surface', '沙箱'), u('control', '拓展面快照、上次体检几份记录逐项不变'),
        // 第 2 期第 2 步:数据核对的基线 / 确认记录、待写进汇总的换版、发信记号读不出来 = 不知道(不停 / 当没确认;写之前另存原文,另存不成不写)
        u('dataCheck', '字段记录读不出来 / 基线读不出来'), u('dataCheck', '确认记录读不出来 = 没确认过'), u('upgrade', 'upgrades 读不出来'), u('upgrade', '发信记号有一条坏的'),
        // 第 2 期第 3 步:换版前的结论读不出来先另存再写;state.json 里坏掉的新字段当没有,不挡换版
        u('preswap', '落盘的那份读不出来'), u('preswap', '哪一条不对就整份当读不出来'), u('marketUpdates', 'malformed hold fields')] },
    { text: '声明读失败:桌面上拓展 / 原插件的 manifest.json 本身读不出来(权限 / 坏 JSON)→ 不列、不起;停住 / 排序 / 发信 / 见过的活动名几份记录逐字不变',
      units: [u('ipc', '③e 声明读不出来'), u('control', '声明读不出来(检查第 7 条')] },
    { text: '原插件关了数据读取:拓展读它的 JSON 被拒,报错不当空(第 1 期的机制是宿主的封存名单,不是作者开关)',
      units: [u('data', '原插件在封存名单上'), u('data', '读错误 / 坏 JSON → reject')] },
    { text: '拓展读不到原插件钥匙串里的条目', units: [u('data', 'ctx.base 上没有钥匙串')] },
    { text: '(更严的规矩)不是本机做的拓展一律读不到另存的 JSON 和数据文件夹,仍读得到智库里的文件;本机做的读得到',
      smoke: ['L4', 'L6'], units: [u('data', '不是本机做的(手放进插件文件夹的拓展)')] },
    { text: '商店来的拓展取消勾选后读不到 JSON 和数据文件夹', status: 'DEFERRED',
      note: '第 1 期没有安装卡上的勾选;更严的「不是本机做的一律读不到」由上一行(data.test ②「不是本机做的」、冒烟 L4)覆盖' },
    { text: '把商店的包复制成本地副本,仍按商店来的算', units: [u('data', '把商店的包复制成本地副本')] },
    { text: '读一份开了同步的 JSON:没有触发拉取或上传,原文件的哈希不变', smoke: ['L6'], units: [u('data', 'data.read 只走本机读口')] },
  ] },
  { n: 8, text: '拿演示场景实跑一遍:两张真卡导出到 Anki,正反面一致;复习完成记一笔,中途关页记零笔', parts: [
    { text: '两张真卡导出到 Anki,正反面一致', smoke: ['T7'] },
    { text: '复习完成记一笔,中途关页记零笔', smoke: ['T5', 'T6'] },
  ] },
  { n: 9, text: '旧版桌面、手机、引擎各装一次拓展包:都没有执行它的代码', parts: [
    { text: '新桌面开关关着:拓展包列成不兼容、代码一行没读没跑(装载、命令、界面、Tangu 写的三段各一次)', smoke: ['O2', 'O3', 'O9', 'UO1', 'TO1'],
      units: [u('gate', '① 默认拒'), u('gate', '② extends 配 apiVersion 1'), u('ipc', '① 开关关着'), u('ipc', '④b 开关关着'), u('ipc', '③c Unit')] },
    { text: '新桌面开关关着:和 main(拓展进 main 之后、这一步之前)逐项相同', smoke: BASELINE_IDS, when: 'baseline' },
    { text: '旧版桌面(拓展进 main 之前):拓展包列成不兼容、代码没读没跑,闪卡照常,主窗口没有报错', smoke: range('OLD', 1, OLD_DESKTOP_N) },
    { text: '旧版桌面配置里写上 pluginAddonsEnabled: true(旧版不认这个键):结论一样', smoke: range('OLDK', 1, OLD_DESKTOP_N) },
    { text: '手机(现行):拓展包一律拒收、代码不读;商店拒装且在动磁盘之前', units: [u('mobile', '手机一律拒收'), u('mobile', '插件拓展(extends)→ 拒装')] },
    { text: '旧版手机(拓展进 main 之前的插件宿主):拓展包列成不兼容、代码不读', smoke: ['OLDM1'] },
    { text: '引擎(现行):带 extends 的包一律不装(带引擎那一半的也不装);商店拒收带引擎那一半的拓展包', smoke: ['OLDE3'],
      units: [u('bundles', '引擎一律不装'), u('market', 'refuses a plugin add-on that carries engine content')] },
    { text: '旧版引擎:只有 main.js 的拓展包 → 不装任何引擎插件 / 技能 / agent', smoke: ['OLDE1'] },
    { text: '旧版引擎遇到带引擎那一半(skills/ 等)的拓展包会装', status: 'GAP', probe: 'OLDE2',
      note: '已发布的旧引擎改不了;新桌面(ipc ③)和商店(marketplaceUpgrade)都拒装这种包,只有手放进插件文件夹才出现' },
  ] },
  { n: 10, text: '原插件把视图整块重画 20 次:锚点上的按钮始终恰好一个;重新挂的次数等于重画的次数,没有循环。停用后视图里没有拓展留下的节点和监听', parts: [
    { text: '整块重画 ≥20 次:按钮始终恰好一个', smoke: ['U1', 'U2', 'U4'], units: [ud('view', '检查第 10 条', 4), ud('viewAnchors', '重画后重新挂,恰好一个', 7)] },
    { text: '重新挂的次数 = 重画次数,没有循环', smoke: ['U3'], units: [u('viewAnchors', '宿主每次重画只放回一次'), u('viewAnchors', '合成一次回调、一轮处理、一个节点')] },
    { text: '停用拓展后视图里没有拓展的节点和监听', smoke: ['U12', 'U13'], units: [u('view', '停用后摘干净'), ud('viewAnchors', '撤销摘干净', 2)] },
  ] },
  { n: 11, text: '原插件改了一个类名:只有挂在那个锚点上的那一条标「没对上」。要点进去才出现的位置没出现:记「还没出现」,不停', parts: [
    { text: '改了一个类名:只有那一条「没对上」,同一拓展别的几条、别的拓展、原插件照常(同一拓展别的几条照常只在那条标了 optional 时成立;必需的那条没对上整个拓展暂停,第 5 步的约定,V7 两种都钉了)', v: ['className'],
      units: [u('view', '按打开次数:连着 3 次打开没见到才算'), u('viewAnchors', '「没对上」按打开次数算')] },
    { text: '要点进去才出现的位置:记「还没出现」,不停(换版后不到 3 次打开;3 次都没翻面会判没对上,见第 4 步「按打开次数」)', smoke: ['V6'], units: [u('viewAnchors', '翻面才出现的评分区'), u('view', '视图没开着时登记照样成立(还没出现)')] },
  ] },
  { n: 12, text: '切换界面语言后:按文字认的菜单项要么仍然加在对的菜单上,要么不加,不会加到别的菜单上', parts: [
    { text: '切语言后仍加在对的菜单上或不加,不串到别的菜单', smoke: ['U9', 'U10'], units: [ud('menu', '检查第 12 条', 2)] },
  ] },
  { n: 13, text: '没声明账号请求的拓展:ctx 里没有 account.request;声明了但用户没点头的也没有。叠在 Extend 上的拓展同样', parts: [
    { text: '没声明账号请求:ctx.account 上没有 request,ctx.base 上也没有', smoke: ['N3'], units: [u('addons', '检查第 13 条'), u('data', 'ctx.base 上没有钥匙串、没有账号请求')] },
    { text: '声明了但用户没点头的也没有(第 1 期没有声明 / 点头机制:拓展一律没有 request,比这条更严)', v: ['accountDecl'], units: [u('addons', '检查第 13 条')] },
    { text: '叠在 Extend 上的拓展同样', v: ['extendBase'], units: [u('addons', '检查第 13 条')] },
  ] },
  // 第 2 期第 5 步(2026-12-09)不在方案第五节那 13 条里,单列一条
  { n: 14, text: '(第 2 期第 5 步)适配拓展:叠在两个插件上,两边各算各的', parts: [
    { text: '两边都装:两个都装着、都开着才跑;ctx.bases 两份、ctx.base 报错点名 ctx.bases;两边的挂接都接得上;清单里写三个及以上 / 适配拓展写 manifest overlay 拒收',
      smoke: ['AD1'], units: [u('adapter', '两边各一份门面'), u('adapter', 'ctx.bases[包名] 就是 ctx.base'), u('adapter', '一项写包名、一项写那份安装的 market-<UUID> → 拒载'), u('gate', '两项的数组(适配拓展,12-09 起收)'), u('gate', '适配拓展写 manifest overlay')] },
    { text: '少一边:「等〈那个插件的名字〉装上」,不跑、不算出错、不进出错计数、不发信;装上就照常起来;优先级表里排在 base-missing 之后、base-off 之前',
      smoke: ['AD2'], units: [u('adapter', '等它装上'), ud('state', '① 优先级表', 100)] },
    { text: '卸一边:适配拓展留着、变成等它装上(确认框写明);两个都卸了才跟着进回收站;另一边认不准(别名有歧义)时宁可留着;开发副本永远留着', smoke: ['AD3'], units: [u('adapter', '另一个还装着 → 留着'), u('adapter', '另一边认不准')] },
    { text: '一边升级只查一边:只停挂在换了版那边的挂接,另一边照跑,整体「部分在跑」;体检 / 基线 / 汇总按 <拓展>~<原插件> 分开记,汇总信不重复数;单原插件的 key 不变',
      smoke: ['AD4'], units: [u('adapter', '闪卡删了它接着的命令')] },
    { text: '两边详情页都列出:「和〈另一个〉一起用」,一个开关;任一边「只跑原版」整个停并写明是哪一边', smoke: ['AD5'], units: [u('adapter', '任一边开着 → 整个停')] },
    { text: '样例带两个原插件:按「拓展版本 @ 两个原插件版本」记,任何一边换版都重跑;样例沙箱和开发沙箱都把两个原插件拷进去',
      smoke: ['AD6'], units: [ud('samplesRunner', '样例运行器 · 适配拓展', 6), ud('sandbox', '适配拓展', 6), ud('sandboxAdapter', '沙箱窗口:适配拓展', 3), u('sandboxTool', 'adapter add-ons (12-09)'),
        ud('sandboxAddonUi', '适配拓展(状态 addons 两项)', 5)] },
    { text: '读数据的闸按原插件分别判(样例沙箱里按 baseDataBy 那一项,只认自有属性),不把两边绑在一起', units: [u('adapter', '按 baseDataBy 的那一项'), u('adapter', '只认自有的 baseData / baseDataBy')] },
    { text: '防绕圈:事件带 cause;自己引起的不报回给自己(同步帧 + 投给它的信号回调没落定 / 结束后 300 毫秒,命令前后 / 界面 / 菜单只压帧);链上满 4 个不再投;两边轮流紧挨着连着换边 8 次先压住(同一边连着 4 次以上从头数)、只有换边的事续上、静 1.5 秒恢复;单原插件的拓展照收',
      smoke: ['AD1', 'AD7'], units: [ud('adapter', '⑦ 防绕圈', 10)] },
  ] },
  // 第 2 期第 6 步(2026-12-11):让 Tangu 适配(代码里叫 rebase),单列一条
  { n: 15, text: '(第 2 期第 6 步)让 Tangu 适配:Tangu 改副本,宿主自己核、出卡;只有用户点「换上」才换,换不好自动换回', parts: [
    { text: '入口:没对上 / 数据格式变了 / 样例没过 / 适配拓展一边必需的没对上才有按钮,和「仍然启用」同一层;同一个拓展一次一个作业;开关关着什么都没有',
      smoke: ['RB1', 'RBO1'], units: [ud('rebaseUi', '① 按钮什么时候出', 3), u('rebase', '同一个拓展同一时间只有一个作业')] },
    { text: '后台会话:同「文档任务」建、加进列表不切过去;宿主写的是英文,作者写的更新说明 / 原文围在 <material-…> 里当材料;审批档沿用用户的缺省、但最多到「替我批准」(完全放行 / 自定义降下来,副本外的写都要批)',
      smoke: ['RB2'], units: [ud('rebaseContract', 'buildAddonRebasePrompt', 2), u('rebaseUi', '后台会话的审批档最多到')] },
    { text: '被查的人不能改检查:身份(id / version / extends / 最低版本只升)、引擎那一半、变内容拓展、拓展闸、挂接在沙箱里逐条核、样例先用装着那份的(命令改名才用副本的并数改了几条)、作弊改期望不算数;副本在核对途中被改 = 不算',
      smoke: ['RB8', 'RB12', 'RB3'], units: [ud('rebase', 'verify:宿主自己核', 12), u('rebase', '核对排队时副本又被改了'), ud('rebaseContract', 'addonRebaseIdentity', 3), u('rebaseUi', '最低版本的读法和载入器一字不差'), u('sampleStep', 'setup 里改 window.__forsionSandbox', { d: '插件改不了' }), u('sampleStep', '上限内没落定', { d: '宿主核对' })] },
    { text: '宿主自己比出来的写在卡面上、标题跟着变:少了 / 改成可有可无 / 新加的 / 跟到新位置 / 清单多要的 / 样例改了 N 条;装着那份清单不知道就照实说对不了数',
      smoke: ['RB3'], units: [ud('rebaseContract', 'compareAddonRebase', 7), u('rebaseUi', '少了几处写进标题'), u('rebase', '删一条挂接')] },
    { text: '换上:点的那一刻再核(装着的那份、原插件、副本的摘要,身份和闸);留底不在 .plugin-versions、每个拓展留最近 2 次;整目录同盘 rename / 开发副本逐文件(大小写改名不丢);做到一半进程没了下次收拾回来;「核过了」不跨重启',
      smoke: ['RB4', 'RB6', 'RB13'], units: [ud('rebase', 'swap / restore', 9), u('rebase', '换上做到一半进程没了'), u('rebase', '只改了大小写的文件名'), u('rebase', '文件 assets 换成文件夹'), u('rebase', '只改了大小写的文件夹名'), u('rebase', '收拾前先核落点'), u('rebase', '收拾时要挪回去的那份残了'), u('rebase', '重启前核过的')] },
    { text: '换上后在主窗再体检,没过自动换回并说;「退回适配前」只在当前还是换上的那份时换(商店新版盖上来就不动),留底残了不拿它盖;本机记录(熔断 / 样例 / 数据确认)换上前存原文、换回写回,只写这个拓展的 key',
      smoke: ['RB5', 'RB7'], units: [u('rebase', '留底残了'), u('rebase', '记录原文只收这个拓展的'), ud('rebaseUi', '④ 换上 / 换回时的本机记录', 1)] },
    { text: '三种来源(本机做的 / 手动装的 / 商店来的)都换得上;商店来的文件夹名、包 id 不变,记下原商店版本和包摘要(addonStoreOrigin),「本机适配过」按摘要自愈;读原插件数据的判定换上前后一致(给 / 不给 / 没表态三档)',
      units: [u('rebase', '商店来的'), u('rebase', '开发副本:逐文件换'), u('rebase', '手动装的'), ud('rebaseUi', '④b 商店来的拓展', 2), ud('digest', '商店解压出来的文件夹', 1), ud('digest', 'ft1 对着文件夹算', 4)] },
    { text: '模型够不到「换上」:不是工具、不是命令、不在 ctx 里;渲染层只有收件箱卡调它;主进程只收主窗;设置窗交给主窗的请求里没有「换上」',
      units: [ud('rebaseUi', '⑤ 模型够不到「换上」', 4), u('rebaseUi', '没有「换上」这一种')] },
    { text: '每个作业都以卡收尾:适配好了 / 没适配成(做不到 / 核不过 / 出错 / 超时)/ 等你处理 / 被打断了 / 作废(装着的那份或原插件中途被动过,不自动还原);英文界面里信、卡、按钮都是英文',
      smoke: ['RB3', 'RB8', 'RB9', 'RB10', 'RB11'], units: [u('rebaseUi', '每种结局一种信'), u('rebaseUi', '没适配成:写原因'), u('rebase', '适配期间装着的那份 / 原插件被动过')] },
    { text: '本机适配过的商店拓展点「重新安装」(同版本)会半新半旧:商店的同版本重装原地覆盖、不删多余文件(所有插件都这样,老问题,这一步不修);等第 3 期 C5 合进来按摘要认',
      status: 'GAP', note: '已知缺口(协调者 12-09 定):同版本重装不删多余文件是所有插件的老问题;C5 合并前本机适配过的拓展点重新安装会半新半旧' },
    { text: '(第 2 期第 7 步补)换上后的再体检等拓展和它叠着的、开着的原插件这一趟 setup 都落定才判过(原插件 async setup 没落定时命令还没登记,不再先判过);没过的那几种照旧当场判;一直没落定写明是谁没起来完',
      units: [ud('rebaseUi', '⑦ 换上后的再体检等拓展和原插件的 setup 都落定才判过', 9)] },
    { text: '(第 2 期第 7 步补)结局信发不出去:第一次弹一句,之后按 1 / 2 / 4 / 8 分钟再试、不到点不试,第 5 次还不成记成说过(不带信的 id);发出去了清零,换一种结局重新算',
      units: [ud('rebaseUi', '⑧ 信发不出去', 2)] },
    { text: '(12-11 走查补)卡上「Tangu：」那句:句末行内代码的收尾反引号不削掉;中文句子里的英文 hook 换成「挂接」(行内代码里的不动),英文照旧',
      smoke: ['RB14'], units: [u('rebaseContract', '句末的行内代码保留收尾反引号'), ud('rebaseUi', '⑨ 卡上「Tangu：」那句', 1)] },
  ] },
  // 第 2 期第 1–4 步(第 7 步总检查 12-11 从第 6 条里拆出来单列;第 6 条只留方案第五节那几句,第 2 期第 4 步补上的「同名字段换了单位」仍在第 6 条)
  { n: 16, text: '(第 2 期第 1 步)地基:拓展的整体状态算成一处;原插件的「拓展面」按版本落盘', parts: [
    { text: '(第 2 期第 1 步)拓展的整体状态按一张优先级表算成一处:逐对钉住先后;设置页那一行 / 提示 / 卡上的标签和第 1 期逐项相同;换版后每个拓展「上次体检」记下原插件版本和整体状态(只主窗)',
      smoke: ['V16'], units: [ud('state', '① 优先级表', 100), u('state', '那一行、提示、卡上的标签都和原来一样'), u('surface', '非主窗'), u('surface', '换版:两版各一份'),
        // 评审返修:上次体检只记真在跑时的样子(熔断立了还没拆、拓展自己还没落定 / 加载失败都不写);开发副本的拓展不盖安装版那份;外面改了下次重记
        u('surface', '熔断立了、还没拆掉'), u('surface', '拓展自己的 async setup'), u('surface', '开发副本的拓展遮住'), u('surface', '上次体检被外面改了')] },
    { text: '(第 2 期第 1 步)原插件的「拓展面」按版本落盘(只记名字):换版后两版都在、比得出改名;同一版只增不减;退回旧版挪到最新;最多 3 版;开发副本不记',
      smoke: ['V15'], units: [u('surface', '同一版本取并集'), u('surface', '每个原插件留 3 个版本'), u('surface', '两版都记过'), u('surface', '运行中才登记的命令并进同一版'),
        u('surface', '落定之后才记'), u('surface', '开发副本的原插件'), u('surface', '快照被外面改了'), u('surface', '证据(见过的活动名)读不出来'),
        u('surface', '原插件登记了坏视图')] },
  ] },
  { n: 17, text: '(第 2 期第 2 步)升级后体检全套:可有可无的挂接、数据格式变了、换版后一封汇总信', parts: [
    { text: '(第 2 期第 2 步)可有可无的挂接(代码 / 清单两扇门)没了 → 少一处、不停整个拓展;原插件清单读不出来 → 读不到(真窗口:V7 可有可无的那条只标「1 处没对上」)',
      smoke: ['V7'],
      units: [u('upgrade', '可有可无的挂接没了'), u('upgrade', '原插件清单读不出来'), u('commands', 'sanitizeAddonOverlay')] },
    { text: '(第 2 期第 2 步)原插件换版后拓展读过的字段没了 / 类型变了:只停它读 JSON(data-changed,不当空),别的挂接照跑;「仍然启用」按拓展 + 原插件版本落盘;退回放行过的那一版自动放开;只认正面证据',
      smoke: ['V17'], units: [u('dataCheck', '没了:父对象还在'), u('dataCheck', '类型变了:字段还在'), u('dataCheck', '父对象没了:只算父那一条'), u('dataCheck', '路径经过空数组'),
        u('dataCheck', '版本没变不判'), u('dataCheck', '仍拿 1.0 读过的字段比'), u('dataCheck', '「仍然启用」:按「拓展 + 原插件版本」落盘'), u('dataCheck', '退回放行过的那一版'),
        u('dataCheck', '这一版判过「变了」、没确认'), u('dataCheck', '推基线时带上没比到的证据'),
        u('upgrade', '换版后读过的字段没了'), u('upgrade', '退回放行过的那一版 → 自动放开'), u('upgrade', '熔断停住的退回旧版照样停着'), u('upgrade', 'setup 里就读数据'), u('upgrade', '探出「不知道」')] },
    { text: '(第 2 期第 2 步)换版后一封汇总信:每次启动最多一封、只主窗、跨原插件合一封,等落定和数据探测;按 4.5 分类带名字;汇总说过的不再单发;发不出去下次启动再发',
      smoke: ['V4', 'V18'], units: [ud('summary', '换版汇总信', 6), u('upgrade', '两个原插件在同一次启动里都换了版'), u('upgrade', '等 async setup 落定才写'),
        u('upgrade', '等数据核对的探测回来才写'), u('upgrade', '整次运行都发不出去'), u('upgrade', '换版写不进 upgrades'), u('upgrade', '换版走第 1 期按原插件的那封')] },
    // 12-11 走查:启动那一下托管引擎还没起来,汇总信被拒后这次运行不再试、下次启动又一样,信永远不来(真窗口 LT 那段在应用和假引擎之间放一个先不开门的口子)
    { text: '(12-11)引擎晚起时信发不出去:同一次运行里按退避补发、引擎连上立刻补;同一批只发一封、发成功才清待发、补发期间第 1 期那封不抢先;读不出待发 = 不知道;开关关着不订阅不发',
      smoke: ['LT1', 'LT2', 'LT3'], units: [u('upgrade', '发不出去(引擎还没起来)'), u('upgrade', '补发等过了 20 秒的让位上限'), u('upgrade', '补发时待发读不出来'),
        u('upgrade', '引擎连上的那一刻'), u('control', '收件箱信发失败(引擎晚起')] },
  ] },
  { n: 18, text: '(第 2 期第 3 步)换版前先查,和按插件的「有拓展对不上时先别更新」', parts: [
    { text: '(第 2 期第 3 步)换版前先查:商店暂存了新版、还没换上时只按清单判(听的活动没了 / 门禁过不了 / 退回低于 minVersion),其余「换上后才知道」;只有会停时才发信、同一暂存版本一封;换上后只有汇总信',
      smoke: ['V19', 'V20', 'V24'], units: [ud('preswap', '① 核对规则', 7), u('preswap', '同一个暂存版本的同一结论只发一次'), u('preswap', '没有任何会停的'), u('preswap', '暂存包的清单读不到'),
        u('preswap', '这一轮没落定'), u('preswap', '暂存了更新的版本'), u('preswap', '换上了'), u('preswap', '暂存包这次读不到'), u('preswap', '设置页那行提示'),
        u('marketUpdates', 'stagedPlugin reads only the package staged'), u('marketUpdates', 'stagedPlugin reports the app gate')] },
    { text: '(第 2 期第 3 步)按插件「有拓展对不上时先别更新」(缺省关):开着且有会停 → 记进 state.json、下次启动不换上,只认记下的那一版;不再有会停自动放行、「不知道」不放;「仍然更新」;退回不挡;插件拓展关着时什么都不挡',
      smoke: ['V21', 'V22', 'V23', 'VO7'], units: [u('preswap', '「先别更新」开着'), u('preswap', '「不知道」不放'), u('preswap', '点过「仍然更新」'), u('preswap', '关掉(主进程同时放掉)再打开'),
        u('marketUpdates', 'a recorded hold keeps exactly that staged version staged'), u('marketUpdates', 'a hold is ignored when the switch was turned off'),
        u('marketUpdates', 'a hold never applies with a paused store source'), u('marketUpdates', 'staging a newer version voids the hold'), u('marketUpdates', 'malformed hold fields'),
        u('marketUpdates', 'with the "Plugin add-ons" switch off'), u('marketUpdates', 'the switch survives uninstall and restore')] },
  ] },
  { n: 19, text: '(第 2 期第 4 步)拓展自带的样例:什么时候跑、跑不起来不算没过、自己的沙箱槽位、读数据的闸、异步 setup、对话框', parts: [
    { text: '(第 2 期第 4 步)什么时候跑:原插件或拓展换了版才跑、新装的不跑、过了的那一对重启不再跑、只主窗发起;先扣着再启用;汇总信等样例跑完(超过 20 秒照样等)',
      smoke: ['V26'], units: [u('samples', '原插件换版 → 先扣着'), u('samples', '不管的:没带样例'), u('samples', '别的窗口:照样扣着'), u('samples', '等到第 1 期的 20 秒上限之后'),
        u('samples', '只有拓展换了版'), ud('samplesShared', '样例格式', 3), ud('samplesShared', '逐条跑', 3)] },
    { text: '(第 2 期第 4 步)跑不起来(沙箱没起来 / 原插件是开发副本 / 超时 / 样例读不了)不算没过:照常启用、标「没法自动检查」、写开发日志;读失败 = 不知道',
      smoke: ['V27'], units: [u('samples', '跑不起来 → 照常启用'), u('samples', '结果读不出来 → 当没跑过'), u('samples', '放行记录读不出来'),
        u('samplesRunner', '跑不起来的几种'), u('samplesRunner', '某一步抛错 / 没这条命令 = 没过'), u('samplesRunner', '请求对不上磁盘')] },
    { text: '(第 2 期第 4 步)样例自己的沙箱槽位:排队、整轮超时、不截图、跑完清空;不顶掉开发沙箱也不被它顶掉;命令带回返回值(纯数据、有上限);plugin_sandbox 的 samples 动作逐条报',
      smoke: ['V28'], units: [ud('sandbox', '拓展样例', 7), u('samplesRunner', '排队一个个跑'), ud('samplesShared', '命令的返回值', 2),
        u('sandboxTool', 'command 跑完带回返回值'), u('sandboxTool', 'samples(12-09)')] },
    { text: '(第 2 期第 4 步补)样例经插件接口写的文件(工作文件夹、库里的笔记、插件数据)都落在样例槽位里,用户那份的智库 / 工作区 / 插件数据不变;样例子进程的宿主文件 IPC 与真实窗口同一套(同一个 preload、同一批处理器)',
      smoke: ['V29'], units: [u('sandbox', '样例自己的槽位(base samples)')] },
    { text: '(第 2 期第 4 步补)样例沙箱里拓展读原插件数据的闸 = 用户那份此刻的结论(主窗带过去),不按开发副本给「本机做的」;没授权的照实读不到',
      smoke: ['V30'], units: [u('data', '宿主自动跑样例的沙箱'), u('sandboxChild', 'samples 段'), u('sandbox', '样例实例起的子进程带 samples 段'), u('samplesRunner', '读原插件数据的闸只能被渲染层收窄')] },
    { text: '(第 2 期第 4 步补)setup 是异步的拓展:等得到照常跑;等不到 = 跑不起来 · 超时、照常启用(经子进程到运行器)',
      smoke: ['V31'], units: [u('sandboxChild', 'command 的回答'), u('sandbox', '经子进程到运行器')] },
    { text: '(第 2 期第 4 步补)样例子进程里的系统对话框、页面 alert / confirm / prompt 与 <input type=file> 当场按「用户取消」答,不等、不显示',
      smoke: ['V32'], units: [u('sandboxChild', '消息框按「用户取消」答')] },
  ] },
  { n: 20, text: '(第 3 期 C5)已并入原版:原插件新版的 absorbs 按摘要认本机那份拓展', parts: [
    { text: '(第 3 期 C5)没改过(摘要相同)→ 宿主停用它(不卸、不删、不拨开关),设置页「已并入原版」+「移除」「仍然启用」,汇总信说一句;再启动一开始就不起来、不再发信',
      smoke: ['AB1', 'AB3', 'AB4', 'ABE1', 'ABE3'], units: [u('absorbs', '相同 → 停用'), u('absorbs', '「仍然启用」'), ud('absorbsMain', 'checkAddonAbsorbed', 4)] },
    { text: '(第 3 期 C5)改过(摘要不同)→ 不动,只提示「原版这一版已经有类似的功能」;算不出来 / 前缀不认识 / 清单读不到 / 问不到 = 不知道:什么都不做',
      smoke: ['AB2', 'ABE2'], units: [u('absorbs', '不同(本机改过)'), u('absorbs', '不知道'), u('absorbs', '这次问不到'), u('absorbsMain', 'unknown')] },
    { text: '(第 3 期 C5)退回不带 absorbs 的旧版自动恢复(只恢复宿主停的,用户自己关的照旧关着);适配拓展任一边声明并入就停、写明是哪一边;汇总信不为同一次换版发两封',
      smoke: ['AB5'], units: [u('absorbs', '退回不带 absorbs'), ud('absorbs', '④ 适配拓展', 1), u('absorbs', '同一次换版不再发一封')] },
  ] },
]

// ───────────────────────────── 单测执行 ─────────────────────────────
function runVitest(cwd, files, outFile) {
  const bin = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs') // 用 node 跑入口:Windows 上 .bin/vitest 是 shell 垫片,不能直接 spawn
  fs.rmSync(outFile, { force: true })
  // Windows 上这些测试会并行操作真实目录、链接和压缩包。限制文件并发，避免文件系统拥堵吃掉用例的超时窗口。
  const workers = process.platform === 'win32' ? ['--maxWorkers=2'] : []
  const r = spawnSync(process.execPath, [bin, 'run', '--no-cache', '--reporter=json', `--outputFile=${outFile}`, ...workers, ...files], { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 64 << 20 })
  fs.writeFileSync(`${outFile}.log`, `${r.stdout || ''}\n${r.stderr || ''}`)
  let json
  try { json = JSON.parse(fs.readFileSync(outFile, 'utf8')) } catch (e) { return { error: `vitest 没写出 JSON(退出码 ${r.status}${r.error ? ' / ' + r.error.message : ''}),见 ${outFile}.log`, tests: [] } }
  const tests = []
  for (const tr of json.testResults || []) {
    const rel = path.relative(cwd, tr.name).split(path.sep).join('/')
    if (!tr.assertionResults?.length && tr.status === 'failed') tests.push({ file: rel, title: '(文件没跑起来)', d: '', status: 'failed', message: String(tr.message || '').slice(0, 300) })
    for (const a of tr.assertionResults || []) tests.push({ file: rel, title: a.title, d: (a.ancestorTitles || []).join(' > '), status: a.status })
  }
  return { tests }
}

function runMobile(cwd, outFile) {
  const r = spawnSync(process.execPath, ['scripts/plugin-host.test.cjs'], { cwd, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 << 20 })
  const text = `${r.stdout || ''}\n${r.stderr || ''}`
  fs.writeFileSync(outFile, text)
  const tests = []
  for (const line of text.split('\n')) {
    const m = line.match(/^(PASS|FAIL) {2}(.+)$/)
    if (m) tests.push({ file: 'scripts/plugin-host.test.cjs', title: m[2], d: '', status: m[1] === 'PASS' ? 'passed' : 'failed' })
  }
  return tests.length ? { tests } : { error: `plugin-host.test.cjs 没有 PASS / FAIL 行(退出码 ${r.status}),见 ${outFile}`, tests }
}

// The summary alone cannot distinguish failed assertions from skips on a remote runner.
// Use the file alias and one-based position in this report, never a title or a local path.
function unitDetails(suite, tests) {
  const names = new Map()
  for (const [name, [group, file]] of Object.entries(UNIT_FILES)) {
    if (group === suite) names.set(file, name)
  }
  if (suite === 'mobile') names.set('scripts/plugin-host.test.cjs', 'pluginHost')
  const ordinals = new Map()
  const lines = []
  for (const { file, status } of tests) {
    const index = (ordinals.get(file) || 0) + 1
    ordinals.set(file, index)
    if (status === 'passed') continue
    const label = ['failed', 'pending', 'skipped', 'todo', 'disabled'].includes(status) ? status : 'unknown'
    lines.push(`UNIT ${suite}/${names.get(file) || 'unknown'} #${index} ${label}`)
  }
  return lines
}

/** 三处单测各跑一次(只跑对照表用得到的文件)。返回 { desktop, agent, mobile },每处 { tests, error? }。 */
function runUnits(outDir, genesis = GENESIS) {
  const bySuite = { desktop: new Set(), agent: new Set() }
  for (const [suite, file] of Object.values(UNIT_FILES)) if (bySuite[suite]) bySuite[suite].add(file)
  console.log('\n── 单测(对照表用到的那几个文件)──')
  const t0 = Date.now()
  const desktop = runVitest(path.join(genesis, 'desktop'), [...bySuite.desktop], path.join(outDir, 'units-desktop.json'))
  const agent = runVitest(path.join(genesis, 'tangu-agent'), [...bySuite.agent], path.join(outDir, 'units-agent.json'))
  const mobile = runMobile(path.join(genesis, 'mobile'), path.join(outDir, 'units-mobile.txt'))
  for (const [k, r] of Object.entries({ desktop, agent, mobile })) {
    const pass = r.tests.filter((x) => x.status === 'passed').length
    console.log(`UNITS ${k}: ${pass}/${r.tests.length} passed${r.error ? '  | ' + r.error : ''}`)
    for (const line of unitDetails(k, r.tests)) console.log(line)
  }
  console.log(`(单测 ${Math.round((Date.now() - t0) / 1000)} 秒)`)
  return { desktop, agent, mobile }
}

// ───────────────────────────── 旧版:桌面判定 + 引擎 / 手机探针 ─────────────────────────────
/** 旧版桌面跑「关着」那半(冒烟脚本的 offHalf 快照)之后的判定。P = 'OLD'(配置缺省)/ 'OLDK'(配置里写了 pluginAddonsEnabled: true)。 */
function judgeOldDesktop(s, P, { check, fx }) {
  const by = (id) => (s.list || []).find((p) => p.id === id)
  const label = P === 'OLDK' ? '旧版桌面 · 配置写了 pluginAddonsEnabled: true' : '旧版桌面'
  const addons = [fx.ADDON, fx.ADDON2, fx.OVERLAY_ADDON].map((id) => [id, by(id)])
  const fc = by('flashcards'), probe = by(fx.PROBE)
  const up0 = s.smoke0?.up || {}, up1 = s.smoke1?.up || {}
  check(`${P}1 ${label}:应用起来、过了首启引导、工作区画出来`, s.onboarded)
  check(`${P}2 ${label}:三个拓展包(两个带代码、一个只有 manifest)都列成不兼容(blocked api)、代码没读;闪卡、探针照常装`,
    addons.every(([, p]) => p && p.blocked === 'api' && !p.hasCode) && fc && !fc.blocked && fc.hasCode && probe && !probe.blocked && probe.hasCode,
    JSON.stringify({ addons: Object.fromEntries(addons.map(([id, p]) => [id, p && [p.blocked, p.hasCode]])), flashcards: fc && [fc.blocked, fc.hasCode] }))
  check(`${P}3 ${label}:闪卡、探针各 setup 一次,拓展的代码一行没跑(没 setup、没接命令、没听事)`,
    up0.flashcards === 1 && up0[fx.PROBE] === 1 && up1.flashcards === 1 && addons.every(([id]) => !up1[id]) && !s.smoke1?.addon && !s.smoke1?.cmd && !s.smoke1?.heard,
    JSON.stringify({ up: up1, addon: s.smoke1?.addon ?? null, cmd: s.smoke1?.cmd ?? null }))
  check(`${P}4 ${label}:闪卡照常 —— 命令面板打开复习台、做完一轮(5 张)写回卡组、活动日志一行;探针的右键菜单弹出、点一项、收起`,
    s.viewOpened && s.rated === 5 && s.wrote && s.reviewLines === 1 && s.menuShown && s.smoke1?.menuRan === 1 && s.menuClosed,
    JSON.stringify({ opened: s.viewOpened, rated: s.rated, wrote: s.wrote, reviewLines: s.reviewLines, menu: [s.menuShown, s.smoke1?.menuRan, s.menuClosed] }))
  const card = (s.cards || []).find((c) => c.id === fx.ADDON)
  check(`${P}5 ${label}:设置 › 插件里拓展那张卡挡下、写着不兼容;闪卡那张开着`,
    card && card.blocked && /不兼容|incompatible/.test(card.text) && (s.cards || []).find((c) => c.id === 'flashcards')?.switch === 'true', card && card.text)
  const pluginErrors = (s.errors || []).filter((e) => /plugin|插件|addon|flashcard|smoke|extends/i.test(e))
  check(`${P}6 ${label}:主窗口没有跟插件有关的报错`, pluginErrors.length === 0, pluginErrors.join(' / ') || `(其余报错 ${(s.errors || []).length} 条)`)
}

const gapProbes = []
function gapProbe(id, text, observed) {
  gapProbes.push({ id, text, observed })
  console.log(`GAP   ${id} ${text}  | ${String(observed).slice(0, 300)}`)
}

/**
 * 旧版引擎 / 旧版手机:子进程里用 esbuild 现打旧版的 bundles.ts、pluginHost.ts 再求值。子进程的环境变量洗过
 * (去掉 TANGU_* / FORSION_*,HOME 与 TANGU_HOME 指临时目录),动手前核对引擎的共享域确实落在临时目录里 ——
 * seedBundleAgents 会往 agents 目录里写。同一套也拿现行的 bundles.ts 跑一次做对照(OLDE3)。
 */
function probeOldModules({ oldGenesis, check, outDir, plain = false }) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-old-')))
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TANGU_|FORSION_)/.test(k)))
  Object.assign(env, { HOME: tmp, USERPROFILE: tmp, TANGU_HOME: path.join(tmp, 'unused', 'tangu') })
  const r = spawnSync(process.execPath, [__filename, '--probe-old', JSON.stringify({ oldGenesis, curGenesis: GENESIS, tmp, plain })], { env, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 << 20 })
  fs.writeFileSync(path.join(outDir, 'old-probe.log'), `${r.stdout || ''}\n${r.stderr || ''}`)
  let res = null
  try { res = JSON.parse((r.stdout || '').trim().split('\n').pop()) } catch { /* 下面报红 */ }
  fs.rmSync(tmp, { recursive: true, force: true })
  if (!res || res.error) {
    const why = res?.error || `子进程没给结果(退出码 ${r.status}),见 ${path.join(outDir, 'old-probe.log')}`
    for (const id of ['OLDE1', 'OLDE3', 'OLDM1']) check(`${id} 旧版引擎 / 手机探针跑完`, false, why)
    return null
  }
  const empty = (x) => x && !x.engine.length && !x.skills.length && !x.agents.length
  const brief = (x) => x && { dirs: x.dirs, engine: x.engine.length, skills: x.skills.length, agents: x.agents }
  check('OLDE1 旧版引擎(拓展进 main 之前的 bundles.ts):只有 main.js 的拓展包 → 不装任何引擎插件 / 技能 / agent(扫包时会列到这个目录,但里面没有可装的)',
    empty(res.old.mainOnly), JSON.stringify(brief(res.old.mainOnly)))
  const eh = res.old.engineHalf
  gapProbe('OLDE2', '旧版引擎遇到手放进插件文件夹、带引擎那一半(skills/ tangu-plugins/ agents/)的拓展包(已知缺口,不算红)',
    eh ? `旧引擎装了:引擎插件根 ${eh.engine.length}、技能根 ${eh.skills.length}、播种 agent ${JSON.stringify(eh.agents)}${empty(eh) ? '(这次什么都没装,和预期不同)' : ''}` : '没跑到')
  check('OLDE3 现行引擎(对照):同样两个包(只有 main.js 的、带引擎那一半的)扫包时都跳过,引擎插件 / 技能 / agent 都不出来',
    empty(res.cur.mainOnly) && empty(res.cur.engineHalf) && !res.cur.mainOnly.dirs.some((d) => d.startsWith('addon')) && !res.cur.engineHalf.dirs.some((d) => d.startsWith('addon')),
    JSON.stringify({ mainOnly: brief(res.cur.mainOnly), engineHalf: brief(res.cur.engineHalf) }))
  const m = res.mobileOld || []
  const ad = m.find((p) => p.id === 'addon'), base = m.find((p) => p.id === 'base')
  check('OLDM1 旧版手机(拓展进 main 之前的 pluginHost.listPlugins):拓展包列成不兼容(blocked api)、代码没读;原插件照常发代码',
    ad && ad.blocked === 'api' && ad.code === '' && base && !base.blocked && base.code === 'base-code', JSON.stringify(m))
  return res
}

async function probeOldChild({ oldGenesis, curGenesis, tmp, plain }) {
  // plain(负对照 --nc=old-plain):「拓展包」写成普通插件(apiVersion 1、没有 extends)—— 引擎、手机都该照装,OLDE3 / OLDM1 必须红
  const addonManifest = plain ? { id: 'addon', name: 'Addon', version: '0.1.0', apiVersion: 1, main: 'main.js' }
    : { id: 'addon', name: 'Addon', version: '0.1.0', apiVersion: 2, main: 'main.js', extends: { id: 'base' } }
  const { build } = require('esbuild')
  const load = async (entries, resolveDir) => {
    const out = (await build({
      stdin: { contents: entries.map((e) => `export * from ${JSON.stringify(e)}`).join('\n'), resolveDir, loader: 'ts' },
      bundle: true, write: false, logLevel: 'silent', platform: 'node', format: 'cjs',
      // 技能自愈那一路(动态 import localSkills)不打进来:这里只看装没装,它失败时 seedBundleAgents 自己退化成只播人格
      plugins: [{ name: 'no-local-skills', setup(b) { b.onResolve({ filter: /localSkills(\.js)?$/ }, () => ({ path: 'forsion-addon-probe:no-local-skills', external: true })) } }],
    })).outputFiles[0].text
    const mod = { exports: {} }
    const req = (id) => { if (id.startsWith('.')) throw new Error(`not bundled: ${id}`); return require(id) }
    new Function('module', 'exports', 'require', out)(mod, mod.exports, req)
    return mod.exports
  }
  const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o)) }
  const engine = async (genesis, key) => {
    const src = path.join(genesis, 'tangu-agent', 'src')
    const mod = await load([path.join(src, 'plugins', 'bundles.ts'), path.join(src, 'core', 'tanguHome.ts')], path.join(genesis, 'tangu-agent'))
    const out = {}
    for (const scenario of ['mainOnly', 'engineHalf']) {
      const shared = path.join(tmp, `${key}-${scenario}`, 'shared')
      fs.mkdirSync(path.join(shared, 'tangu'), { recursive: true })
      process.env.TANGU_HOME = path.join(shared, 'tangu')
      const sharedSeen = fs.realpathSync(mod.forsionSharedDir())
      if (!sharedSeen.startsWith(tmp + path.sep)) throw new Error(`共享域不在临时目录里(${sharedSeen}),不往下跑`)
      const plugins = path.join(shared, 'plugins')
      writeJson(path.join(plugins, 'base', 'manifest.json'), { id: 'base', name: 'Base', version: '1.0.0', apiVersion: 1, main: 'main.js' })
      fs.writeFileSync(path.join(plugins, 'base', 'main.js'), 'base-code')
      const addon = path.join(plugins, 'addon')
      writeJson(path.join(addon, 'manifest.json'), addonManifest)
      fs.writeFileSync(path.join(addon, 'main.js'), 'addon-code')
      if (scenario === 'engineHalf') {
        fs.mkdirSync(path.join(addon, 'skills', 'addon-skill'), { recursive: true })
        fs.writeFileSync(path.join(addon, 'skills', 'addon-skill', 'SKILL.md'), '---\nname: addon-skill\ndescription: probe\n---\n')
        writeJson(path.join(addon, 'tangu-plugins', 'addon-engine', 'tangu-plugin.json'), { id: 'addon-engine', name: 'x', version: '1.0.0', apiVersion: 1, entry: 'dist/index.js' })
        fs.mkdirSync(path.join(addon, 'agents', 'addon-agent'), { recursive: true })
        fs.writeFileSync(path.join(addon, 'agents', 'addon-agent', 'config.toml'), 'name = "addon-agent"\n')
      }
      const rel = (list) => list.map((p) => path.relative(plugins, p))
      out[scenario] = { dirs: rel(mod.bundleDirs()), engine: rel(mod.bundleEnginePluginRoots()), skills: rel(mod.bundleSkillRoots()), agents: await mod.seedBundleAgents() }
    }
    return out
  }
  const res = { old: await engine(oldGenesis, 'old'), cur: await engine(curGenesis, 'cur') }
  // 旧版手机:插件宿主的 listPlugins(内存文件系统,同 mobile/scripts/plugin-host.test.cjs 的替身)
  const files = new Map()
  const enc = (s) => new TextEncoder().encode(s)
  const memFs = {
    async readBytes(p) { if (!files.has(p)) throw new Error(`File does not exist: ${p}`); return files.get(p) },
    async writeBytes(p, b) { files.set(p, new Uint8Array(b)) },
    async list(dir) {
      const out = new Map()
      for (const k of files.keys()) if (k.startsWith(`${dir}/`)) { const [h, ...t] = k.slice(dir.length + 1).split('/'); out.set(h, t.length ? 'directory' : 'file') }
      if (!out.size) throw new Error('Folder does not exist.')
      return [...out].map(([name, type]) => ({ name, type }))
    },
    async stat(p) { if (files.has(p)) return { type: 'file', size: files.get(p).length }; for (const k of files.keys()) if (k.startsWith(`${p}/`)) return { type: 'directory', size: 0 }; return null },
    async removeDir(p) { for (const k of [...files.keys()]) if (k.startsWith(`${p}/`)) files.delete(k) },
    async rename(from, to) {
      const keys = [...files.keys()]
      if (keys.some((k) => k.startsWith(`${to}/`))) throw new Error(`Destination directory exists: ${to}`)
      for (const k of keys.filter((x) => x.startsWith(`${from}/`))) { files.set(`${to}/${k.slice(from.length + 1)}`, files.get(k)); files.delete(k) }
    },
  }
  files.set('plugins/base/manifest.json', enc(JSON.stringify({ id: 'base', name: 'Base', version: '1.0.0', apiVersion: 1, main: 'main.js' })))
  files.set('plugins/base/main.js', enc('base-code'))
  files.set('plugins/addon/manifest.json', enc(JSON.stringify(addonManifest)))
  files.set('plugins/addon/main.js', enc('addon-code'))
  const mob = await load([path.join(oldGenesis, 'mobile', 'src', 'plugins', 'pluginHost.ts')], path.join(oldGenesis, 'mobile'))
  res.mobileOld = (await mob.createPluginHost(memFs, { appVersion: () => '2.14.0' }).listPlugins()).map((p) => ({ id: p.id, blocked: p.blocked ?? null, code: p.code }))
  return res
}

// ───────────────────────────── 汇总 ─────────────────────────────
/** 对照表逐条判。report:{ results, units, gapProbes, flags: { only, baseline, old } }。 */
function evaluate(report, drop = DROP) {
  let results = report.results || []
  const units = report.units || null
  const flags = report.flags || {}
  const dropUnit = drop && drop.startsWith('unit:') ? drop.slice(5) : null
  const dropId = drop && !dropUnit ? drop : null
  if (dropId) results = results.filter((r) => idOf(r.name) !== dropId)
  const byId = new Map()
  for (const r of results) { const id = idOf(r.name); if (id) byId.set(id, [...(byId.get(id) || []), r]) }
  const unitTests = (suite) => {
    const s = units?.[suite]
    if (!s) return { missing: '这次没跑单测' }
    const tests = dropUnit ? s.tests.filter((x) => !x.title.includes(dropUnit)) : s.tests
    return { tests, error: s.error }
  }
  const smokeState = (id) => {
    const rs = byId.get(id)
    if (!rs) return 'missing'
    return rs.every((r) => r.ok) ? 'ok' : 'red'
  }
  const vRan = [...byId.keys()].some((id) => /^VO?\d/.test(id))
  const clauses = CLAUSES.map((c) => {
    const parts = c.parts.map((p, i) => {
      const label = `${c.n}.${i + 1}`
      const covers = []
      if (p.status) {
        const probe = p.probe ? (report.gapProbes || []).find((g) => g.id === p.probe) : null
        return { label, text: p.text, status: p.status, note: p.note, covers: p.probe ? [p.probe] : [], observed: probe ? probe.observed : (p.probe ? '这次没跑到探针' : undefined) }
      }
      if (p.when === 'baseline' && !flags.baseline) return { label, text: p.text, status: 'SKIP', note: '没带 --baseline(最终门禁要带)', covers: p.smoke }
      const bad = []
      for (const id of p.smoke || []) {
        covers.push(id)
        const st = smokeState(id)
        if (st === 'missing') bad.push(`没跑到 ${id}`)
        else if (st === 'red') bad.push(`${id} 红`)
      }
      for (const slot of p.v || []) {
        const ids = V_SLOTS[slot] || []
        if (!ids.length) { bad.push(`V 段待补:V_SLOTS.${slot}${vRan ? '(V 段这次跑了,对照表还没填)' : ''}`); covers.push(`V:${slot}?`); continue }
        for (const id of ids) {
          covers.push(id)
          const st = smokeState(id)
          if (st === 'missing') bad.push(`没跑到 ${id}`)
          else if (st === 'red') bad.push(`${id} 红`)
        }
      }
      for (const m of p.units || []) {
        const [suite, file] = UNIT_FILES[m.f]
        const tag = `${m.f}:${m.t ?? m.d}`
        covers.push(tag)
        const { tests, missing, error } = unitTests(suite)
        if (missing) { bad.push(`${tag} 没跑(${missing})`); continue }
        const hit = tests.filter((x) => x.file === file && (m.t == null || x.title.includes(m.t)) && (m.d == null || x.d.includes(m.d)))
        if (hit.length < m.min) bad.push(`${tag} 只匹配到 ${hit.length} 条(要 ≥${m.min})${error ? ';' + error : ''}`)
        const notPass = hit.filter((x) => x.status !== 'passed')
        if (notPass.length) bad.push(`${tag} ${notPass.map((x) => x.status).join('/')}`)
      }
      return { label, text: p.text, status: bad.length ? 'FAIL' : 'PASS', bad, covers }
    })
    const st = parts.some((p) => p.status === 'FAIL') ? '红'
      : ['过', parts.some((p) => p.status === 'DEFERRED') && '部分 DEFERRED', parts.some((p) => p.status === 'GAP') && '有 GAP', parts.some((p) => p.status === 'SKIP') && '有 SKIP'].filter(Boolean).join('·')
    return { n: c.n, text: c.text, status: st, parts }
  })
  // 用例 id 集合(只在整套时核):main 上的 75 条 + 带 --baseline 的 B1–B4 + 带 --old 的旧版几条 + V_SLOTS 里填了的
  let idCheck = null
  if (!flags.only) {
    const want = [...new Set([...MAIN_IDS, ...(flags.baseline ? BASELINE_IDS : []), ...(flags.old ? OLD_IDS : []), ...UPGRADE_IDS, ...ADAPTER_IDS, ...REBASE_IDS, ...LETTER_IDS, ...ABSORBS_IDS, ...Object.values(V_SLOTS).flat()])]
    const ran = new Set([...byId.keys(), ...(report.gapProbes || []).map((g) => g.id)])
    idCheck = { want: want.length, missing: want.filter((id) => !ran.has(id)), extra: [...ran].filter((id) => !want.includes(id)) }
  }
  return { clauses, idCheck, drop }
}

function printTable(t, report) {
  const flags = report.flags || {}
  console.log(`\n════════ 方案第五节 13 条 + 第 2 期第 1–6 步(第 16–19 条 = 第 1–4 步,第 14 条 = 第 5 步,第 15 条 = 第 6 步)(${flags.only ? `--only ${flags.only}` : '整套'}${t.drop ? `,负对照 drop-case=${t.drop}` : ''})════════`)
  for (const c of t.clauses) {
    console.log(`第 ${c.n} 条  ${c.status}`)
    for (const p of c.parts) {
      const mark = { PASS: '✓', FAIL: '✗', DEFERRED: '…', GAP: '○', SKIP: '-' }[p.status]
      const tail = p.status === 'FAIL' ? `  ← ${p.bad.join(';')}` : p.status === 'PASS' ? '' : `  (${p.status}${p.note ? ':' + p.note : ''})`
      console.log(`  ${mark} ${p.label} ${p.text}  [${p.covers.join(' ')}]${tail}`)
    }
  }
  const deferred = t.clauses.flatMap((c) => c.parts.filter((p) => p.status === 'DEFERRED'))
  const gaps = t.clauses.flatMap((c) => c.parts.filter((p) => p.status === 'GAP'))
  console.log('\n──── 逐条(1–13 = 方案第五节;16–19、14、15 = 第 2 期第 1–6 步)────')
  for (const c of t.clauses) {
    const all = [...new Set(c.parts.flatMap((p) => p.covers))]
    const ids = all.filter((x) => !x.includes(':') || x.startsWith('V:')), units = all.length - ids.length
    console.log(`第 ${String(c.n).padStart(2)} 条  ${c.status.padEnd(10)}  ${ids.join(' ')}${units ? `${ids.length ? ' + ' : ''}单测 ${units} 处` : ''}`)
  }
  console.log(`\nDEFERRED(不算过、不算红)${deferred.length} 条:`)
  for (const p of deferred) console.log(`  ${p.label} ${p.text} —— ${p.note}`)
  console.log(`GAP(已知缺口,不算红)${gaps.length} 条:`)
  for (const p of gaps) console.log(`  ${p.label} ${p.text} —— ${p.note}${p.observed ? `;实测:${p.observed}` : ''}`)
  const pending = Object.entries(V_SLOTS).filter(([, ids]) => !ids.length).map(([k]) => k)
  if (pending.length) console.log(`V 段待补的槽(lib/addon-final-table.cjs 的 V_SLOTS):${pending.join(' ')}`)
  if (!UPGRADE_IDS.length) console.log('V 段待补:lib/addon-final-table.cjs 的 UPGRADE_IDS 还是空的(合进来后列上 V / VO 段的全部 id,用例集合才核得到它们)')
  if (t.idCheck) {
    console.log(`用例 id 集合:应有 ${t.idCheck.want} 条,缺 ${t.idCheck.missing.length} 条${t.idCheck.missing.length ? ':' + t.idCheck.missing.join(' ') : ''}`
      + `${t.idCheck.extra.length ? `;表外另跑了 ${t.idCheck.extra.join(' ')}` : ''}`)
  }
  const red = t.clauses.filter((c) => c.status === '红').length
  const n = t.clauses.length // 方案第五节 13 条 + 第 2 期第 1–6 步单列的 6 条(14–19)
  console.log(`${n} 条:过 ${n - red} / 红 ${red}${t.idCheck?.missing.length ? ' · 用例集合缺条' : ''}`)
}

/**
 * 冒烟脚本 main() 末尾交到这里。o:{ report, results, check, OUT, ONLY, NC, BASELINE, OLD, runOld }。
 * 只在整套、--only units、--only old、--nc=drop-case 时汇总;别的 --only / --nc(switch-on / ui-off)照旧只报 N/N。
 */
async function finish(o) {
  const { report, results, check, OUT, ONLY, NC } = o
  const tableMode = !NC && (!ONLY || ONLY === 'units' || ONLY === 'old')
  if (ONLY === 'old' && !o.OLD) check('OLD 要带 --old <拓展进 main 之前的 desktop 目录>(先在那边 npm run build)', false)
  if (o.OLD && (ONLY === 'old' || (!ONLY && !NC))) {
    if (NC !== 'old-plain') {
      try { await o.runOld() } catch (e) { console.error('\n旧版桌面跑挂了:', e && e.stack ? e.stack : e); check('OLD 旧版桌面跑完', false, e && e.message) }
    }
    probeOldModules({ oldGenesis: path.dirname(o.OLD), check, outDir: OUT, plain: NC === 'old-plain' })
  }
  if (tableMode && (!ONLY || ONLY === 'units')) report.units = runUnits(OUT)
  report.results = results
  report.ids = [...new Set([...results.map((r) => idOf(r.name)).filter(Boolean), ...gapProbes.map((g) => g.id)])]
  report.gapProbes = gapProbes
  report.flags = { only: ONLY || null, baseline: !!o.BASELINE, old: !!o.OLD, nc: NC || null }
  console.log(`\nIDS: ${report.ids.join(' ')}`)
  const failed = results.filter((r) => !r.ok)
  let tableRed = false
  if (tableMode) {
    const t = evaluate(report)
    report.table = t
    printTable(t, report)
    tableRed = t.clauses.some((c) => c.status === '红') || !!t.idCheck?.missing.length
  }
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(report, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} PASS${NC ? `  (负对照 --nc=${NC})` : ''}${DROP ? `  (汇总器负对照 drop-case=${DROP})` : ''}  → ${path.join(OUT, 'result.json')}`)
  process.exit(failed.length || tableRed ? 1 : 0)
}

/** --from-result <result.json>:不跑任何东西,拿上次的结果重新汇总(配 --nc=drop-case=… 做汇总器的负对照)。 */
function fromResult() {
  const report = JSON.parse(fs.readFileSync(FROM, 'utf8'))
  const t = evaluate(report)
  printTable(t, report)
  process.exit(t.clauses.some((c) => c.status === '红') || t.idCheck?.missing.length ? 1 : 0)
}

module.exports = { MAIN_IDS, BASELINE_IDS, OLD_IDS, UPGRADE_IDS, ADAPTER_IDS, REBASE_IDS, LETTER_IDS, ABSORBS_IDS, V_SLOTS, CLAUSES, UNIT_FILES, DROP, FROM, idOf, unitDetails, runUnits, judgeOldDesktop, probeOldModules, evaluate, printTable, finish, fromResult }

if (require.main === module && process.argv[2] === '--probe-old') {
  probeOldChild(JSON.parse(process.argv[3])).then(
    (res) => { console.log(JSON.stringify(res)) },
    (e) => { console.log(JSON.stringify({ error: String(e && e.stack ? e.stack : e).slice(0, 2000) })) },
  )
}
