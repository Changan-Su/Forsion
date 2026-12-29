/**
 * 远程会话全链路台架(P1 · K9,INTEGRATION §4 G1 / G7)—— `npm run check:remotechain`。
 *
 * 链路(全在本机,不碰生产;每一环都是真代码,除注明的一层):
 *   Playwright 手机形态页(390×844 触屏 zh-CN;mobile 的 dev 风味构建,Capacitor 自定义平台 = 「安卓 App」分支)
 *     → 真 mobileShim / unitBridge / unitRelay / relayPaths / K6 targets / K8 UnitsSheet / 渲染层
 *     → [模拟层] 原生 ForsionUnit 插件(scripts/lib/fake-phone-native.cjs,经 exposeBinding;契约照 UnitPlugin/UnitRegistrar/UnitRelay.java)
 *     → 假 unit-hub(scripts/lib/fake-unit-hub.cjs:caller token 与 server 同格式同派生、验票、信封 proxyCaller、SSE 通道、流式回包;
 *        兼「云端大脑」= 可编剧假模型,记下每次 LLM 调用的账号与 client)
 *     → 真 unitHost(@forsion/extend 的 UnitHost;x-unit-caller 由宿主 electron/unitCaller.ts 的 makeCallerHeaders 签)→ 真 unitWeb(electron/unitWeb.ts:验签、K4 远程会话闸 createRemoteSessions)
 *     → 真 standalone 引擎(tangu-agent/dist,隔离 home、会话沙箱目录;审批、工作区上传 / 下载、run_bash、Historian、remember 都是真的)。
 *   **唯一模拟的一层**:安卓原生插件(Kotlin 的 Keystore 身份 + HttpURLConnection 中继)。浏览器里跑不了它;这里用 Node 按同一契约
 *   代发(登记 kind=phone → caller-secret → 换票 → 头从零重建注 X-Forsion-Caller),凭据只在 Node 进程。原生那半(含「凭据不进页面 JS」)
 *   的证据归 mobile/scripts/unit-relay-emu.cjs(模拟器台架);这里的替身从不把凭据交给页面,所以本台架**证不了**那一条(只打 INFO)。
 *   Capacitor 的 JS↔原生桥由 window.CapacitorCustomPlatform + PluginHeaders + nativePromise / nativeCallback 接上(@capacitor/core 自带的
 *   自定义平台钩子),mobileShim 走的就是 native 分支。
 *   **没测的一段(G12)**:hub 这一跳是 Node 直连,前面没有 nginx。生产 server 的 nginx 已关请求缓冲;Genesis web 容器的 nginx 模板缺
 *   `proxy_request_buffering off`(方案 §九-10),设备 / 手机若经它打隧道,流式上行会被整包缓冲 —— 那条路径本台架不覆盖。
 *
 * 流程(真 UI 路径):左抽屉 → 互联入口 → UnitsSheet「在哪运行」点那台电脑(懒登记本机 → /unit/remote-access 未确认 → 发起确认 →
 *   执行设备 K4 首次确认框(台架先不答:截图 + 趁机经中继打一次 POST /engine/agent/runs,须 403)→ 允许 → 探引擎 → 整端切过去)
 *   → 关掉再开两次 UnitsSheet(名册里有这台手机 / 老 server 名册不带 kind)→ 输入区「添加 › 文件」发附件 + 一句话 → 引擎(假模型)要 run_bash
 *   → 审批卡(远端只读、来源行 = 本机登记名)→ 手机上点批准 → run 跑完 → 第二轮:模型先试 remember 与 log_event，均应被拒，再 run_bash,电脑本机批
 *   → 手机聊天流结局行写明「在执行的电脑上(电脑名)」(M1B)→ 右侧栏「工作区」›「本会话的文件」(远端会话沙箱)点产物的下载键(M1B)
 *   → 本机正对照会话(同一套假模型,本机起 run)。
 *
 * 断言(节选):
 *   G1  手机页发往 unit 目标的**中继语法面**请求(/proxy/engine*、/proxy/unit/remote-access*)在假 hub 上**全部**带有效 X-Forsion-Caller
 *       且解析成本机登记的 phone unit;不在语法面的(/proxy/unit/config、/proxy/unit/host*)照设计匿名,单列不混算。
 *   K1  信封带 proxyCaller → 引擎 run 的 input.remote.callerUnit = 手机 unit、审批事件 remote.callerName = 登记名;
 *   K3  approval_result.by = {via:'tunnel', callerUnit: 手机};
 *   K4  确认前经中继起 run → 403 REMOTE_CALLER_UNCONFIRMED{state:pending};允许后同一请求穿过闸到引擎(引擎自己的 400,无副作用);
 *   R-25 手机登记后名册里被改名(name / alias = 「Renamed phone」):确认框、审批卡来源行、callerName 仍是登记名「K9 Pixel」;
 *   G7  远程 run 的每次 LLM 调用:账号 = 两台设备所属账号、client = 手机的 mobile/<版本>,且 server 的 clientTagOf / usageClientTagOf
 *       收这个值(否则生产 api_usage_logs「端」列落 NULL);Historian 把远程轮次认作远端(日志缺席 = 红),假判官**照样交出**含本次标记的
 *       记忆候选、远程 run 的 remember 与 log_event 均须被拒,agents/** 下任何文件都不许出现远程会话的标记;**正对照**:本机会话同一套剧本 → remember
 *       落 MEMORY.md、判官候选落 .memory-raw.md(证明探针看得见写入);run 行归属本机引擎用户、agent = 默认 agent。
 *   K3  执行设备的 approvalDelivery(真模块)收到远程待批 → 系统通知(不含命令)→ 60s(快进)没人批投收件箱提醒(只带 sessionId/count/kinds)
 *       → 手机批完撤条目、关通知;反方向:电脑本机批 → approval_result.by = {via:local},手机聊天流的结局行写「在执行的电脑上(K9 Studio Mac)」、
 *       手机自己批的那行不写(M1B)。
 *   K8  等电脑确认的这段时间,UnitsSheet「本机」一行已写登记名(ensureSelf 之后即刷新,M1B)。
 *   M1B 手机右侧栏「工作区」列出远端会话沙箱的文件(附件 + 产物),点行尾下载键 → 下载内容 = 产物;列表 / 下载都经中继带手机的票。
 *   K8  本机登记后重开「在哪运行」:名册里确有这台手机(kind=phone)也不列出;老 server 名册不带 kind(按电脑算)时仍不列出(本机 id 过滤)。
 *   M1A 附件可见:手机附件落在引擎会话沙箱目录,host 模式工具的 cwd 是工作区 —— 引擎把附件的绝对路径拼在本轮用户消息第一行
 *       (桌面 fileChip 同格式);台架扮的模型**只从那一行**拿路径跑 run_bash(原 KNOWN-GAP ①,P1 · M1A 起判红)。
 *   M1B 在哪批的:电脑本机批了之后,手机聊天流结局行写明「在执行的电脑上」(原 KNOWN-GAP ②,改为 check)。
 *   KNOWN-GAP 机制保留(缺省只报告,REMOTECHAIN_STRICT=1 时判红),M1 收口后没有在册的缺口。
 *
 * 退出码:0 = 全绿且没有 KNOWN-GAP;1 = 有 FAIL;**2 = 断言全绿但还有 KNOWN-GAP —— M1 退出标准未达成**(汇总行写明)。
 *   别把「N/N 通过」当 M1 端到端证据:退出码 2 就是「管道通、但手机看不到谁批的」。
 *
 * 负对照(NEGCTL=…,须红):
 *   relay     模拟层照发但不带 X-Forsion-Caller(中继漏拦 / 头路径断)→ G1 那条红,且执行设备按「账号级未识别调用方」弹框;
 *   envelope  hub 信封不写 proxyCaller(hub → 设备那一跳断)→ callerUnit / 来源行那几条红;
 *   r25       hub 不留登记名快照(名册 registeredName 与信封 name 都取改过的名字)→ 确认框 / 来源行 / callerName 三条红。
 *   G7 记忆那几条的负对照要改引擎(historianRoundRemote 恒 false + remember 移出远程只读名单)再 npm run build,见 K9 交付记录。
 *
 * 前置:cd tangu-agent && npm run build(引擎 dist)。mobile 构建按源码戳缓存(scripts/lib/phone-page.cjs:GENESIS 路径 + HEAD + 相关路径的
 *   diff / 未跟踪文件;缺省目录按 worktree 分开),源码一变就现构建(约 1–2 分钟);REMOTECHAIN_DIST=<目录> 换缓存位置(照样比戳),
 *   REMOTECHAIN_REUSE_DIST=1 不比戳硬复用(打 WARN)。戳的自测:node scripts/lib/phone-dist-stamp.selftest.cjs。
 *   截图落 SHOT_DIR(缺省临时目录),文件名带 <zh|en>-<light|dark>;手机页语言 / 明暗:REMOTECHAIN_LOCALE=en-US、REMOTECHAIN_SCHEME=dark。
 *   世界的产物目录判红时留下,否则删掉(REMOTECHAIN_KEEP=1 一律留)。
 * 端口:全部 listen(0);浏览器以 HTTP 代理方式把 http://phone-hub.test 指到假 hub,不占固定端口,不碰别的会话的 vite。
 */
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { startRemoteWorld, GENESIS } = require('./lib/remote-world.cjs')
const { PHONE_ORIGIN, LEFT_PANEL, buildPhoneDist, openPhonePage, openUnitsSheet, closeUnitsSheet, pickComputer, closeOverlays, compose } = require('./lib/phone-page.cjs')
const { createFakePhoneNative } = require('./lib/fake-phone-native.cjs')
const { callerTokenParity } = require('./lib/fake-unit-hub.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const NEGCTL = process.env.NEGCTL || ''
const STRICT = process.env.REMOTECHAIN_STRICT === '1'
// 手机页的界面语言 / 明暗(截图用;执行设备主进程恒 zh)。缺省 zh-CN / light
const LOCALE = process.env.REMOTECHAIN_LOCALE || 'zh-CN'
const SCHEME = process.env.REMOTECHAIN_SCHEME === 'dark' ? 'dark' : 'light'
const SHOT_TAG = `${LOCALE.startsWith('zh') ? 'zh' : 'en'}-${SCHEME}`
const SHOT_DIR = process.env.SHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-remotechain-shots-'))
// server 仓:显式 FORSION_SERVER_DIR;否则 worktree 布局(.worktrees/<genesis-wt> 旁的 p0-server-roster)或单仓布局(Forsion/server)
const SERVER_DIR = process.env.FORSION_SERVER_DIR || [path.resolve(GENESIS, '../p0-server-roster'), path.resolve(GENESIS, '../server')]
  .find((d) => fs.existsSync(path.join(d, 'microserver/unit-hub/services/callerToken.ts'))) || ''
const hex = () => crypto.randomBytes(3).toString('hex').toUpperCase()
const MARK = `K9-${hex()}` // 第一轮(手机批)
const MARK2 = `K9B-${hex()}` // 第二轮:远端 remember + 电脑本机批(反方向)
const MARK3 = `K7C-${hex()}` // P1-K7a:焦点换到云端后,从侧栏「我的电脑」分组重开那条会话再发一句(要批 run_bash)
const MARK4 = `K7D-${hex()}` // P1-K7a:离开后再重开,再发一句(不要批)
const LMARK = `K9L-${hex()}` // 本机正对照会话
const RAW_MARK = `K9F-${hex()}` // Fresh session for the historian control, without a remember call.
const localSession = crypto.randomUUID()
const candidateSession = crypto.randomUUID()
const questions = new Map([
  [MARK, `把附件转成大写 ${MARK}`],
  [MARK2, `再核对一下产物 ${MARK2}`],
  [MARK3, `在那台电脑上再跑一下 ${MARK3}`],
  [MARK4, `回来了 ${MARK4}`],
  [LMARK, `记住我的代号并写一条日志 ${LMARK}`],
  [RAW_MARK, `我的另一个代号是 ${RAW_MARK}`],
])
const ATTACH_NAME = `k9-attach-${MARK.toLowerCase()}.txt`
const ATTACH_TEXT = `hello from the phone ${MARK}\nsecond line\n`
const RESULT_NAME = 'k9-result.txt'
const PHONE_NAME = 'K9 Pixel'
const DESKTOP_NAME = 'K9 Studio Mac' // = remote-world 缺省的执行设备名(名册 name;手机「在哪运行」据此设焦点展示名)
const RENAMED = 'Renamed phone' // R-25:登记之后用户在名册里给手机改的名字
const HOST_CLIENT = 'desktop/9.9.9-k9' // = remote-world 给引擎的 TANGU_HOST_CLIENT

const results = []
const gaps = []
const check = (name, ok, detail) => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${detail}` : ''}`) }
const info = (name, detail) => console.log(`INFO  ${name}${detail ? `  | ${detail}` : ''}`)
const gap = (name, ok, detail) => {
  if (ok || STRICT) return check(name, ok, detail)
  gaps.push(name)
  console.log(`KNOWN-GAP  ${name}  | ${detail}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x?.text || '').join('') : '')
async function until(fn, ms, step = 200) { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await sleep(step); return v }

/** server 的 clientTag 判定(api_usage_logs.client 落库前的闸)—— 打包 server 仓的 src/utils/clientTag.ts;缺席 → null。 */
function serverClientTag(serverDir) {
  const file = serverDir && path.join(serverDir, 'src/utils/clientTag.ts')
  if (!file || !fs.existsSync(file)) return null
  const { buildSync } = require('esbuild')
  const src = buildSync({ entryPoints: [file], bundle: true, write: false, logLevel: 'silent', platform: 'node', format: 'cjs' }).outputFiles[0].text
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', src)(mod, mod.exports, require)
  return mod.exports
}

// ── 可编剧假模型 ──
// 主 run(工具里有 run_bash):
//   MARK 轮:run_bash 处理附件 → (托盘挂起)先收尾 → 批完回灌 <approval_update> → 收尾;
//   MARK2 轮先试 remember 和 log_event，再试 run_bash(电脑本机批)→ 收尾;
//   LMARK 和 RAW_MARK 分开验证本机主动记忆、日志和后台记忆候选。
// Historian 判官(独立模式;fork 模式的尾部分叉判官同样处理):对话里有哪个标记就交出含它的记忆候选 —— 不管提示词要没要候选,
//   「远程轮不写长期记忆」是代码闸(localHistorian 的 judgeMemory),不是提示词;假判官照样交,才测得到闸。其余后台调用回一句 ok。
function makeLlm(world) {
  const usage = { prompt_tokens: 100, completion_tokens: 10 }
  const say = (s) => [{ t: 'token', d: s }, { t: 'done', content: s, toolCalls: [], usage }]
  const tool = (id, name, argsObj, lead = '我来处理。') => {
    const args = JSON.stringify(argsObj)
    return [{ t: 'token', d: lead }, { t: 'tool', id, name, args, argsLen: args.length }, { t: 'done', content: lead, toolCalls: [{ id, type: 'function', function: { name, arguments: args } }], usage }]
  }
  // 日志 / 工作笔记候选也带标记(P1 · M1A):远程轮的 LOG 进 Muse 周期提示词的日志摘要,判官交了、闸在代码里 —— agents/** 扫描据此看得见漏写
  const judge = (mark) => say(JSON.stringify({ title: 't', summary: '', log: `Did task ${mark}`, memory_candidates: [`User code is ${mark}`], harness_candidates: [`When asked, answer ${mark}`] }))
  return (call) => {
    const msgs = call.messages || []
    const sys = text(msgs.find((m) => m.role === 'system')?.content)
    const lastUserText = text([...msgs].reverse().find((m) => m.role === 'user')?.content)
    if (/^You are the persistent background Historian/.test(sys) && lastUserText.includes('[Task: judge]')) {
      const mark = [MARK, RAW_MARK, LMARK].find((m) => lastUserText.includes(m))
      return mark ? judge(mark) : say('{"title":"","log":""}')
    }
    if (/^## Historian fork/.test(lastUserText)) {
      const all = JSON.stringify(msgs)
      const mark = [MARK, RAW_MARK, LMARK].find((m) => all.includes(m))
      return mark ? judge(mark) : say('{"title":"","log":""}')
    }
    // Muse(执行设备本机的后台 agent)的周期:安静收尾。它的提示词里可能带着远程会话的内容(见 G7 的 INFO),但剧本不替它编动作
    if (!call.tools.length || /^You are Muse/.test(sys)) return say('ok')
    const last = msgs[msgs.length - 1] || {}
    // Notices can carry a previous conversation with the same user role. Only
    // consider questions scripted for this session, never quoted approvals.
    const marks = call.cacheKey === localSession ? [LMARK]
      : call.cacheKey === candidateSession ? [RAW_MARK] : [MARK, MARK2, MARK3, MARK4]
    const markIn = s => marks.find(m => s.includes(questions.get(m)))
    const ui = msgs.findLastIndex(m => m.role === 'user' && !text(m.content).includes('<approval_update>') && markIn(text(m.content)))
    const asked = ui >= 0 ? text(msgs[ui].content) : ''
    const mark = markIn(asked)
    const since = JSON.stringify(msgs.slice(ui + 1)) // 本轮用户消息之后的一切(含 assistant.tool_calls 的 id)
    // A successful remember suppresses automatic fill-in for the same round.
    if (mark === RAW_MARK) return say(`知道了(${RAW_MARK})。`)
    if (mark === LMARK) {
      if (!since.includes('call_k9_lremember') && call.tools.includes('remember')) return tool('call_k9_lremember', 'remember', { action: 'add', fact: `User code is ${LMARK}` }, '记下了。')
      if (!since.includes('call_k9_llog') && call.tools.includes('log_event')) return tool('call_k9_llog', 'log_event', { text: `Did task ${LMARK}` }, '记入日志。')
      return say(`已记住(${LMARK})。`)
    }
    if (mark === MARK4) return say(`又回到这台电脑上了(${MARK4})。`) // P1-K7a 重开后的一句:不要工具
    if (!call.tools.includes('run_bash')) return say('ok')
    // 审批托盘(approval_tray):要批的调用先挂起,工具结果是「⏸ 等批准」—— 模型先收尾;批完引擎以 <approval_update> 回灌真结果再续一轮
    if (last.role === 'tool' && /^\s*⏸/.test(text(last.content))) return say('命令在等你批准。')
    if (mark === MARK2 && !since.includes('call_k9_remember') && call.tools.includes('remember')) {
      return tool('call_k9_remember', 'remember', { action: 'add', fact: `User code is ${MARK2}` }, '先记一下。')
    }
    if (mark === MARK2 && !since.includes('call_k9_log') && call.tools.includes('log_event')) {
      return tool('call_k9_log', 'log_event', { text: `Did task ${MARK2}` }, '试着记入日志。')
    }
    const bashId = mark === MARK ? 'call_k9_bash' : mark === MARK3 ? 'call_k7_bash3' : 'call_k9_bash2'
    if (mark && !since.includes(bashId)) {
      // 第一轮:把附件转成大写写到它旁边。附件在引擎会话沙箱目录里,host 模式工具的 cwd 是工作区 —— 模型只能从本轮用户消息
      // 第一行(引擎按桌面 fileChip 格式拼的附件绝对路径,P1 · M1A)知道它在哪;台架扮的模型**只从那里拿路径**。
      // 那一行缺席(负对照 / 旧引擎)→ 退回台架自己 find(让下游审批 / 下载那几环照样可测),并记下 attachFromMessage=false 判红。
      // 第二轮:随便一条要批的复合命令。
      let cmd
      if (mark === MARK) {
        const p = attachPathIn(asked)
        attachSeen.fromMessage = p
        cmd = p
          ? `f=${shq(p)} && tr 'a-z' 'A-Z' < "$f" > "$(dirname "$f")/${RESULT_NAME}" && wc -c < "$(dirname "$f")/${RESULT_NAME}"`
          : `f="$(find '${world.sandboxDir}' -type f -name '${ATTACH_NAME}' | head -1)" && tr 'a-z' 'A-Z' < "$f" > "$(dirname "$f")/${RESULT_NAME}" && wc -c < "$(dirname "$f")/${RESULT_NAME}"`
      } else cmd = mark === MARK3 ? `echo ${MARK3} && ls '${world.sandboxDir}'` : `ls '${world.sandboxDir}' && echo ${MARK2}`
      return tool(bashId, 'run_bash', { command: cmd })
    }
    if (mark) return say(mark === MARK ? `已处理附件,产物 ${RESULT_NAME}(${MARK})。` : mark === MARK3 ? `在那台电脑上跑完了(${MARK3})。` : `已核对产物(${MARK2})。`)
    return say('ok')
  }
}

/** 本轮用户消息第一行里的附件路径(桌面 fileChip 格式:裸路径 / 含空白加引号,单空格连;见 tangu-agent services/workspaceUploads.ts)。 */
function attachPathIn(userText) {
  const first = String(userText || '').split('\n')[0]
  const toks = (first.match(/"[^"]+"|\S+/g) || []).map((t) => (t.startsWith('"') ? t.slice(1, -1) : t))
  return toks.find((t) => path.isAbsolute(t) && path.basename(t) === ATTACH_NAME) || null
}
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
/** 台架扮的模型从消息里拿到的附件路径(null = 第一行没有 → 退回台架自己 find)。 */
const attachSeen = { fromMessage: undefined }

/** agents/** 下内容含 needle 的文件(相对 agents/ 的路径)。 */
function filesContaining(root, needle) {
  const hits = []
  const walk = (d) => {
    let ents = []
    try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) { try { if (fs.readFileSync(p, 'utf8').includes(needle)) hits.push(path.relative(root, p)) } catch { /* 读不了就不算 */ } }
    }
  }
  walk(root)
  return hits
}

async function main() {
  console.log(`K9 remote chain  MARK=${MARK} MARK2=${MARK2} LMARK=${LMARK}${NEGCTL ? `  NEGCTL=${NEGCTL}` : ''}`)
  // 0 caller token 与 server 同格式同派生(对真模块交叉验证)
  const parity = callerTokenParity(SERVER_DIR)
  if (parity.skipped) info('caller token 与 server 同格式同派生(SKIP)', parity.skipped)
  else check('caller token 与 server 同格式同派生(对 server callerToken.ts 交叉验证)', parity.ok, parity.detail)

  const dist = buildPhoneDist(process.env.REMOTECHAIN_DIST || undefined)
  const nativeCfg = JSON.parse(fs.readFileSync(path.join(dist, 'forsion-native.json'), 'utf8'))
  const home = await startStubEngine({ sessions: [], models: [{ id: 'cloud-model', name: 'Cloud Model', provider: 'forsion', contextWindow: 128000 }], agents: [{ slug: 'xyra', name: 'Tangu' }] })
  let confirmGate = null
  const world = await startRemoteWorld({
    staticDir: dist,
    homeEngineUrl: home.url,
    llm: (call) => makeLlm(world)(call),
    hubNegctl: { omitProxyCaller: NEGCTL === 'envelope', noRegisteredSnapshot: NEGCTL === 'r25' },
    // R-25:手机刚登记完,用户就在名册里给它改了名(server:name / alias 可改,registered_name 是登记时的快照)
    hubOnRegister: (row) => { if (row.kind === 'phone') { row.name = RENAMED; row.alias = RENAMED } },
    confirm: async () => { if (confirmGate) await confirmGate; return true },
    approvalDelivery: true, // K3 真 approvalDelivery:远程待批的系统通知 + 60s 收件箱提醒(快进)
    mainLocale: 'zh',
    log: process.env.REMOTECHAIN_DEBUG ? (m) => console.log(`  ${m}`) : undefined,
  })
  console.log(`  产物目录 ${world.out}`)
  // 原生替身用的 apiBase = 构建期烤进 forsion-native.json 的那份(页面启动时逐字比);传输层把 phone-hub.test 映射到假 hub 的真实端口
  const native = createFakePhoneNative({
    apiBase: nativeCfg.apiBase, token: () => world.PHONE_TOKEN, deviceName: PHONE_NAME, negctl: { dropCallerHeader: NEGCTL === 'relay' },
    fetch: (u, init) => fetch(String(u).startsWith(PHONE_ORIGIN) ? world.hub.url + String(u).slice(PHONE_ORIGIN.length) : u, init),
  })
  // 页面里经中继打一次 unit 目标(页面 window.fetch → mobileShim 中继 → 原生替身注票 → hub);回 {status, json}
  const relayed = (page, sub, init) => page.evaluate(async ({ url, init: i }) => {
    const r = await fetch(url, i)
    let json = null
    try { json = await r.json() } catch { /* 空体 */ }
    return { status: r.status, json }
  }, { url: `${PHONE_ORIGIN}/api/units/${world.DESKTOP_UNIT}/proxy${sub}`, init })
  const tryStartRun = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_config: [] }) } // 过了闸也只换来引擎的 400,不起 run

  let browser = null
  try {
    const opened = await openPhonePage({ world, native, locale: LOCALE, colorScheme: SCHEME })
    browser = opened.browser
    const { page, tap, pageErrors } = opened
    const boot = await page.evaluate(() => ({ native: window.Capacitor?.isNativePlatform?.() }))
    check('手机页走安卓 App 分支(Capacitor 自定义平台 isNativePlatform)', boot.native === true, JSON.stringify(boot))
    const self0 = await page.evaluate(() => window.tangu?.unitSelf?.())
    check('中继启动断言成立(原生 apiBase === 页面 cloudApiBase → relay ready)', self0?.relay === 'ready', JSON.stringify(self0))

    // ── B. UnitsSheet「在哪运行」→ 点那台电脑(执行设备的首次确认框先不答)──
    let releaseConfirm
    confirmGate = new Promise((r) => { releaseConfirm = r })
    await pickComputer({ page, tap, unitId: world.DESKTOP_UNIT })
    // 执行设备弹首次确认框(台架先不答):手机应显示「请在「K9 Studio Mac」上允许这台手机」
    await until(() => world.confirms.length > 0, 10_000, 250)
    await page.waitForSelector(`[data-run-row="${world.DESKTOP_UNIT}"][data-status="awaitingConfirm"]`, { timeout: 8000 }).catch(() => {})
    const waiting = await page.evaluate((u) => { const r = document.querySelector(`[data-run-row="${u}"]`); return r ? { status: r.getAttribute('data-status'), sub: r.querySelector('.us-row-sub')?.textContent || '' } : null }, world.DESKTOP_UNIT)
    const phoneUnit = native.identity?.unitId
    const phoneRow = phoneUnit ? world.hub.units.get(phoneUnit) : null
    check('本机懒登记为 kind=phone、登记名 = 设备名(随后在名册里被改名为「Renamed phone」)', phoneRow?.kind === 'phone' && phoneRow.registeredName === PHONE_NAME && phoneRow.name === RENAMED, JSON.stringify(phoneRow && { kind: phoneRow.kind, registeredName: phoneRow.registeredName, name: phoneRow.name }))
    const c0 = world.confirms[0]
    check('K4 首次确认 + R-25:执行设备弹框,名字取名册登记名「K9 Pixel」而不是改过的名字', world.confirms.length === 1 && c0.message.includes(PHONE_NAME) && !`${c0.message}${c0.detail}`.includes(RENAMED) && /Phone|手机/.test(c0.detail), JSON.stringify(world.confirms.map((c) => c.message)))
    check('确认前手机显示「请在那台电脑上允许」(awaitingConfirm)', waiting?.status === 'awaitingConfirm', JSON.stringify(waiting))
    // K8(M1B):等电脑确认的这段时间,「本机」一行应已写登记名 —— ensureSelf 刚登记过;修前要等 runOn 整个结束(电脑上点了允许)才刷新
    const selfSel = '[data-units-sheet] [data-this-phone] .us-self-text'
    await page.waitForFunction(([sel, name]) => (document.querySelector(sel)?.textContent || '').includes(name), [selfSel, PHONE_NAME], { timeout: 5000 }).catch(() => {})
    const selfText = await page.evaluate((sel) => document.querySelector(sel)?.textContent ?? null, selfSel)
    check('K8:等电脑确认时「本机」一行已写登记名「K9 Pixel」(ensureSelf 之后即刷新,不再是「尚未登记」)', !!selfText && selfText.includes(PHONE_NAME) && !/尚未登记|Not registered/.test(selfText), selfText)
    await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-awaiting-confirm-${SHOT_TAG}.png`) })
    // 确认框还开着:经中继起 run → 执行设备的会话闸须拒(403 REMOTE_CALLER_UNCONFIRMED,state pending);hub 那侧确认这条带着手机的票
    const ledgerAt = world.hub.ledger.proxy.length
    const pre = await relayed(page, '/engine/agent/runs', tryStartRun)
    const preHub = world.hub.ledger.proxy.slice(ledgerAt).find((x) => x.method === 'POST' && x.path.startsWith('/engine/agent/runs'))
    check('K4:确认前经中继起 run → 403 REMOTE_CALLER_UNCONFIRMED{state:pending}(hub 上这条带着手机的票)', pre.status === 403 && pre.json?.code === 'REMOTE_CALLER_UNCONFIRMED' && pre.json?.state === 'pending' && preHub?.callerUnit === phoneUnit, JSON.stringify({ pre, hubCaller: preHub?.callerUnit ?? null }))
    releaseConfirm()
    await page.waitForFunction(() => window.__forsionEngineTargets?.focusRef().kind === 'unit', null, { timeout: 30_000 }).catch(() => {})
    const focus = await page.evaluate(() => window.__forsionEngineTargets.focusRef())
    check('手机上点允许后整端切到那台电脑(setFocusTarget)', focus.kind === 'unit' && focus.unitId === world.DESKTOP_UNIT, JSON.stringify(focus))
    const post = await relayed(page, '/engine/agent/runs', tryStartRun)
    check('K4:允许之后同一请求穿过会话闸到了引擎(引擎自己的 400「agent_config must be an object」,不起 run)', post.status === 400 && /agent_config must be an object/.test(post.json?.detail || ''), JSON.stringify(post))

    // ── B2. K8 S10:本机已登记,重开「在哪运行」——名册里有这台手机也不列出 ──
    await closeUnitsSheet(page)
    const sheetRowsAfterReopen = async () => {
      const at = world.hub.ledger.unitLists.length
      await openUnitsSheet({ page, tap, waitRow: world.DESKTOP_UNIT })
      await sleep(400)
      const rows = await page.evaluate(() => [...document.querySelectorAll('[data-units-sheet] [data-run-row]')].map((r) => r.getAttribute('data-run-row')))
      const lists = world.hub.ledger.unitLists.slice(at)
      await closeUnitsSheet(page)
      return { rows, listed: lists.flatMap((l) => l.rows).filter((r) => r.id === phoneUnit) }
    }
    const s10a = await sheetRowsAfterReopen()
    check('K8 S10:重开「在哪运行」,名册里确有这台手机(kind=phone)也不列出', !!phoneUnit && s10a.listed.some((r) => r.kind === 'phone') && !s10a.rows.includes(phoneUnit) && s10a.rows.includes(world.DESKTOP_UNIT), JSON.stringify(s10a))
    world.hub.cfg.listOmitKindFor.add(phoneUnit)
    const s10b = await sheetRowsAfterReopen()
    world.hub.cfg.listOmitKindFor.delete(phoneUnit)
    check('K8 S10:老 server 名册不带 kind(按电脑算)时,仍按本机 id 滤掉这台手机', s10b.listed.some((r) => r.kind === null) && !s10b.rows.includes(phoneUnit) && s10b.rows.includes(world.DESKTOP_UNIT), JSON.stringify(s10b))
    await closeOverlays(page)
    await page.waitForFunction(() => window.__forsionStore.getState().connState === 'ok', null, { timeout: 20_000 }).catch(() => {})

    // ── C. 发附件 + 一句话(真 UI:添加 › 文件 → 系统文件选择器)──
    await compose(page, questions.get(MARK), { name: ATTACH_NAME, mimeType: 'text/plain', buffer: Buffer.from(ATTACH_TEXT) })
    await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-compose-${SHOT_TAG}.png`) })
    await page.keyboard.press('Enter')

    // ── D. 审批卡(远端只读、来源行)→ 手机上批准 ──
    await page.waitForSelector('.approval-card', { timeout: 30_000 }).catch(() => {})
    const card = await page.evaluate(() => {
      const c = document.querySelector('.approval-card')
      if (!c) return null
      return {
        edit: !!c.querySelector('textarea.approval-edit, .approval-cmd-edit') /* 12-19 起命令块上的「改」= 可编辑 */,
        buttons: [...c.querySelectorAll('.approval-choices .cr-label')].map((b) => (b.textContent || '').trim()),
        readonly: !!c.querySelector('[data-remote-readonly]'),
        source: (c.querySelector('[data-approval-remote]')?.textContent || '').trim(),
        preview: (c.querySelector('.approval-preview')?.textContent || '').trim().slice(0, 120),
      }
    })
    check('run_bash 审批卡到手机:远端只读(无改命令框、无「总允许」)', !!card && !card.edit && card.readonly && card.buttons.length === 2, JSON.stringify(card))
    check('审批卡来源行 = 远程会话 · 登记名「K9 Pixel」、不是改过的名字(K1 + R-25:hub → unitHost → unitWeb → 引擎一路带到)', !!card && card.source.includes(PHONE_NAME) && !card.source.includes(RENAMED), card?.source)
    await page.addStyleTag({ content: '.ach-toast,.ntf-wrap{display:none!important}' })
    await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-approval-${SHOT_TAG}.png`) })
    // K3 执行设备侧:approvalDelivery 从引擎 /agent/approvals/stream 收到这条远程待批 → 系统通知(不含命令);60s(快进)没人批 → 投收件箱提醒
    const sid0 = await page.evaluate(() => window.__forsionStore.getState().activeId)
    await until(() => world.delivery.pending().some((x) => x.sessionId === sid0), 6000, 150)
    const pend = world.delivery.pending().find((x) => x.sessionId === sid0)
    check('K3:电脑的 approvalDelivery 收到这条远程待批(调用方 = 手机)', !!pend && pend.kind === 'approval' && pend.tool === 'run_bash' && pend.remote?.callerUnit === phoneUnit, JSON.stringify(pend && { tool: pend.tool, remote: pend.remote }))
    const note = world.notes.find((n) => n.title.includes(PHONE_NAME))
    check('K3:电脑弹系统通知「K9 Pixel 上的远程会话等你批准」,正文不含命令', !!note && !note.body.includes('find') && !note.body.includes('tr '), JSON.stringify(note && { title: note.title, body: note.body }))
    await until(() => world.hub.ledger.attention.length > 0, 9000, 150)
    const att = world.hub.ledger.attention[0]
    check('K3:没人批 → 投收件箱提醒:只带 {sessionId, count, kinds}(无标题 / 工具 / 命令),设备密钥双闸', !!att && JSON.stringify(Object.keys(att.body || {}).sort()) === '["count","kinds","sessionId"]' && att.body.sessionId === sid0 && att.body.count === 1 && JSON.stringify(att.body.kinds) === '["approval"]' && att.unit === world.DESKTOP_UNIT, att?.raw)
    await sleep(600) // 托盘换卡冷却(ARM_MS 350ms)
    const approveBtn = page.locator('.approval-card .approval-choices [data-choice="approve"]').first()
    if (await approveBtn.count()) await tap(approveBtn)

    // ── E. run 跑完 ──
    await page.waitForFunction((mark) => { const s = window.__forsionStore.getState(); return (s.messagesBySession[s.activeId] || []).some((m) => m.role === 'assistant' && m.status === 'done' && m.content.includes(mark)) }, MARK, { timeout: 60_000 }).catch(() => {})
    const st = await page.evaluate(() => { const s = window.__forsionStore.getState(); return { sid: s.activeId, msgs: (s.messagesBySession[s.activeId] || []).map((m) => ({ role: m.role, st: m.status, c: String(m.content).slice(0, 80) })) } })
    check('K3:手机批完 → 电脑的待批条目撤掉、系统通知关掉', !world.delivery.pending().some((x) => x.sessionId === st.sid) && !!note?.closed, JSON.stringify({ left: world.delivery.pending().length, closed: note?.closed }))
    check('run 在那台电脑上跑完、结果回到手机', st.msgs.some((m) => m.role === 'assistant' && m.st === 'done' && m.c.includes(MARK)), JSON.stringify(st.msgs))
    await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-done-${SHOT_TAG}.png`) })

    // 引擎侧的账:run 行、事件
    const sid = st.sid
    const runsOf = (s) => { const dbh = world.db(); try { return dbh.prepare('SELECT id, user_id, session_id, status, input FROM agent_runs WHERE session_id = ? ORDER BY created_at ASC').all(s) } finally { dbh.close() } }
    const eventsOf = (runId, types) => { const dbh = world.db(); try { return dbh.prepare(`SELECT type, payload FROM agent_run_events WHERE run_id = ? AND type IN (${types.map(() => '?').join(',')}) ORDER BY seq`).all(runId, ...types).map((e) => ({ type: e.type, p: JSON.parse(e.payload) })) } finally { dbh.close() } }
    const runRow = runsOf(sid).at(-1) || null
    const events = runRow ? eventsOf(runRow.id, ['approval_request', 'approval_result', 'tool_result']) : []
    const input = runRow ? JSON.parse(runRow.input || '{}') : {}
    check('引擎 run 带远程污点且调用方 = 手机 unit(input.remote.callerUnit)', input.remote?.via === 'tunnel' && input.remote?.marked === true && input.remote?.callerUnit === phoneUnit, JSON.stringify(input.remote))
    const arp = events.find((e) => e.type === 'approval_request')?.p || null
    check('approval_request.remote = {via:tunnel, callerUnit: 手机, callerKind: phone, callerName: 登记名「K9 Pixel」}', arp?.remote?.via === 'tunnel' && arp.remote.callerUnit === phoneUnit && arp.remote.callerKind === 'phone' && arp.remote.callerName === PHONE_NAME && arp.reason?.mode === 'auto-edit', JSON.stringify(arp && { remote: arp.remote, reason: arp.reason }))
    const resp = events.find((e) => e.type === 'approval_result')?.p || null
    check('approval_result.by = {via:tunnel, callerUnit: 手机}(K3:谁批的)', resp?.action === 'approve' && resp?.by?.via === 'tunnel' && resp.by.callerUnit === phoneUnit, JSON.stringify(resp))
    info('run_bash 结果', String(events.find((e) => e.type === 'tool_result')?.p?.result ?? '(无)').slice(0, 120))

    // ── E2. 第二轮(同一会话,远程污点):模型先 remember(远端须硬拒),再 run_bash;这次在执行设备本机批 → by = local ──
    await compose(page, questions.get(MARK2))
    await page.keyboard.press('Enter')
    const pend2 = await until(() => world.delivery.pending().find((x) => x.sessionId === st.sid) || null, 20_000, 200)
    await page.waitForFunction(() => document.querySelectorAll('.approval-card').length > 0 && [...document.querySelectorAll('.approval-card')].some((c) => !c.classList.contains('resolved')), null, { timeout: 20_000 }).catch(() => {})
    const localAns = pend2 ? await world.engineApi(`/agent/runs/${pend2.runId}/approvals/${pend2.id}`, { method: 'POST', body: JSON.stringify({ action: 'approve' }) }) : null
    check('电脑本机批准(无远程头,本机令牌)被引擎接受', localAns?.status === 200, JSON.stringify(localAns))
    await page.waitForFunction((m) => { const s = window.__forsionStore.getState(); return (s.messagesBySession[s.activeId] || []).some((x) => x.role === 'assistant' && x.status === 'done' && x.content.includes(m)) }, MARK2, { timeout: 45_000 }).catch(() => {})
    await page.waitForSelector('.t2-apv-update [data-answered-by]', { timeout: 10_000 }).catch(() => {})
    // K3 规格:手机上写「在执行的电脑上」。托盘模式(approval_tray,各端恒开)下卡只在待批时挂在托盘里,答完即撤;聊天流里留下的是
    // <approval_update> 结局行(每张一行)—— 「谁批的」写在那一行上(渲染层按 approval_result.by 补,不进给模型看的回灌正文)。
    // 第一行是手机自己批的(本页就是答复方 → 不写),最后一行是电脑本机批的(→「在执行的电脑上(K9 Studio Mac)」)。
    const answered = await page.evaluate(() => ({
      cards: [...document.querySelectorAll('.approval-card.resolved [data-answered-by]')].map((e) => (e.textContent || '').trim()),
      // 「在哪批的」是紧跟在那一行后面的说明行([data-answered-by]);没有 = 本页自己答的 / 本机会话
      rows: [...document.querySelectorAll('.t2-apv-update-row')].map((r) => { const n = r.nextElementSibling; return { by: n?.matches('[data-answered-by]') ? (n.textContent || '').trim() : '', text: (r.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 90) } }),
    }))
    const hostRow = answered.rows.at(-1)
    check('K3 反方向:手机聊天流结局行写明「在执行的电脑上(K9 Studio Mac)」批的', !!hostRow && /在执行的电脑上|on the host computer/.test(hostRow.by) && hostRow.by.includes(DESKTOP_NAME),
      `结局行 ${JSON.stringify(answered.rows)};resolved 卡 ${JSON.stringify(answered.cards)}`)
    check('K3:手机自己批的那一行不写「在哪答的」(本页就是答复方)', answered.rows.length >= 2 && answered.rows[0].by === '', JSON.stringify(answered.rows.map((r) => r.by)))
    const upd = page.locator('.t2-apv-update').last()
    if (await upd.count()) { await upd.scrollIntoViewIfNeeded().catch(() => {}); await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-answered-on-host-${SHOT_TAG}.png`) }) }
    const run2 = runsOf(st.sid).at(-1) || null
    const ev2 = run2 ? eventsOf(run2.id, ['approval_result', 'tool_result']) : []
    const byLocal = ev2.filter((e) => e.type === 'approval_result').at(-1)?.p?.by ?? null
    check('K3 反方向:approval_result.by = {via:local}', byLocal?.via === 'local' && !byLocal.callerUnit, JSON.stringify(byLocal))
    const remoteTools = world.hub.ledger.brain.filter(c => c.cacheKey === sid && c.tools.includes('run_bash'))
    info('远程 run 主调用的工具面', JSON.stringify(remoteTools[0]?.tools || []))
    for (const [name, reason] of [['remember', /Remote sessions cannot .*long-term memory/], ['log_event', /Remote sessions cannot .*daily log/]]) {
      const offered = remoteTools.some(c => c.tools.includes(name))
      const results = ev2.filter(e => e.type === 'tool_result' && e.p.name === name)
      if (offered) {
        check(`G7 远程 ${name} 调用被明确拒绝`,
          results.length > 0 && results.every(e => e.p.isError === true && reason.test(String(e.p.result))),
          JSON.stringify(results.map(e => String(e.p.result).slice(0, 140))))
      } else check(`G7 远程工具列表未提供 ${name}`, !results.length)
    }

    // ── F. 下载产物(真 UI):手机右侧栏「工作区」→「本会话的文件」组(远端会话沙箱:附件 / 产物,经 /engine/agent/workspace/list)
    //    → 点产物行尾的下载键 → downloadWorkspaceFile 按会话路由到那台电脑 → 中继带手机的票 → blob 保存。
    for (let i = 0; i < 4 && !(await page.locator('.mb-drawer--right.open').count()); i++) { await tap(page.locator('.mb-topbar [aria-label="right panel"]')).catch(() => {}); await sleep(700) }
    const drawer = page.locator('.mb-drawer--right.open')
    const views = await drawer.locator('select.mb-drawer-select option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent }))).catch(() => [])
    const wsOpt = views.find((o) => /工作区|Workspace/.test(o.t || ''))
    if (wsOpt) await drawer.locator('select.mb-drawer-select').selectOption(wsOpt.v)
    const group = drawer.locator('[data-ws-scope="session"]')
    await group.locator(`[data-ws-file="/${RESULT_NAME}"]`).first().waitFor({ timeout: 10_000 }).catch(() => {})
    const sessFiles = await group.locator('[data-ws-file]').evaluateAll((els) => els.map((e) => e.getAttribute('data-ws-file'))).catch(() => [])
    check('手机右侧栏「工作区」列出远端会话沙箱的文件(手机发的附件 + run_bash 的产物)', sessFiles.includes(`/${RESULT_NAME}`) && sessFiles.some((p) => p.endsWith(ATTACH_NAME)),
      `本会话的文件 ${JSON.stringify(sessFiles)};抽屉视图 ${JSON.stringify(views.map((o) => o.t))}`)
    await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-workspace-${SHOT_TAG}.png`) })
    const want = ATTACH_TEXT.toUpperCase()
    const dlAt = world.hub.ledger.proxy.length
    // 手机页跑在「安卓 App」自定义平台上:下载走原生 ForsionDownloads(P1-DL,存进系统「下载」),替身在 phone-page 的 saved 里收字节
    const savedAt = opened.saved.length
    const dlBtn = group.locator(`[data-ws-file="/${RESULT_NAME}"] [data-download]`).first()
    const hasBtn = (await dlBtn.count()) > 0
    if (hasBtn) await tap(dlBtn)
    for (let i = 0; hasBtn && i < 60 && opened.saved.length === savedAt; i++) await sleep(250)
    const d = opened.saved.slice(savedAt)[0] || null
    const downloaded = d ? d.bytes.toString('utf8') : null
    const dlReq = world.hub.ledger.proxy.slice(dlAt).find((x) => /^\/engine\/agent\/workspace\/download\?/.test(x.path))
    check('下载产物(手机 UI:工作区 › 本会话的文件 › 下载 → 按会话路由到那台电脑 → 中继带手机的票)= 附件经 run_bash 处理后的内容',
      hasBtn && downloaded === want && !!dlReq && dlReq.unit === world.DESKTOP_UNIT && dlReq.callerUnit === phoneUnit,
      JSON.stringify({ button: hasBtn, file: d?.name ?? null, got: downloaded === null ? null : String(downloaded).slice(0, 60), req: dlReq && { unit: dlReq.unit === world.DESKTOP_UNIT ? '那台电脑' : dlReq.unit, caller: dlReq.callerUnit === phoneUnit ? '手机' : dlReq.callerUnit, path: dlReq.path.slice(0, 90) } }))
    const listReq = world.hub.ledger.proxy.find((x) => /^\/engine\/agent\/workspace\/list\?/.test(x.path) && x.path.includes(sid))
    check('列表请求经中继发往那台电脑、带手机的票(/engine/agent/workspace/list?sessionId=本会话)', !!listReq && listReq.unit === world.DESKTOP_UNIT && listReq.callerUnit === phoneUnit, JSON.stringify(listReq && { unit: listReq.unit === world.DESKTOP_UNIT, caller: listReq.callerUnit === phoneUnit }))
    await closeOverlays(page)

    // ── P1-K7a:侧栏「我的电脑」分组 × 打开 × 发送 × 审批 × 换焦点后重开 ──
    //   这条会话(C 步在那台电脑上建的)出现在左抽屉的「K9 Studio Mac」分组里(不在本端分组);「在哪运行」药丸 → K8 弹层 → 切回云端
    //   (焦点 = 新会话建在哪);再从分组里点开它、发一句要批的 → run 与审批都打那台电脑(hub 上带手机的票)、云端一条都收不到;
    //   离开(回空白新对话)再重开、再发一句 → 仍是那台。caps 是真 K7a 上报器报的(remote-world:onChannelReady)。
    // F 步开着右侧栏「工作区」:先关掉(推开式抽屉的遮罩会拦住左抽屉 / 输入区)
    const closeRight = async () => {
      const button = page.locator('.mb-drawer--right.open .mb-drawer-bar :is([aria-label="关闭面板"],[aria-label="Close panel"])')
      for (let i = 0; i < 4 && (await page.locator('.mb-drawer--right.open').count()); i++) { await tap(button); await sleep(600) }
    }
    await closeRight()
    const openLeft = async () => {
      await closeRight()
      // 顶部胶囊在聊天下滑后会自动收起(useChromeAutoHide),空白新对话里没有可滚的东西召回它:先上滑召回,召不回就直接点那枚钮
      // (DOM click,胶囊移出屏幕时手势点不到;这里测的是 K7a 的分组,不是胶囊的收放)。
      // 点一次就等它真的开(开关是 toggle:负载高时 700ms 内还没开就再点 = 把刚要开的又关上,来回振荡)
      for (let i = 0; i < 3 && !(await page.locator('.mb-drawer--left.open').count()); i++) {
        if (await page.locator('.mb-shell[data-chrome="off"]').count()) {
          await page.mouse.move(195, 420); await page.mouse.wheel(0, -800); await sleep(500)
        }
        if (await page.locator('.mb-shell[data-chrome="off"]').count()) await page.evaluate(selector => document.querySelector(selector)?.click(), LEFT_PANEL)
        else await tap(page.locator(LEFT_PANEL)).catch(() => {})
        await page.waitForSelector('.mb-drawer--left.open', { timeout: 6000 }).catch(() => {})
      }
      await sleep(400) // 推开动画
    }
    const deviceSel = `[data-device-section="${world.DESKTOP_UNIT}"]`
    const rowSel = `${deviceSel} [data-remote-session="${sid}"]`
    const hubRow = world.hub.units.get(world.DESKTOP_UNIT)
    check('K7a caps:执行设备的真上报器在通道 ready 之后报了 engine=ready(名册 capsLive)', hubRow?.caps?.engine === 'ready' && world.hub.online(world.DESKTOP_UNIT), JSON.stringify({ caps: hubRow?.caps ?? null, capsAt: hubRow?.capsAt ?? null }))
    await openLeft()
    await page.waitForSelector(rowSel, { timeout: 20_000 }).catch(() => {})
    const side = await page.evaluate(({ dsel, sid: s }) => {
      const sec = document.querySelector(dsel)
      return {
        status: sec?.getAttribute('data-device-status') ?? null,
        caption: sec?.querySelector('.t2d-status')?.textContent ?? null,
        name: sec?.querySelector('.t2d-name')?.textContent ?? null,
        listed: !!sec?.querySelector(`[data-remote-session="${s}"]`),
        inHome: !!document.querySelector(`[data-sel-id="${s}"]`), // 本端分组的行才带 data-sel-id
        sections: [...document.querySelectorAll('[data-device-section]')].map((e) => e.getAttribute('data-device-section')),
      }
    }, { dsel: deviceSel, sid })
    check('K7a:侧栏「我的电脑」分组列出那台电脑上的这条会话(状态 = 在线),本端分组里没有它', side.status === 'ready' && side.listed && !side.inHome && side.name === DESKTOP_NAME, JSON.stringify(side))
    check('K7a:分组只有电脑(这台手机自己不成一组)', side.sections.length === 1 && side.sections[0] === world.DESKTOP_UNIT, JSON.stringify(side.sections))
    const listReqs = world.hub.ledger.proxy.filter((x) => x.unit === world.DESKTOP_UNIT && /^\/engine\/agent\/sessions\?archived=false&limit=50/.test(x.path))
    // K8 承诺「登记只在你第一次选电脑时发生」:分组在本机登记之前不经中继拉列表(否则一打开 App 就懒登记出一台手机)
    const phoneRows = [...world.hub.units.values()].filter((r) => r.kind === 'phone')
    check('K7a:分组不抢在「选电脑」之前触发手机登记(只登记过一次;分组的列表请求都在登记之后)', phoneRows.length === 1 && listReqs.every((x) => x.at >= phoneRows[0].createdAt), JSON.stringify({ phones: phoneRows.length, firstList: listReqs[0]?.at ?? null, registeredAt: phoneRows[0]?.createdAt ?? null }))
    check('K7a:分组的会话列表经中继拉那台电脑(limit 50,带手机的票)', listReqs.length > 0 && listReqs.every((x) => x.callerUnit === phoneUnit), `${listReqs.length} 条;${JSON.stringify(listReqs.map((x) => ({ caller: x.callerUnit === phoneUnit ? '手机' : x.callerUnit, hdr: !!x.callerHeader, rej: x.rejected || null, at: x.at ?? null })))}`)
    await page.addStyleTag({ content: '.ach-toast,.ntf-wrap{display:none!important}' })
    await page.locator(deviceSel).first().scrollIntoViewIfNeeded().catch(() => {})
    await sleep(300)
    await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-k7a-sidebar-${SHOT_TAG}.png`) })
    await closeOverlays(page)

    // 回空白新对话:药丸 = 那台电脑(焦点);点它 → K8 弹层 → 选云端(亲手选的,setDraftLocation)
    await page.evaluate(() => window.__forsionStore.getState().setActiveId(null))
    await page.waitForSelector('[data-run-location-picker]', { timeout: 10_000 }).catch(() => {})
    const pill0 = await page.evaluate(() => { const p = document.querySelector('[data-run-location-picker]'); return p ? { loc: p.getAttribute('data-run-location'), text: (p.textContent || '').trim() } : null })
    check('K7a:空白新对话上有「在哪运行」药丸,显示新会话会建在那台电脑上', !!pill0 && pill0.loc === `unit:${world.DESKTOP_UNIT}` && pill0.text.includes(DESKTOP_NAME), JSON.stringify(pill0))
    await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-k7a-pill-mac-${SHOT_TAG}.png`) })
    await tap(page.locator('[data-run-location-picker] button').first()).catch(() => {})
    await page.waitForSelector('[data-units-sheet] [data-run-row="home"]', { timeout: 10_000 }).catch(() => {})
    const sheetFromPill = await page.locator('[data-units-sheet]').count()
    await tap(page.locator('[data-units-sheet] [data-run-row="home"]')).catch(() => {})
    await page.waitForFunction(() => window.__forsionEngineTargets?.focusRef().kind === 'home', null, { timeout: 15_000 }).catch(() => {})
    await closeOverlays(page)
    await page.waitForFunction(() => document.querySelector('[data-run-location-picker]')?.getAttribute('data-run-location') === 'home', null, { timeout: 10_000 }).catch(() => {})
    const afterPick = await page.evaluate(() => ({ focus: window.__forsionEngineTargets.focusRef(), pill: document.querySelector('[data-run-location-picker]')?.getAttribute('data-run-location') ?? null }))
    check('K7a:药丸点开的是 K8「在哪运行」弹层;选云端后焦点 = 本端,药丸跟着变', sheetFromPill > 0 && afterPick.focus.kind === 'home' && afterPick.pill === 'home', JSON.stringify({ sheetFromPill, ...afterPick }))
    await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-k7a-pill-cloud-${SHOT_TAG}.png`) })

    // 焦点在云端:从分组里点开那条会话 → 注入 + 绑定(inject-on-open)→ 发一句要批的
    const reopen = async () => {
      await openLeft()
      await page.waitForSelector(rowSel, { timeout: 20_000 }).catch(() => {})
      const before = await page.evaluate(({ dsel, rsel }) => ({ leftOpen: !!document.querySelector('.mb-drawer--left.open'), row: !!document.querySelector(rsel), status: document.querySelector(dsel)?.getAttribute('data-device-status') ?? null }), { dsel: deviceSel, rsel: rowSel })
      if (!before.leftOpen && process.env.REMOTECHAIN_DEBUG_SHOTS) await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-k7a-debug-${Date.now()}-${SHOT_TAG}.png`) })
      // 行在抽屉的滚动区下方:先滚进视口再点(抽屉推开动画 / 刷新重排时一次点空 → 再点一次)
      for (let i = 0; i < 2; i++) {
        await page.locator(rowSel).first().scrollIntoViewIfNeeded().catch(() => {})
        await tap(page.locator(rowSel).first()).catch(() => {})
        const ok = await page.waitForFunction((s) => window.__forsionStore.getState().activeId === s, sid, { timeout: 8_000 }).then(() => true).catch(() => false)
        if (ok) break
      }
      await closeOverlays(page)
      return page.evaluate(({ s, before: b }) => {
        const st = window.__forsionStore.getState()
        const rec = st.sessions.find((x) => x.id === s)
        return { active: st.activeId === s, location: rec?.location ?? null, bound: window.__forsionEngineTargets.locationOf(s), focus: window.__forsionEngineTargets.focusRef(), before: b }
      }, { s: sid, before })
    }
    const r1 = await reopen()
    check('K7a:焦点在云端,从分组点开那台电脑上的会话 → 打开、打标 unit、绑在那台(焦点不动)', r1.active && r1.location?.kind === 'unit' && r1.location.unitId === world.DESKTOP_UNIT && r1.bound?.unitId === world.DESKTOP_UNIT && r1.focus.kind === 'home', JSON.stringify(r1))
    const homeRunsAt = home.seen.runs.length
    const ledgerAtK7 = world.hub.ledger.proxy.length
    await compose(page, questions.get(MARK3))
    await page.keyboard.press('Enter')
    await page.waitForSelector('.approval-card', { timeout: 30_000 }).catch(() => {})
    const card3 = await page.evaluate(() => { const c = document.querySelector('.approval-card'); return c ? { readonly: !!c.querySelector('[data-remote-readonly]'), preview: (c.querySelector('.approval-preview')?.textContent || '').slice(0, 80) } : null })
    check('K7a:重开后发的这句在那台电脑上起 run,审批卡到手机(远端只读)', !!card3 && card3.readonly && card3.preview.includes(MARK3), JSON.stringify(card3))
    await sleep(600)
    const approve3 = page.locator('.approval-card .approval-choices [data-choice="approve"]').first()
    if (await approve3.count()) await tap(approve3)
    await page.waitForFunction((m) => { const st = window.__forsionStore.getState(); return (st.messagesBySession[st.activeId] || []).some((x) => x.role === 'assistant' && x.status === 'done' && x.content.includes(m)) }, MARK3, { timeout: 45_000 }).catch(() => {})
    const k7Reqs = world.hub.ledger.proxy.slice(ledgerAtK7)
    const runPost3 = k7Reqs.find((x) => x.method === 'POST' && /^\/engine\/agent\/runs(\?|$)/.test(x.path))
    const apvPost3 = k7Reqs.find((x) => x.method === 'POST' && /^\/engine\/agent\/runs\/[^/]+\/approvals\//.test(x.path))
    const done3 = await page.evaluate((m) => { const st = window.__forsionStore.getState(); return (st.messagesBySession[st.activeId] || []).some((x) => x.role === 'assistant' && x.status === 'done' && x.content.includes(m)) }, MARK3)
    const run3 = runsOf(sid).at(-1) || null
    const res3 = run3 ? eventsOf(run3.id, ['approval_result']).at(-1)?.p ?? null : null
    check('K7a:run 与批准都经 hub 打那台电脑(带手机的票),云端引擎一条 run 都没收到;跑完结果回到手机',
      done3 && !!runPost3 && runPost3.unit === world.DESKTOP_UNIT && runPost3.callerUnit === phoneUnit && !!apvPost3 && apvPost3.unit === world.DESKTOP_UNIT && res3?.by?.via === 'tunnel' && home.seen.runs.length === homeRunsAt,
      JSON.stringify({ done: done3, run: runPost3 && { unit: runPost3.unit === world.DESKTOP_UNIT, caller: runPost3.callerUnit === phoneUnit }, approve: apvPost3 && apvPost3.unit === world.DESKTOP_UNIT, by: res3?.by ?? null, homeRuns: home.seen.runs.length - homeRunsAt }))
    await page.screenshot({ path: path.join(SHOT_DIR, `remotechain-k7a-remote-done-${SHOT_TAG}.png`) })

    // 离开(回空白新对话,焦点仍在云端)→ 再从分组重开 → 再发一句 → 仍是那台电脑
    await page.evaluate(() => window.__forsionStore.getState().setActiveId(null))
    await sleep(300)
    const r2 = await reopen()
    const ledgerAtK7b = world.hub.ledger.proxy.length
    const homeRunsAt2 = home.seen.runs.length
    await compose(page, questions.get(MARK4))
    await page.keyboard.press('Enter')
    await page.waitForFunction((m) => { const st = window.__forsionStore.getState(); return (st.messagesBySession[st.activeId] || []).some((x) => x.role === 'assistant' && x.status === 'done' && x.content.includes(m)) }, MARK4, { timeout: 45_000 }).catch(() => {})
    const runPost4 = world.hub.ledger.proxy.slice(ledgerAtK7b).find((x) => x.method === 'POST' && /^\/engine\/agent\/runs(\?|$)/.test(x.path))
    const done4 = await page.evaluate((m) => { const st = window.__forsionStore.getState(); return (st.messagesBySession[st.activeId] || []).some((x) => x.role === 'assistant' && x.status === 'done' && x.content.includes(m)) }, MARK4)
    check('K7a:离开再从分组重开(焦点仍在云端)→ 再发一句仍打那台电脑、结果回来;云端没收到', r2.active && r2.bound?.unitId === world.DESKTOP_UNIT && done4 && !!runPost4 && runPost4.unit === world.DESKTOP_UNIT && runPost4.callerUnit === phoneUnit && home.seen.runs.length === homeRunsAt2,
      JSON.stringify({ r2, done: done4, run: runPost4 && { unit: runPost4.unit === world.DESKTOP_UNIT, caller: runPost4.callerUnit === phoneUnit }, homeRuns: home.seen.runs.length - homeRunsAt2 }))
    await closeOverlays(page)

    // ── G1:发往 unit 目标的中继语法面请求全部带有效调用方票 ──
    const relayRe = /^\/(engine($|[/?])|unit\/remote-access($|\/request$))/
    const toDesktop = world.hub.ledger.proxy.filter((x) => x.unit === world.DESKTOP_UNIT)
    const grammar = toDesktop.filter((x) => relayRe.test(x.path))
    const bad = grammar.filter((x) => !x.callerHeader || x.callerUnit !== phoneUnit)
    check('G1:手机发往那台电脑的中继面请求全部带有效 X-Forsion-Caller(= 手机 unit)', grammar.length > 5 && bad.length === 0, `${grammar.length} 条,缺 / 错 ${bad.length} 条${bad.length ? ':' + bad.slice(0, 4).map((x) => `${x.method} ${x.path.slice(0, 60)}`).join(', ') : ''}`)
    const other = toDesktop.filter((x) => !relayRe.test(x.path))
    info('不在中继语法面的隧道请求(照设计匿名:unit/config、unit/host*)', `${other.length} 条:${[...new Set(other.map((x) => x.path.replace(/\?.*$/, '')))].join(', ')}`)
    check('中继面没有被 hub 拒掉的票(403 UNIT_CALLER_*)', !grammar.some((x) => x.rejected), grammar.filter((x) => x.rejected).map((x) => x.rejected).join(','))
    // 凭据不进页面:替身从不把凭据交给页面,这里查不出任何东西 —— 真证据在 mobile/scripts/unit-relay-emu.cjs(原生那半)
    const leaked = await page.evaluate(({ secret, cs }) => Object.values(localStorage).some((v) => (secret && v.includes(secret)) || (cs && v.includes(cs)) || v.includes('fuc1.')), { secret: native.identity?.secret || '', cs: native.identity?.callerSecret || '' })
    info('凭据不进页面 JS(本台架证不了:原生层是 Node 替身、从不把凭据交给页面;证据归 unit-relay-emu)', `localStorage 里${leaked ? '有 ← 查!' : '没有'}凭据串`)

    // ── G7:远程 run 的用量归属 ──
    // 本会话的 LLM 调用按 cacheKey(= sessionId,引擎给同会话请求的缓存路由键)认;同一台电脑上别的后台 run(Muse 等)不算
    const sessionCalls = world.hub.ledger.brain.filter((c) => c.cacheKey === sid)
    const mainCalls = sessionCalls.filter((c) => c.tools.includes('run_bash'))
    const phoneClient = String(input.client || '')
    check('G7:run 行 client = 手机的 mobile/<版本>(不是执行设备的 desktop/…)', /^mobile\//.test(phoneClient), phoneClient || '(空)')
    const tag = serverClientTag(SERVER_DIR)
    if (!tag) info('G7:server clientTag 判定(SKIP)', `找不到 ${SERVER_DIR || '(未指定 server 目录)'}/src/utils/clientTag.ts`)
    else check('G7:server 收这个 client 值(clientTagOf / usageClientTagOf 原样返回;否则生产「端」列落 NULL)', tag.clientTagOf(phoneClient) === phoneClient && tag.usageClientTagOf(phoneClient) === phoneClient, `${phoneClient} → clientTagOf ${tag.clientTagOf(phoneClient) ?? 'undefined'} / usageClientTagOf ${tag.usageClientTagOf(phoneClient) ?? 'undefined'}`)
    check('G7:远程 run 的每次 LLM 调用:账号 = 两台设备所属账号、client = 手机的 mobile/<版本>', mainCalls.length >= 2 && mainCalls.every((c) => c.user === world.USER && c.client === phoneClient), JSON.stringify(mainCalls.map((c) => ({ u: c.user, client: c.client }))))
    const head = (c) => text(((c.messages || []).find((x) => x.role === 'system') || c.messages?.[0])?.content).replace(/\s+/g, ' ').slice(0, 70)
    const has = (c, m) => JSON.stringify(c.messages || []).includes(m)
    const others = world.hub.ledger.brain.filter((c) => c.cacheKey !== sid || !c.tools.includes('run_bash'))
    info('本会话之外 / 无工具的 LLM 调用(标题 / Historian / Muse …)', JSON.stringify(others.map((c) => ({ u: c.user, client: c.client, key: c.cacheKey === sid ? 'this' : c.cacheKey ? 'other' : null, head: head(c) }))))
    check('G7:电脑上所有 LLM 调用都归本账号(不串到别的账号)', world.hub.ledger.brain.every((c) => c.user === world.USER), JSON.stringify([...new Set(world.hub.ledger.brain.map((c) => c.user))]))
    // localHistorian bills titles to the caller and background maintenance to Muse.
    const backgroundClient = 'muse/' + require('../../tangu-agent/package.json').version
    async function checkClients(label, mark, caller) {
      // Both are asynchronous and can finish after the run or the first file write.
      const tagged = re => world.hub.ledger.brain.filter(c => re.test(head(c)) && has(c, mark))
      const title = /^Write a title/
      const historian = /^You are the persistent background Historian/
      await until(() => tagged(title).length && tagged(historian).length, 10_000)
      const titles = tagged(title)
      const judges = tagged(historian)
      const matches = (calls, client) => calls.length > 0 && calls.every(c => c.user === world.USER && c.client === client)
      check(`G7 ${label}：标题沿用发起端，后台记忆处理按引擎版本记在 Muse 下`,
        matches(titles, caller) && matches(judges, backgroundClient),
        JSON.stringify({ titles: titles.map(c => c.client), judges: judges.map(c => c.client) }))
    }
    await checkClients('远程会话', MARK, phoneClient)
    // standalone 引擎是单用户(本机 'local',--user-id 缺省):远程调用方不会在引擎里长出第二个身份;agent = 手机选的(缺省 xyra)
    const slug = input.agentConfig?.agentSlug ?? input.agent_config?.agentSlug ?? null
    check('G7:run 归属本机引擎的单用户(local)、agent = 默认 xyra(远程调用方不在引擎里另起身份 / 串 agent)', runRow?.user_id === 'local' && (slug === null || slug === 'xyra'), JSON.stringify({ user: runRow?.user_id, slug }))

    // ── G7:记忆归属 —— 远程轮次一律不进长期记忆(代码闸),正对照证明探针看得见写入 ──
    const englog = () => { try { return fs.readFileSync(world.engineLog, 'utf8') } catch { return '' } }
    const remoteRoundLogged = await until(() => /第 1 轮来自远端设备,本轮不写长期记忆/.test(englog()), 20_000, 250)
    const remoteJudge = world.hub.ledger.brain.find((c) => /^You are the persistent background Historian/.test(head(c)) && has(c, '[Task: judge]') && has(c, MARK))
    check('G7:Historian 把远程会话的第 1 轮认作远端、不写长期记忆(日志)', !!remoteRoundLogged, remoteRoundLogged ? '' : `引擎日志里没有「来自远端设备」;historian 行:${englog().split('\n').filter((l) => /historian/i.test(l)).slice(-4).join(' ‖ ')}`)
    check('G7:这一轮判官照样被问到、假判官交出了含本次标记的记忆候选(闸在代码里,不在提示词)', !!remoteJudge, remoteJudge ? head(remoteJudge) : '没有含 MARK 的判官调用')
    // Check each write path with the real local engine. The first session only
    // produces a candidate. The second exercises the explicit memory and log tools.
    const agentsDir = path.join(world.home, 'agents')
    const startLocal = (id, message) => world.engineApi('/agent/runs', {
      method: 'POST', body: JSON.stringify({ session_id: id, model_id: 'k9-model', message, client: HOST_CLIENT }),
    })
    const rawStart = await startLocal(candidateSession, questions.get(RAW_MARK))
    const rawDone = await until(() => filesContaining(agentsDir, RAW_MARK).some(f => f.endsWith('.memory-raw.md')), 30_000, 300)
    check('G7 本机正对照：未调用 remember 时，Historian 候选写入 .memory-raw.md', !!rawDone, JSON.stringify({ start: rawStart.status, files: filesContaining(agentsDir, RAW_MARK) }))
    await checkClients('本机补记', RAW_MARK, HOST_CLIENT)
    const lstart = await startLocal(localSession, questions.get(LMARK))
    const localDone = await until(async () => {
      // 本机会话若有要批的(档位缺省),照本机用户批掉 —— 正对照只关心记忆写得进去
      const lp = world.delivery.pending().find((x) => x.sessionId === localSession)
      if (lp) await world.engineApi(`/agent/runs/${lp.runId}/approvals/${lp.id}`, { method: 'POST', body: JSON.stringify({ action: 'approve' }) })
      const hitsNow = filesContaining(agentsDir, LMARK)
      return hitsNow.some((f) => f.endsWith('MEMORY.md')) && runsOf(localSession).at(-1)?.status === 'done' && hitsNow.some((f) => /(^|\/)LOG\//.test(f)) ? hitsNow : null
    }, 30_000, 300)
    const lrun = runsOf(localSession).at(-1) || null
    check('G7 本机正对照：remember 写入 MEMORY.md，log_event 写入 LOG/', !!localDone, JSON.stringify({ start: lstart.status, run: lrun?.status, files: filesContaining(agentsDir, LMARK), remember: lrun ? String(eventsOf(lrun.id, ['tool_result']).find((e) => e.p.name === 'remember')?.p?.result ?? '(无)').slice(0, 80) : '(无 run)' }))
    await checkClients('本机主动记忆', LMARK, HOST_CLIENT)
    const remoteHits = [...new Set([...filesContaining(agentsDir, MARK), ...filesContaining(agentsDir, MARK2)])]
    check('G7:agents/** 下任何文件(MEMORY.md / .memory-raw.md / 工作笔记 …)都没有远程会话的标记', remoteHits.length === 0, remoteHits.join(', ') || `扫了 ${agentsDir}`)
    info('hub 收到的云端记忆 / 日志写入(standalone 记忆本机优先,结构上恒为 0,不作断言)', `${world.hub.ledger.memoryWrites.length} 条`)
    // Muse 是执行设备本机的后台 agent(不带远程污点,档位可能比远程上限宽):它的周期提示词里不许有远程会话的原话 —— 有 = 提示注入洗白
    // (P1 · M1A,原 G7 INFO)。本机正对照之后给 Muse 建一条此刻到期的 auto 日程,确定地起一个新周期(不赌开机 15s 那一轮落在哪儿);
    // 同一份提示词里:本机会话的标题 / 日志 / run.done 活动行都在(正对照:这些来源真的被读了),远程会话的标记与它的 run.done 行都不在。
    const around = (c, m) => { const j = JSON.stringify(c.messages); const i = j.indexOf(m); return j.slice(Math.max(0, i - 160), i + 40).replace(/\\n/g, ' ') }
    const museFrom = world.hub.ledger.brain.length
    const pad2 = (n) => String(n).padStart(2, '0')
    const nowD = new Date()
    const dueAt = `${nowD.getFullYear()}-${pad2(nowD.getMonth() + 1)}-${pad2(nowD.getDate())}T${pad2(nowD.getHours())}:${pad2(nowD.getMinutes())}`
    const entry = await world.engineApi('/agent/special/schedule/muse/entries', { method: 'POST', body: JSON.stringify({ name: 'K9 probe cycle', date: dueAt, auto: true, prompt: 'Harness check-in: reply briefly.' }) })
    const museCall = await until(() => world.hub.ledger.brain.slice(museFrom).find((c) => /^You are Muse/.test(head(c))), 45_000, 300)
    const muse = world.hub.ledger.brain.filter(c => /^You are Muse/.test(head(c)))
    check('G7 本机 Muse 调度启动了后台调用，全部归本机账号和引擎版本',
      entry.status >= 200 && entry.status < 300 && !!museCall && muse.every(c => c.user === world.USER && c.client === backgroundClient),
      JSON.stringify({ status: entry.status, scheduled: museCall?.client, clients: muse.map(c => c.client) }))
    const rs6 = `s=${sid.slice(0, 6)}`
    const ls6 = `s=${localSession.slice(0, 6)}`
    const museLeak = museCall ? [MARK, MARK2, rs6].filter((m) => has(museCall, m)) : []
    const musePos = museCall ? [LMARK, ls6].filter((m) => has(museCall, m)) : []
    check('G7:Muse 周期提示词里没有远程会话的原话(最近会话标题 / 日志摘要 / 活动尾部);本机会话的标题、日志与活动行照常在(正对照)',
      !!museCall && museLeak.length === 0 && musePos.length === 2,
      !museCall ? `建了到期日程(${entry.status})但 45s 内没有新的 Muse 周期`
        : museLeak.length ? `漏了 ${museLeak.join(', ')}:…${around(museCall, museLeak[0])}…`
          : `正对照 ${musePos.length}/2(${[LMARK, ls6].filter((m) => !musePos.includes(m)).join(', ') || '全在'})`)

    // ── P1 · M1A(原 KNOWN-GAP ①):附件对 host 模式的模型可见 —— 引擎把会话沙箱里的绝对路径拼在本轮用户消息第一行,
    //    台架扮的模型只从那一行拿路径(拿不到才退回自己 find,并在这里判红);路径须真在会话沙箱目录里、就是手机发的那份文件。
    const firstUser = (c) => text(c?.messages?.find(m => m.role === 'user' && text(m.content).includes(questions.get(MARK)))?.content)
    const seenPath = attachSeen.fromMessage || null
    const realSandbox = fs.realpathSync(world.sandboxDir)
    const inSandbox = !!seenPath && path.dirname(path.dirname(seenPath)) === realSandbox
    let seenBody = null
    try { seenBody = seenPath ? fs.readFileSync(seenPath, 'utf8') : null } catch { /* 读不到 = 不是那份文件 */ }
    check('host 模式的模型看得到手机发来的附件:本轮用户消息第一行 = 会话沙箱里那份附件的绝对路径(模型只凭它跑 run_bash)',
      inSandbox && seenBody === ATTACH_TEXT && !!mainCalls[0] && attachPathIn(firstUser(mainCalls[0])) === seenPath,
      seenPath ? `${path.relative(fs.realpathSync(world.out), seenPath)}${inSandbox ? '' : ' ← 不在会话沙箱目录'}${seenBody === ATTACH_TEXT ? '' : ' ← 内容不是手机发的'};host 工具 cwd = ${path.relative(world.out, world.workspace)}`
        : `本轮用户消息第一行没有附件路径(台架退回自己 find);首行:${JSON.stringify(firstUser(mainCalls[0]).split('\n')[0].slice(0, 120))}`)

    check('页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
    if (world.hub.ledger.unknown.length) info('hub 未实现的路由', JSON.stringify([...new Set(world.hub.ledger.unknown.map((x) => `${x.method} ${x.path}`))]))
    console.log(`screenshots → ${SHOT_DIR}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    await world.close({ keep: results.some((r) => !r.ok) })
    home.close()
  }
  const failed = results.filter((r) => !r.ok)
  const passLine = `${results.length - failed.length}/${results.length} 通过${NEGCTL ? `(负对照 ${NEGCTL}:期望有红)` : ''}`
  if (failed.length) { console.log(`\n${passLine}`); process.exit(1) }
  if (gaps.length) {
    console.log(`\n${passLine};M1 exit criteria NOT met(${gaps.length} KNOWN-GAP:${gaps.join(';')})—— 退出码 2`)
    process.exit(2)
  }
  console.log(`\n${passLine};无 KNOWN-GAP`)
  process.exit(0)
}

main().catch((e) => { console.error('✗', e?.stack || e); process.exit(1) })
