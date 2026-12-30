// v4 统一编辑器的**写盘安全**仪器(评审 2026-09-27 波次 0a:G1-01 / D-03 / D-04)。
//
//  G 组(`?upage&udual`,同窗同一篇两个生产实例 A/B = 双标签 / 分屏 / Mini):
//   G1 A 打字 → B 回灌看得见 · G2 B 再打字 → A 的字没丢 · G3 再交替一轮零冲突零副本
//   G4 insertMarkdown 落进一个实例 → 另一个接着打字,两边内容都在盘上
//   G5 insertMarkdown 后**立刻**在另一个实例打字(真并发):要么都在盘上,要么被盖的那版进了冲突副本 + error 提示
//   G6 B 打一个字就关(卸载冲洗)→ 字落盘、A 回灌看得见、先前谁的字都没丢
//   G9 分栏笔记:A 跨列挪块 → B 回灌后结构与盘上一致,B 失焦不写回旧布局(块不跳回、零冲突副本)
//   G7 停手后 3s 写盘次数不再增长(两个实例互相规范化 = 乒乓写)
//  C 组(CAS,writeTextFile 带基线指纹):
//   C1 盘上被别的窗口悄悄改了(回灌通知还在路上)、改的正是本地在打的那一行 → 本地有改动的写被拒 → 盘上那版进冲突副本 + 本地版落盘
//   C1m(2026-11-14)同上,但别处改的是**另一段** → 三方合并:两边的字都在盘上、编辑器里看得见别处那段,零副本零 error,
//      只有一条不带级别的「已合并」提示
//   C1s(Codex 复核 P0)合并落在编辑器监听器的 200ms 防抖窗里:合并前那一击排着的回调拿的是旧 doc,
//      不许把合并进来的那段抹掉(之后写盘照样两边都在、零副本)
//   C2 同上但本实例**没有用户改动**(只是编辑器规范化)→ 让位回灌,盘上那版原样保留、零副本
//   C3 陈旧且没改动的 B 被关掉 → 不许拿旧全文盖掉盘上新版(卸载冲洗的 isPristine 闸)
//  D 组(D-03 打字中外部改动):外部改的正是本地在打的那一行,100ms / 600ms / 连续打字中 fire → 本地胜 + 冲突副本 = 外部那版
//   + error 提示带「打开副本」;Dm1–Dm3(2026-11-14)外部改的是**另一段** → 三方合并:两边的字都在盘上、编辑器里看得见,
//   零副本零 error,一条「已合并」提示;
//   负对照:已落盘后 fire / 没改动时 fire → 照常回灌、零副本零提示
//   假冲突(返修 B1,盘上没离开本实例基线):D6 打字中 fire 原样内容 · D7 标题回车改名后立刻打正文 ·
//   D8 在途自写(盘先落 ack 晚回,`__upage.writeLagMs`)的回声 × 接着打字 → 一律零副本零提示、字照常落盘
//  X 组(回灌 × 表格):外部整篇改写时表格里改到一半的单元格 / 删一行同时改相邻行 —— 替换区间跨单元格时 PM 会补结构,
//   一张表断成两张、整行右移。每种改法各跑三种页面状态:没动过 / 别处有未落盘的字 / 同一行有未落盘的字
//   X0 没动过也不打字:盘上逐字节还是外部那版,零写;X1 编辑器里的表格与外部那版逐格一致、每行列数 = 表头;X2 光标在表格未改的格里时不被甩走
//   X3 回灌后接着打字逼出一次写盘:盘上每张表仍逐格一致
//  F 组(D-04 写失败):F1 首次失败即提示 + 页面「未保存」条 · F2 退避自动重试 · F3 online 信号立刻补写、条消失
//   F4 失败中切走 → 草稿进本机、盘上不被覆盖 → 切回出「恢复草稿」条,点了才写 · F5 草稿 = 盘上内容时静默删掉
//   F6 离开确认只在非 Electron 宿主、且真有写不进去的内容时拦 · F7 失败存草稿后又打字、重试成功 → 旧草稿删掉
//   F8/F9 失败中把改动撤回到盘上那版(恢复信号到达 / 没等重试就切走)→ 条收掉、旧草稿删掉、切回不提示恢复
//   F10 同上、随后外部改动被回灌采纳(收口 N-4)→ 条收掉、旧草稿删掉
//   F11 改名 IPC 窗口里打字(收口 N-5)→ 退休实例卸载不在旧路径留孤儿草稿,同名新笔记不误弹恢复
//  H 组(评审 G1-02,同篇多开的**路由**:按路径的操作落到最近用过的实例,不是第一个登记的):
//   H1 焦点在 B:insertMarkdown 进 B、焦点留在 B、大纲给 B 的标题、跳转落在 B;焦点回 A 后插入改进 A
//   H2 `&udrop` 宿主拖入(镜像 EditorScope 的 onDrop,走本宿主的 filesRef):A 刚用过、文件拖进 B → 插进 B 的落点
//   H3 fm 补丁:A 有未落盘的字、B 是最近用过的 → 新属性与 A 的字都在盘上,零冲突副本零提示,两边都看得见新属性
//   H4 A 标题回车改名、B 同篇跟着改指(先挂上):「进入正文」由 A 认领,接着打的字进 A、焦点在 A
//   H5 两边都有未落盘的字时被别处改名:新路径上两份草稿分槽保存,A / B 各自恢复出自己的那份
//   H6 fm 补丁 × 跟随者**自己也有未落盘的 fm 改动**(Codex 复核 P0):它那笔 fm 不许被当成外来补丁豁免 ——
//      要么落盘、要么进冲突副本,绝不静默消失;新属性与写者的字同理
//   H7 草稿槽位的归属(Codex 复核 P1):B 还开着时它槽里的草稿不许被 A 读到(A 重挂不出恢复条);
//      主人已不在的孤槽照旧提示给 A,A 丢弃只删那一格,B 的草稿原样留着
//  W 组(Codex 复核 inst P0-2,在途 CAS 写 × 别处删除):写已发出(`__upage.casDelayMs` 造在途)、随后文件被删而删除通知还没到 ——
//   W1 旧路径不被重建;没落盘的全文另存为冲突副本、提示点名副本;之后接着打的字不写旧路径,删除通知随后到(retire)时把它们另存一份
//  V 组(评审 G2-08,离场即时落盘):打字后(防抖窗内)visibilitychange→hidden / pagehide / freeze / Cordova pause / 窗口失焦
//   → 150ms 内落盘(不等 800ms);V6 盘上被悄悄改过(无回灌通知)时隐藏 → 走 CAS:盘上那版进冲突副本、本地版落盘,绝不裸写;
//   V7 失焦节流:1s 内第二次失焦不重复写;V8 没有改动时隐藏 → 零写
//   V9(Codex 复核 inst P2-4)节流窗内的失焦不被吞:当场同步存草稿(含最新的字),窗口一过补写落盘(早于防抖到点)
//  L 组(在途自写 × 撤回,返修 R1;`__upage.writeLagMs` 造「盘先落、ack 晚回」):写在路上时用户把字删回旧基线 ——
//   L1 接着切走(卸载冲洗)→ 撤回落盘;两发写之间本机草稿一直在(前一发的 ack 不许删掉比它新的草稿)、零提示
//   L2 停在原页(schedule)→ 撤回同样落盘
//  T 组(连续打字期间崩溃不丢字,typingDraft.ts):字与字间隔 80ms(短于监听防抖)连打约 5 秒 ——
//   T1 打字没停手时草稿照样一跳跳地存(不随按键重置),每一份都盖住了当时盘上没有的字;同一份基线的规范化只算一次
//      (判定不看机器快慢:机器忙、中途卡顿超过约 1 秒时正常写盘照写,断言按每次存草稿那一刻的盘上内容算)
//   T2 「崩溃」:只带着某一刻的本机草稿和那一刻的盘重开 → 出「恢复草稿」条,点了字就回来
//   T3 停手后照常落盘,打字途中存的草稿随之删掉(没有过时草稿留下误弹恢复)
//   T4 重开后「恢复草稿」条还没决定时接着连打 → 那份旧草稿不被连打节拍盖掉
//   T5 输入法组字(CDP Input.imeSetComposition)跨过到点:组字中一份草稿都不存;提交(Input.insertText)后下一跳存的是提交后的字
//   T7 组字中途停顿 3 秒以上(跨过正常防抖写):盘上与每一发写都没有半截拼音;提交后在防抖节奏内落盘,组字前打的字也在
//   T8a 组字中途窗口失焦:当场存本机草稿(含组字前的字),盘上不写拼音;提交后照常落盘、草稿删掉
//   T8b 组字中途页面隐藏:照旧马上写(之后进程随时可能没了,计时器未必再跑),组字前的字当场落盘;提交后改回提交的字
//   T10 源码模式(textarea)组字中途停顿:盘上不写拼音,提交后落盘
//   T11 组字刚好在防抖写到点前结束(提交后的正文还没报上来):到点不写拼音
//   T9 组字结束而文档没变(提交的就是组字串):监听器不再报,推后的那发写自己补上
//   T6 两个窗口(同源共享 localStorage,槽位号相同):B 失焦存下的更新的字在格子里时,A 的连打节拍不许盖掉它
//  CPU_THROTTLE=4 跑:CDP 把页面 CPU 放慢 4 倍(负载下的稳定性自查)
//
// 用法:npm run check:unifiedcas(= node scripts/e2e-editor.cjs --check=unifiedcas;worktree 里设 HARNESS_URL)
const fs = require('fs'), os = require('os'), path = require('path')
const { chromium } = require('playwright-core')
const platformKey = require('./lib/platform-keys.cjs')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse())
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(p)) return p
    }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

const URL = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const PM = '.unified-body .ProseMirror'
const only = (process.env.ONLY || '').split(',').filter(Boolean) // ONLY=G,C 只跑这几组(调试用)
const results = []
const record = (name, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function open(browser, seed, flags = '', context = null) {
  const p = await (context ?? browser).newPage(context ? undefined : { locale: 'zh-CN', viewport: { width: 1200, height: 1100 } })
  if (Number(process.env.CPU_THROTTLE) > 1) await (await p.context().newCDPSession(p)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU_THROTTLE) })
  p.errs = []
  p.on('pageerror', (e) => { p.errs.push(e.message); console.log('[pageerror]', e.message) })
  // 从第一帧就收 toast(挂载补读、首次失败都可能很早)
  await p.addInitScript(() => {
    window.__toasts = []
    window.addEventListener('amadeus:toast', (e) => window.__toasts.push({ ...e.detail, action: e.detail.action ? { label: e.detail.action.label } : undefined, run: e.detail.action?.run }))
  })
  await p.goto(`${URL}?upage${flags}&useed=${encodeURIComponent(seed)}`, { waitUntil: 'domcontentloaded' })
  await p.waitForSelector(PM, { timeout: 60000 })
  if (flags.includes('udual')) await p.waitForFunction((s) => document.querySelectorAll(s).length === 2, PM, { timeout: 60000 })
  await p.waitForFunction(() => !!window.__upage.lifecycle, null, { timeout: 20000 })
  await p.waitForTimeout(500)
  return p
}

/** 在第 idx 个实例(0=A 主实例,1=B)里把光标放到 text 之后并聚焦(直驱 PM 选区,不靠坐标)。 */
async function caretAfter(p, idx, text) {
  const ok = await p.evaluate(([idx, text]) => {
    const view = (idx ? window.__upage.probe2 : window.__upage.probe).view()
    let found = -1
    view.state.doc.descendants((node, pos) => {
      if (found >= 0) return false
      if (node.isText) { const i = node.text.indexOf(text); if (i >= 0) { found = pos + i + text.length; return false } }
      return true
    })
    if (found < 0) return false
    let proto = Object.getPrototypeOf(view.state.selection)
    while (Object.getPrototypeOf(proto) && Object.getPrototypeOf(proto) !== Object.prototype) proto = Object.getPrototypeOf(proto)
    view.focus()
    view.dispatch(view.state.tr.setSelection(proto.constructor.near(view.state.doc.resolve(found))))
    return true
  }, [idx, text])
  if (!ok) throw new Error(`caretAfter: 实例 ${idx} 里找不到「${text}」`)
}
async function typeIn(p, idx, after, str) {
  await caretAfter(p, idx, after)
  await p.keyboard.type(str)
}
const disk = (p) => p.evaluate(() => window.__upage.vault.get('Unified.md'))
const copies = (p) => p.evaluate(() => [...window.__upage.vault.entries()].filter(([k]) => / \(conflict \d{4}-\d{2}-\d{2} \d{4}\)(-\d+)?\.md$/.test(k)))
const toasts = (p) => p.evaluate(() => window.__toasts.map(({ run, ...t }) => t))
const domText = (p, idx) => p.evaluate(([s, idx]) => document.querySelectorAll(s)[idx]?.innerText ?? '', [PM, idx])
const writeCount = (p) => p.evaluate(() => window.__upage.writes.length)
const draftKeys = (p) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('amadeus.unsavedDraft:')))
/** 记下本页每一次存 / 删草稿那一刻:正文、当时盘上那版、已落盘次数、时刻(Date.now,跨页可比)。 */
const recordDrafts = (p) => p.evaluate(() => {
  window.__drafts = []
  const proto = Storage.prototype
  const set = proto.setItem, rm = proto.removeItem
  const mine = (k) => String(k).startsWith('amadeus.unsavedDraft:')
  proto.setItem = function (k, v) {
    if (mine(k)) window.__drafts.push({ op: 'set', at: Date.now(), key: k, raw: v, text: JSON.parse(v).text, disk: window.__upage.vault.get('Unified.md') ?? null, writes: window.__upage.writes.length })
    return set.call(this, k, v)
  }
  proto.removeItem = function (k) {
    if (mine(k)) window.__drafts.push({ op: 'rm', at: Date.now(), key: k, writes: window.__upage.writes.length })
    return rm.call(this, k)
  }
})
const draftLog = (p) => p.evaluate(() => window.__drafts)

async function groupG(browser) {
  const p = await open(browser, '# 标题\n\n第一段。\n\n## 小节\n\n第二段。\n', '&udual')
  await typeIn(p, 0, '第一段。', 'AAA')
  await wait(1800)
  let d = await disk(p)
  record('G1 A 打字落盘 → B 回灌看得见(同窗同篇通知)', d.includes('AAA') && (await domText(p, 1)).includes('AAA'), JSON.stringify(d))

  await typeIn(p, 1, '第二段。', 'BBB')
  await wait(1800)
  d = await disk(p)
  record('G2 B 再打字:A 的字没被 B 的旧全文盖掉,A 也看得见 B 的字', d.includes('AAA') && d.includes('BBB') && (await domText(p, 0)).includes('BBB'), JSON.stringify(d))

  await typeIn(p, 0, 'AAA', 'CCC')
  await wait(1800)
  await typeIn(p, 1, 'BBB', 'DDD')
  await wait(1800)
  d = await disk(p)
  const c3 = await copies(p)
  const t3 = await toasts(p)
  record('G3 再交替一轮:全部在盘上,零冲突副本零提示', ['AAA', 'BBB', 'CCC', 'DDD'].every((x) => d.includes(x)) && c3.length === 0 && t3.length === 0, JSON.stringify({ d, copies: c3.length, toasts: t3.length }))

  // G4:插件块表面 / 模板的写口(按路径路由,落进哪个实例由 lifecycle 定 —— 那条路由是 G1-02,本组不管)
  const target = await p.evaluate(() => {
    window.__upage.lifecycle.unifiedInsertMarkdown('Unified.md', 'INSERTED', 'end')
    const eds = document.querySelectorAll('.unified-body .ProseMirror')
    return eds[0].innerText.includes('INSERTED') ? 0 : eds[1].innerText.includes('INSERTED') ? 1 : -1
  })
  await wait(1800)
  const other = target === 0 ? 1 : 0
  await typeIn(p, other, 'DDD', 'EEE')
  await wait(1800)
  d = await disk(p)
  record('G4 insertMarkdown 落进一个实例,另一个接着打字:两边内容都在盘上', target >= 0 && d.includes('INSERTED') && d.includes('EEE') && (await domText(p, target)).includes('EEE'), JSON.stringify({ target, d }))

  // G5:真并发 —— insertMarkdown 刚落进 X,100ms 内另一个实例就开始打字(X 的防抖写 800ms 后才落,那时对面正有未落盘编辑)
  const t5 = await p.evaluate(() => {
    window.__upage.lifecycle.unifiedInsertMarkdown('Unified.md', 'RACE1', 'end')
    const eds = document.querySelectorAll('.unified-body .ProseMirror')
    return eds[0].innerText.includes('RACE1') ? 0 : 1
  })
  await wait(100)
  await typeIn(p, t5 === 0 ? 1 : 0, 'EEE', 'FFF')
  await wait(3500)
  d = await disk(p)
  const c5 = await copies(p)
  const tt5 = await toasts(p)
  const bothOnDisk = d.includes('RACE1') && d.includes('FFF')
  const loserInCopy = d.includes('FFF') && c5.some(([, v]) => v.includes('RACE1')) && tt5.some((t) => t.level === 'error' && t.action)
  record('G5 真并发:两边都在盘上,或被盖的那版进了冲突副本 + error 提示(不静默丢)', bothOnDisk || loserInCopy, JSON.stringify({ bothOnDisk, loserInCopy, copies: c5.map(([k]) => k), toasts: tt5.length }))

  // G6:B 打一个字立刻关掉(卸载冲洗)
  await typeIn(p, 1, 'FFF', 'Z')
  await p.evaluate(() => window.__upage.unmountB())
  await wait(1800)
  d = await disk(p)
  const aText = await domText(p, 0)
  const allKept = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFFZ'].every((x) => d.includes(x))
  record('G6 B 带未落盘编辑被关:字落盘、A 回灌看得见、先前谁的字都没丢', allKept && aText.includes('FFFZ'), JSON.stringify({ d, aHasZ: aText.includes('FFFZ') }))

  const w0 = await writeCount(p)
  await wait(3000)
  const w1 = await writeCount(p)
  record('G7 停手 3s 写盘次数不再增长(无实例间乒乓写)', w1 === w0, JSON.stringify({ w0, w1 }))
  record('G8 全程无运行时异常', p.errs.length === 0, p.errs.slice(0, 2).join(' | '))
  await p.close()
}

/** G9:分栏笔记双开,A 把块从右列挪到左列 → B 回灌后的结构与盘上一致,B 失焦零写。
 *  回灌的替换区间若跨过列边界,PM 会补结构多塞一列;B 失焦冲洗会把错的布局写回,A 的块随之跳回并出冲突副本。 */
async function groupG9(browser) {
  const seed = ['---', 'amadeus_schema: amadeus.page/4',
    'amadeus_layout: {"v":4,"rows":[{"columns":[{"refs":["g0"],"width":1},{"refs":["g1"],"width":1}],"tail":"g2"}]}',
    '---', '开头段。', '', '<!-- a g0 -->', '', '左一。', '', '左二。', '', '<!-- a g1 -->', '', '右一。', '', '挪动段。', '', '', '', '右二。', '',
    '<!-- a g2 -->', '', '行后段。', ''].join('\n')
  const p = await open(browser, seed, '&udual')
  const cols = (idx) => p.evaluate((idx) => {
    const out = []
    ;(idx ? window.__upage.probe2 : window.__upage.probe).view().state.doc.descendants((n) => {
      if (n.type.name !== 'amadeusColumnCell') return true
      const kids = []
      n.forEach((k) => kids.push(k.textContent))
      out.push(kids)
      return false
    })
    return out
  }, idx)
  await p.evaluate(() => {
    const view = window.__upage.probe.view()
    const cells = []
    let moved = null
    view.state.doc.descendants((n, pos) => {
      if (n.type.name === 'amadeusColumnCell') cells.push([n, pos])
      if (n.type.name === 'paragraph' && n.textContent === '挪动段。') moved = [n, pos]
      return true
    })
    const at = cells[0][1] + cells[0][0].nodeSize - 1
    const from = moved[1] + moved[0].nodeSize
    view.dispatch(view.state.tr.insert(at, moved[0]).delete(from, from + moved[0].nodeSize))
  })
  const want = JSON.stringify([['左一。', '左二。', '挪动段。'], ['右一。', '', '右二。']])
  await wait(1800)
  const b = await cols(1)
  record('G9 跨列挪块:另一实例回灌后仍是两列、块在新位置', JSON.stringify(b) === want, JSON.stringify(b))
  const n = await writeCount(p)
  await p.evaluate(() => window.dispatchEvent(new Event('blur')))
  await wait(1800)
  const a = await cols(0)
  const n2 = await writeCount(p), c = await copies(p), t = await toasts(p)
  record('G9 失焦后:块不跳回,零写零冲突副本零提示', JSON.stringify(a) === want && n2 === n && c.length === 0 && t.length === 0, JSON.stringify({ a, writes: n2 - n, copies: c.length, toasts: t.length }))
  await p.close()
}

/** 编辑器 doc 里的全部表格,逐格文字。 */
const docTables = (p) => p.evaluate(() => {
  const out = []
  window.__upage.probe.view().state.doc.descendants((n) => {
    if (n.type.name !== 'table') return true
    const rows = []
    n.forEach((r) => { const cells = []; r.forEach((c) => cells.push(c.textContent)); rows.push(cells) })
    out.push(rows)
    return false
  })
  return out
})
/** markdown 里的全部表格,逐格文字(分隔行不算,夹具里没有转义竖线)。 */
const mdTables = (md) => {
  const out = []
  let cur = null
  for (const line of md.split('\n')) {
    if (!line.startsWith('|')) { cur = null; continue }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim())
    if (!cur) out.push(cur = [])
    if (!cells.every((x) => /^:?-+:?$/.test(x))) cur.push(cells)
  }
  return out
}

async function groupX(browser) {
  const A = ['| 水果 | 味道 | 产季 |', '|---|---|---|', '| 苹果(红) | 脆甜,耐放 | 【空】 |', '| 香蕉 | 软糯香浓 | 【空】 |', '| 橙子 | 酸甜多汁 | 【空】 |']
  const B = ['| 鸟名 | 颜色 | 栖息地 | 食物 |', '|---|---|---|---|', '| 【空一】 | 【空二】 | 【空】 | 【空】 |', '| **麻雀** | 褐色 | 屋檐,灌木 | 草籽、小虫 |', '| **翠鸟** | 蓝绿 | 河岸,溪边 | 小鱼、小虾 |']
  const page = (t, tail = ['紧跟的一段。']) => ['# 表格', '', '开头段。', '', ...t, '', ...tail.flatMap((x) => [x, '']), '## 小节', '', '结尾段。', ''].join('\n')
  const swap = (t, i, line) => t.map((x, k) => (k === i ? line : x))
  const kinds = [
    { name: '改一行两格(格尾加字 + 换整格)', base: A, ext: swap(A, 2, '| 苹果(红) | 脆甜,耐放;适合做派 | 九月 |'), keep: '软糯香', row: '苹果(红)' },
    { name: '改每行 + 加一行 + 删掉表后那段', base: A, ext: [A[0], A[1], '| 苹果(红) | 脆甜,耐放;适合做派 | 九月 |', '| 香蕉 | 软糯香浓;怕冷 | 全年 |', '| 橙子 | 酸甜多汁 | 冬天 |', '| 柿子 | 涩味要先去掉 | 十月 |'], tail: [], keep: '软糯香', row: '苹果(红)' },
    { name: '改每行末格', base: A, ext: A.map((l, i) => (i < 2 ? l : l.replace('【空】', `${i} 月`))), keep: '软糯香', row: '苹果(红)' },
    { name: '删一行 + 改下一行第 2 格', base: B, ext: swap(B, 3, '| **麻雀** | 灰色、褐色 | 屋檐,灌木 | 草籽、小虫 |').filter((_, i) => i !== 2), keep: '河岸', row: '褐色' },
    { name: '插一行 + 改上一行', base: B, ext: [...swap(B, 3, '| **麻雀** | 灰色 | 屋檐,灌木 | 草籽 |').slice(0, 4), '| **喜鹊** | 黑白 | 高树 | 杂食 |', B[4]], keep: '河岸', row: '褐色' },
    { name: '加一列', base: A, ext: A.map((l, i) => l + (i === 0 ? ' 备注 |' : i === 1 ? '---|' : ` 注${i} |`)), keep: '软糯香', row: '苹果(红)' },
    { name: '删一列', base: A, ext: A.map((l) => l.split('|').filter((_, i) => i !== 2).join('|')), keep: '香蕉', row: '苹果(红)' },
  ]
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const strip = (tables) => tables.map((t) => t.map((r) => r.map((c) => c.replace(/\*\*/g, ''))))
  // 不传 context 时 open() 给每页单独一个浏览器上下文(localStorage 不共享),可以并行
  await Promise.all(kinds.map(async (k) => {
    const EXT = page(k.ext, k.tail)
    const onDisk = mdTables(EXT) // 盘上连粗体记号一起比;编辑器里比纯文字
    const want = strip(onDisk)
    {
      const p = await open(browser, page(k.base))
      await caretAfter(p, 0, k.keep)
      await p.evaluate((t) => window.__upage.fire('Unified.md', t), EXT)
      await wait(2000)
      const got = await docTables(p)
      record(`X1 ${k.name} · 没动过:编辑器里的表与外部那版逐格一致`, same(got, want), same(got, want) ? '' : JSON.stringify(got))
      // 没人动过的页面不该把外部那版写回去,更不该写回一份改过样的
      const idle = await disk(p)
      const n = await writeCount(p)
      record(`X0 ${k.name} · 没动过也不打字:盘上逐字节还是外部那版,零写`, idle === EXT && n === 0, idle === EXT ? `writes=${n}` : idle)
      await p.keyboard.type('QQ')
      await wait(1800)
      const near = await p.evaluate(() => window.__upage.probe.view().state.selection.$head.parent.textContent)
      record(`X2 ${k.name} · 没动过:光标留在原来那格`, near.includes(k.keep + 'QQ'), near)
      const d = await disk(p)
      const dt = mdTables(d.replace('QQ', ''))
      record(`X3 ${k.name} · 没动过:接着打字落盘后表格没坏,零副本`, d.includes('QQ') && same(dt, onDisk) && (await copies(p)).length === 0, same(dt, onDisk) ? '' : d)
      await p.close()
    }
    {
      const p = await open(browser, page(k.base))
      await typeIn(p, 0, '结尾段。', '本地')
      await wait(100)
      await p.evaluate((t) => window.__upage.fire('Unified.md', t), EXT)
      await wait(3000)
      const d = await disk(p)
      const got = await docTables(p)
      const dt = mdTables(d)
      record(`X1 ${k.name} · 别处有未落盘的字:编辑器与盘上的表都与外部那版一致,本地的字在,零副本`,
        same(got, want) && same(dt, onDisk) && d.includes('结尾段。本地') && (await copies(p)).length === 0, same(got, want) && same(dt, onDisk) ? '' : d)
      await p.close()
    }
    {
      const p = await open(browser, page(k.base))
      await typeIn(p, 0, k.row, '本地')
      await wait(100)
      await p.evaluate((t) => window.__upage.fire('Unified.md', t), EXT)
      await wait(3000)
      const d = await disk(p)
      const c = await copies(p)
      const mine = mdTables(page(k.base).replace(k.row, k.row + '本地'))
      const got = await docTables(p)
      record(`X1 ${k.name} · 同一行有未落盘的字:编辑器与盘上都是完整的本地版,外部那版原样进冲突副本`,
        same(mdTables(d), mine) && same(got, strip(mine)) && c.length === 1 && c[0][1] === EXT, JSON.stringify({ d, copies: c.map(([n]) => n) }))
      await p.close()
    }
  }))
}

async function groupC(browser) {
  // C1:本地有改动 + 盘上被悄悄改过(另一个窗口的写,externalChange 还在路上),改的正是本地在打的那一行 → 合不拢
  {
    const p = await open(browser, '# T\n\n甲段。\n\n乙段。\n')
    await p.evaluate(() => window.__upage.vault.set('Unified.md', '# T\n\n甲段。\n\n乙段。别处写的\n'))
    await typeIn(p, 0, '乙段。', '本地')
    await wait(1800)
    const d = await disk(p)
    const c = await copies(p)
    const t = await toasts(p)
    const rejects = await p.evaluate(() => window.__upage.casRejects.length)
    record('C1 CAS 拒掉陈旧写 → 盘上那版进冲突副本 + error 提示,本地版随后落盘',
      rejects >= 1 && d.includes('乙段。本地') && c.length === 1 && c[0][1].includes('别处写的') && t.some((x) => x.level === 'error' && x.action?.label),
      JSON.stringify({ rejects, d, copies: c.map(([k, v]) => [k, v]), toasts: t.length }))
    await p.close()
  }
  // C1m(2026-11-14):同上,但别处改的是另一段 → CAS 拒写后三方合并,两边的字都留下,不出副本
  {
    const p = await open(browser, '# T\n\n甲段。\n\n乙段。\n')
    await p.evaluate(() => window.__upage.vault.set('Unified.md', '# T\n\n甲段。别处写的\n\n乙段。\n'))
    await typeIn(p, 0, '乙段。', '本地')
    await wait(1800)
    const d = await disk(p)
    const c = await copies(p)
    const t = await toasts(p)
    const rejects = await p.evaluate(() => window.__upage.casRejects.length)
    const dom = await domText(p, 0)
    record('C1m CAS 拒写、别处改的是另一段 → 三方合并:两边的字都在盘上与编辑器里,零副本零 error,一条「已合并」提示',
      rejects >= 1 && d === '# T\n\n甲段。别处写的\n\n乙段。本地\n' && c.length === 0 && dom.includes('别处写的') && dom.includes('乙段。本地') &&
        !t.some((x) => x.level === 'error') && t.filter((x) => !x.level && /合并/.test(x.text)).length === 1,
      JSON.stringify({ rejects, d, copies: c.map(([k]) => k), toasts: t.map((x) => [x.level, x.text]) }))
    await p.close()
  }
  // C1s(Codex 复核 P0):一击之后立刻冲洗 —— CAS 拒写、合并都发生在这一击的监听器回调(防抖 200ms)之前。
  // Milkdown 的监听器跳过合并那个不进撤销栈的事务,随后回调报的是这一击时的 doc(有 Z、没有别处那段)。
  {
    const p = await open(browser, '# T\n\n甲段。\n\n乙段。\n')
    await p.evaluate(() => window.__upage.vault.set('Unified.md', '# T\n\n甲段。别处写的\n\n乙段。\n'))
    const ok = await p.evaluate(async () => {
      const view = window.__upage.probe.view()
      let at = -1
      view.state.doc.descendants((node, pos) => {
        if (at >= 0) return false
        if (node.isText) { const i = node.text.indexOf('乙段。'); if (i >= 0) { at = pos + i + 3; return false } }
        return true
      })
      if (at < 0) return false
      view.dispatch(view.state.tr.insertText('Z', at)) // 一次普通的用户输入(进撤销栈 → 监听器排上回调)
      await window.__upage.probe.flush()
      return true
    })
    await wait(2500)
    const d = await disk(p)
    const c = await copies(p)
    const dom = await domText(p, 0)
    record('C1s 合并落在监听器防抖窗里:排着的旧 doc 回调不抹掉合并进来的那段,盘上两边都在、零副本',
      ok && d === '# T\n\n甲段。别处写的\n\n乙段。Z\n' && c.length === 0 && dom.includes('别处写的'),
      JSON.stringify({ ok, d, copies: c.map(([k]) => k) }))
    await p.close()
  }
  // C2:本实例没有用户改动(只是编辑器把 __粗__ 规范化成 **粗**)。
  // D-18 起未编辑的块逐字写回,LF 源打开后 flush 已不再产生规范化写;用**行尾混杂**的源(逐字对含 CR 的来源整体关闭,
  // 统一写成 LF)造出「只是规范化」的那一发写,CAS 拒写 → isPristine → 让位回灌这条路径照旧要钉住。
  // ⚠️ 不能再用纯 CRLF:D-19 起纯 CRLF 在磁盘边界归一成 LF、写回还原,逐字照常生效,flush 不再有规范化写。
  {
    const p = await open(browser, '# T\r\n\r\n__粗__ 与 _斜_\n')
    const X = '# T\n\n__粗__ 与 _斜_ 别处追加\n'
    await p.evaluate((X) => window.__upage.vault.set('Unified.md', X), X)
    await p.evaluate(() => window.__upage.probe.flush()) // 规范化写:syncFromEditor 让 body ≠ 基线
    await wait(1500)
    const d = await disk(p)
    const c = await copies(p)
    // 回灌之后编辑器会把 `__粗__` 规范化写回(这是既有的回灌行为,不是本组要管的)—— 判据只看「别处那版的内容还在盘上」。
    record('C2 没有用户改动的 CAS 拒写 → 让位回灌:别处那版的内容留在盘上、零副本零提示、编辑器显示新内容',
      d.includes('别处追加') && c.length === 0 && (await toasts(p)).length === 0 && (await domText(p, 0)).includes('别处追加'), JSON.stringify({ d, copies: c.length }))
    await p.close()
  }
  // C3:陈旧且没改动的 B 被关掉
  {
    const p = await open(browser, '# T\n\n__粗__ 与 _斜_\n', '&udual')
    const X = '# T\n\n**粗** 与 *斜* 别的窗口写的\n'
    await p.evaluate((X) => window.__upage.vault.set('Unified.md', X), X)
    await p.evaluate(() => window.__upage.unmountB())
    await wait(1500)
    const d = await disk(p)
    const c = await copies(p)
    const w = await p.evaluate(() => window.__upage.writes.length)
    record('C3 陈旧且没改动的实例卸载:不写(不拿旧全文盖掉盘上新版)', d === X && c.length === 0 && w === 0, JSON.stringify({ d, copies: c.length, writes: w }))
    await p.close()
  }
}

async function groupD(browser) {
  const MD = '# T\n\npara1 AAA\n\npara2 BBB\n\npara3 CCC\n'
  const EXT = '# T\n\npara1 AAA AGENT-WROTE-THIS\n\npara2 BBB\n\npara3 CCC\n'
  // D1–D3 外部改的是本地正在打的那一行(para3):合不拢,本地胜 + 冲突副本。另一段的情形见下面 Dm1–Dm3。
  const SAME = '# T\n\npara1 AAA\n\npara2 BBB\n\npara3 CCC AGENT-WROTE-THIS\n'
  const cases = [
    { label: 'D1 fire 于打字后 100ms', type: true, delay: 100 },
    { label: 'D2 fire 于打字后 600ms(防抖写之前)', type: true, delay: 600 },
    { label: 'D3 fire 于连续打字中', type: true, delay: 100, continuous: true },
  ]
  for (const k of cases) {
    const p = await open(browser, MD)
    await typeIn(p, 0, 'CCC', ' local')
    await wait(k.delay)
    await p.evaluate((t) => window.__upage.fire('Unified.md', t), SAME)
    if (k.continuous) for (let i = 0; i < 6; i++) { await p.keyboard.type('x'); await wait(250) }
    await wait(3000)
    const d = await disk(p)
    const c = await copies(p)
    const t = await toasts(p)
    const err = t.find((x) => x.level === 'error')
    record(`${k.label}(同一行):本地胜 + 冲突副本 = 外部那版 + error 提示「打开副本」`,
      d.includes('CCC local') && !d.includes('AGENT-WROTE-THIS') && c.length === 1 && c[0][1] === SAME && !!err && !!err.action?.label && err.text.includes(c[0][0].replace(/\.md$/, '')),
      JSON.stringify({ d, copies: c.map(([k2]) => k2), toast: err?.text }))
    if (k.label.startsWith('D1')) {
      // 「打开副本」= 导航门面事件(amadeusOverlays → openNote),路径正是副本
      const nav = await p.evaluate(() => new Promise((resolve) => {
        const on = (e) => { window.removeEventListener('amadeus:navigate-note', on); resolve(e.detail?.path ?? null) }
        window.addEventListener('amadeus:navigate-note', on)
        const t = window.__toasts.find((x) => x.level === 'error')
        if (!t?.run) return resolve('no-toast')
        t.run()
        setTimeout(() => resolve('timeout'), 1000)
      }))
      record('D1b 「打开副本」动作 = 导航到副本路径', nav === c[0]?.[0], JSON.stringify(nav))
    }
    await p.close()
  }
  // Dm1–Dm3(2026-11-14):外部改的是另一段(para1),本地在 para3 打字 → 回灌等静默后三方合并,不出副本
  for (const k of cases) {
    const p = await open(browser, MD)
    await typeIn(p, 0, 'CCC', ' local')
    await wait(k.delay)
    await p.evaluate((t) => window.__upage.fire('Unified.md', t), EXT)
    if (k.continuous) for (let i = 0; i < 6; i++) { await p.keyboard.type('x'); await wait(250) }
    await wait(3000)
    const d = await disk(p)
    const c = await copies(p)
    const t = await toasts(p)
    const dom = await domText(p, 0)
    const mine = k.continuous ? 'para3 CCC localxxxxxx' : 'para3 CCC local'
    record(`${k.label.replace(/^D/, 'Dm')}(另一段):三方合并,两边的字都在盘上与编辑器里,零副本零 error,一条「已合并」提示`,
      d === EXT.replace('para3 CCC', mine) && c.length === 0 && dom.includes('AGENT-WROTE-THIS') && dom.includes(mine) &&
        !t.some((x) => x.level === 'error') && t.filter((x) => !x.level && /合并/.test(x.text)).length === 1,
      JSON.stringify({ d, copies: c.map(([k2]) => k2), toasts: t.map((x) => [x.level, x.text]) }))
    await p.close()
  }
  for (const k of [{ label: 'D4 负对照:已落盘后 fire', type: true, delay: 2500 }, { label: 'D5 负对照:没有本地改动时 fire', type: false, delay: 500 }]) {
    const p = await open(browser, MD)
    if (k.type) await typeIn(p, 0, 'CCC', ' local')
    await wait(k.delay)
    await p.evaluate((t) => window.__upage.fire('Unified.md', t), EXT)
    await wait(2500)
    const d = await disk(p)
    record(`${k.label} → 照常回灌、零副本零提示`, d === EXT && (await copies(p)).length === 0 && (await toasts(p)).length === 0 && (await domText(p, 0)).includes('AGENT-WROTE-THIS'), JSON.stringify(d))
    await p.close()
  }
  // D6–D8 假冲突负对照(评审 D-03 返修 B1):盘上**根本没离开**本实例的基线,只是手上有未落盘的字时回灌读回了
  // 自己的那版 —— 绝不许生出冲突副本 / error 提示,且字照常落盘(断言盘上内容,不许靠「根本没存」蒙混过关)。
  {
    // D6 回灌事件到了、盘上内容没变(watcher 假回声 / 跨窗通知落到没动过的同路径)
    const p = await open(browser, MD)
    await typeIn(p, 0, 'CCC', ' local')
    await wait(100)
    await p.evaluate(() => window.__upage.fire('Unified.md', window.__upage.vault.get('Unified.md')))
    await wait(3000)
    const d = await disk(p)
    const c = await copies(p)
    const t = await toasts(p)
    record('D6 打字中 fire、盘上内容没变 → 零副本零提示、字照常落盘', c.length === 0 && t.length === 0 && d === MD.replace('CCC\n', 'CCC local\n'), JSON.stringify({ d, copies: c.map(([k]) => k), toasts: t.map((x) => x.text) }))
    await p.close()
  }
  {
    // D7 新建笔记的流程:标题回车改名 → 实例按新路径重挂 → 立刻接着打正文。重挂的补读等打字静默,
    // 读回的正是自己改名前写下的那版(用户实际路径里最常见的假冲突触发点)。
    const p = await open(browser, MD)
    await p.click('.amx-title-input')
    await p.keyboard.press(platformKey('Meta+A'))
    await p.keyboard.type('Meeting', { delay: 50 })
    await p.evaluate((s) => { window.__d7old = document.querySelector(s) }, PM)
    await p.keyboard.press('Enter')
    // 等的是**重挂后的新实例**接住焦点(旧实例在改名 IPC 窗口里还握着焦点,那几击落进退休实例是另一条既有竞速,
    // 基线同样会丢 —— D7 只验回灌的假冲突,不和它搅在一起)。
    await p.waitForFunction((s) => { const pm = document.querySelector(s); return !!pm && pm !== window.__d7old && pm.contains(document.activeElement) }, PM, { timeout: 5000 })
    await p.keyboard.type('hello body', { delay: 60 })
    await wait(3500)
    const d = await p.evaluate(() => window.__upage.vault.get('Meeting.md'))
    const c = await copies(p)
    const t = await toasts(p)
    record('D7 标题回车改名后立刻打正文 → 零副本零提示、正文落盘', c.length === 0 && t.length === 0 && typeof d === 'string' && d.startsWith('hello body') && d.includes('para3 CCC'), JSON.stringify({ d, copies: c.map(([k]) => k), toasts: t.map((x) => x.text) }))
    await p.close()
  }
  {
    // D8 在途自写:盘先落、ack 晚回(web PUT / 网络盘)。写在路上时接着打字 + 自写回声到达 → 回灌若不先等写链
    // 落定,读到的是自己刚写出去的那版、lastSaved 还是上一版,就会把它当外部改动保全。
    const p = await open(browser, MD)
    await p.evaluate(() => { window.__upage.writeLagMs = 1500 })
    await typeIn(p, 0, 'CCC', ' local')
    // 前置条件:写已落盘、ack 还在路上(writeLagMs 1500)。轮询盘上出现 'CCC local'(照 L1),不靠固定等待 ——
    // 高负载下防抖 800ms + 落盘可能晚于 1s,固定 wait(1000) 读到的是写之前的盘面,前置条件假红(收口 N-7)。
    await p.waitForFunction(() => (window.__upage.vault.get('Unified.md') || '').includes('CCC local'), null, { timeout: 5000 }).catch(() => {})
    const inflight = await p.evaluate(() => window.__upage.vault.get('Unified.md'))
    await p.keyboard.type(' more')
    await p.evaluate(() => window.__upage.fire('Unified.md', window.__upage.vault.get('Unified.md')))
    await wait(5000)
    await p.evaluate(() => { window.__upage.writeLagMs = 0 })
    const d = await disk(p)
    const c = await copies(p)
    const t = await toasts(p)
    record('D8 在途自写的回声(盘先落 ack 晚回)× 接着打字 → 零副本零提示、两段字都落盘',
      inflight.includes('CCC local') && c.length === 0 && t.length === 0 && d === MD.replace('CCC\n', 'CCC local more\n'),
      JSON.stringify({ inflight: inflight.includes('CCC local'), d, copies: c.map(([k]) => k), toasts: t.map((x) => x.text) }))
    await p.close()
  }
}

async function groupF(browser) {
  // F1–F3:写失败 → 提示 + 「未保存」条 → 退避重试 → online 补写
  {
    const p = await open(browser, '# T\n\npara1 AAA\n')
    await p.evaluate(() => { window.__upage.failWrites = 1000 })
    await typeIn(p, 0, 'AAA', ' IMPORTANT')
    await wait(1400)
    const t = await toasts(p)
    const bar = await p.evaluate(() => {
      const el = document.querySelector('.unified-page [data-save="failed"]')
      return el ? { text: el.innerText, visible: el.getBoundingClientRect().height > 0, btn: !!el.querySelector('button') } : null
    })
    record('F1 首次写失败即提示 + 页面常驻「未保存」条(带立即重试)', t.some((x) => x.level === 'warning' && /没能保存/.test(x.text)) && !!bar?.visible && /未保存/.test(bar.text) && bar.btn, JSON.stringify({ toasts: t, bar }))
    const before = await p.evaluate(() => window.__upage.failWrites)
    await wait(2600) // 首档退避 2s
    const after = await p.evaluate(() => window.__upage.failWrites)
    record('F2 失败后按退避自动重试(不等下一次击键)', after < before, JSON.stringify({ before, after }))
    await p.evaluate(() => { window.__upage.failWrites = 0; window.dispatchEvent(new Event('online')) })
    await wait(800)
    const d = await disk(p)
    const barGone = await p.evaluate(() => !document.querySelector('[data-save="failed"]'))
    record('F3 online 信号立刻补写(不等退避到点),「未保存」条消失', d.includes('IMPORTANT') && barGone, JSON.stringify({ d, barGone }))
    await p.close()
  }
  // F4:失败持续到切走(卸载冲洗也失败)→ 草稿进本机;切回 → 提示恢复、盘上不被自动覆盖;点恢复才写
  {
    const p = await open(browser, '# T\n\npara1 AAA\n')
    await p.evaluate(() => { localStorage.clear(); window.__upage.failWrites = 1000 })
    await typeIn(p, 0, 'AAA', ' IMPORTANT TEXT')
    await wait(1400)
    await p.evaluate(() => window.__upage.switchFile('Other.md', '# Other\n\nother body\n'))
    await wait(800)
    const keys = await draftKeys(p)
    await p.evaluate(() => { window.__upage.failWrites = 0 })
    await p.evaluate(() => window.__upage.switchFile('Unified.md'))
    await wait(1200)
    const d1 = await disk(p)
    const bar = await p.evaluate(() => {
      const el = document.querySelector('.unified-page [data-save="draft"]')
      return el ? { text: el.innerText, buttons: [...el.querySelectorAll('button')].map((b) => b.textContent) } : null
    })
    record('F4a 失败中切走:草稿进本机;切回出「恢复草稿」条,盘上内容没被自动覆盖', keys.length === 1 && !d1.includes('IMPORTANT') && !!bar && bar.buttons.includes('恢复草稿'), JSON.stringify({ keys, d1, bar }))
    await p.evaluate(() => [...document.querySelectorAll('[data-save="draft"] button')].find((b) => b.textContent === '恢复草稿')?.click())
    await wait(1500)
    const d2 = await disk(p)
    const keys2 = await draftKeys(p)
    const shown = (await domText(p, 0)).includes('IMPORTANT TEXT')
    record('F4b 点「恢复草稿」→ 编辑器与盘上都回来了,草稿删掉、条消失', d2.includes('IMPORTANT TEXT') && shown && keys2.length === 0 && (await p.evaluate(() => !document.querySelector('[data-save]'))), JSON.stringify({ d2, keys2, shown }))
    await p.close()
  }
  // F5:草稿与盘上内容一样(写其实成功了 / 别处恰好写成同一份,只是草稿没来得及删)→ 静默删,不打扰
  {
    const p = await open(browser, '# T\n\npara1 AAA\n')
    await p.evaluate(() => { localStorage.clear(); window.__upage.failWrites = 1000 })
    await typeIn(p, 0, 'AAA', ' SAME')
    await wait(1400)
    await p.evaluate(() => window.__upage.switchFile('Other.md', '# Other\n\nother body\n'))
    await wait(800)
    const keys0 = await draftKeys(p)
    const draftText = keys0.length ? await p.evaluate((k) => JSON.parse(localStorage.getItem(k)).text, keys0[0]) : null
    await p.evaluate((t) => { window.__upage.failWrites = 0; window.__upage.vault.set('Unified.md', t) }, draftText)
    await p.evaluate(() => window.__upage.switchFile('Unified.md'))
    await wait(1000)
    const bar = await p.evaluate(() => !!document.querySelector('[data-save="draft"]'))
    const keys = await draftKeys(p)
    record('F5 草稿 = 盘上内容 → 静默删掉、不出条', keys0.length === 1 && !!draftText?.includes('SAME') && !bar && keys.length === 0, JSON.stringify({ keys0, bar, keys }))
    await p.close()
  }
  // F7:失败时存了草稿,之后又打了字,重试成功 → 本实例存的那份旧草稿必须删掉(否则下次打开是一条带旧内容的假提示)
  {
    const p = await open(browser, '# T\n\npara1 AAA\n')
    await p.evaluate(() => { localStorage.clear(); window.__upage.failWrites = 1000 })
    await typeIn(p, 0, 'AAA', ' X1')
    await wait(1400)
    const k1 = await draftKeys(p)
    await p.keyboard.type(' X2')
    await wait(300)
    await p.evaluate(() => { window.__upage.failWrites = 0; window.dispatchEvent(new Event('online')) })
    await wait(1500)
    const d = await disk(p)
    const k2 = await draftKeys(p)
    record('F7 失败存草稿后又打字、重试成功:旧草稿删掉(不留下次打开的假提示)', k1.length === 1 && d.includes('X1 X2') && k2.length === 0, JSON.stringify({ k1, d, k2 }))
    await p.close()
  }
  // F8/F9:写失败期间用户把改动**撤回到盘上那版** —— 已经没有「未保存」可言(评审 edge E1):
  //  F8 恢复信号到了 → 条收掉、失败时存的旧草稿删掉、盘上不动;F9 还没等到重试就切走 → 草稿同样删掉,切回不提示恢复
  for (const k of [{ label: 'F8 撤回后恢复信号到达', recover: true }, { label: 'F9 撤回后没等重试就切走', recover: false }]) {
    const p = await open(browser, '# T\n\npara1 AAA\n')
    await p.evaluate(() => { localStorage.clear(); window.__upage.failWrites = 1000 })
    await typeIn(p, 0, 'AAA', ' XY')
    await wait(1400)
    const failedBar = await p.evaluate(() => !!document.querySelector('.unified-page [data-save="failed"]'))
    const k1 = await draftKeys(p)
    for (let i = 0; i < 3; i++) await p.keyboard.press('Backspace')
    await wait(600)
    if (k.recover) {
      await p.evaluate(() => { window.__upage.failWrites = 0; window.dispatchEvent(new Event('online')) })
      await wait(1500)
    }
    const barGone = await p.evaluate(() => !document.querySelector('.unified-page [data-save]'))
    await p.evaluate(() => window.__upage.switchFile('Other.md', '# Other\n\nx\n'))
    await wait(800)
    const k2 = await draftKeys(p)
    await p.evaluate(() => { window.__upage.failWrites = 0 })
    await p.evaluate(() => window.__upage.switchFile('Unified.md'))
    await wait(1200)
    const barsBack = await p.evaluate(() => [...document.querySelectorAll('.unified-page [data-save]')].map((e) => e.dataset.save))
    const d = await disk(p)
    record(`${k.label} → 「未保存」条收掉、旧草稿删掉、切回不提示恢复、盘上不动`,
      failedBar && k1.length === 1 && (!k.recover || barGone) && k2.length === 0 && barsBack.length === 0 && d === '# T\n\npara1 AAA\n',
      JSON.stringify({ failedBar, k1, barGone, k2, barsBack, d }))
    await p.close()
  }
  // F10(收口 N-4):写失败期间撤回到盘上那版,**随后外部改动到达、被回灌采纳**(本地无改动 → 照常回灌)。本地 = 盘上,
  //  没有「未保存」可言 —— 但采纳分支只换基线不收失败态:退避重试与恢复信号都因 !pending 直接返回,条永远挂着、
  //  失败时存的 XY 草稿留到下次提示恢复。时序钉死:条一出现就撤回并 fire,采纳(≈静默 700ms)远早于首档退避 2s,
  //  不给「重试先到、走 writeNow 无事出口顺手收掉」蒙混过关的机会。负对照:采纳分支摘掉 settleUnsaved() → 红。
  {
    const p = await open(browser, '# T\n\npara1 AAA\n')
    await p.evaluate(() => { localStorage.clear(); window.__upage.failWrites = 1000 })
    await typeIn(p, 0, 'AAA', ' XY')
    await p.waitForSelector('.unified-page [data-save="failed"]', { timeout: 5000 })
    const k1 = await draftKeys(p)
    for (let i = 0; i < 3; i++) await p.keyboard.press('Backspace')
    await wait(300) // markdownUpdated 防抖 200ms:pipe.body 已回到盘上那版
    await p.evaluate(() => { window.__upage.failWrites = 0 })
    const EXT = '# T\n\npara1 AAA EXTERNAL\n'
    const w0 = await writeCount(p)
    await p.evaluate((t) => window.__upage.fire('Unified.md', t), EXT)
    await p.waitForFunction(() => document.querySelector('.unified-body .ProseMirror')?.innerText.includes('EXTERNAL'), null, { timeout: 5000 }).catch(() => {})
    await wait(400)
    const r = {
      k1,
      bars: await p.evaluate(() => [...document.querySelectorAll('.unified-page [data-save]')].map((e) => e.dataset.save)),
      k2: await draftKeys(p),
      shown: (await domText(p, 0)).includes('EXTERNAL'),
      d: await disk(p),
      dw: (await writeCount(p)) - w0,
      copies: (await copies(p)).length,
    }
    await p.evaluate(() => window.__upage.switchFile('Other.md', '# Other\n\nx\n'))
    await wait(800)
    await p.evaluate(() => window.__upage.switchFile('Unified.md'))
    await wait(1200)
    r.barsBack = await p.evaluate(() => [...document.querySelectorAll('.unified-page [data-save]')].map((e) => e.dataset.save))
    record('F10 写失败后撤回、外部改动随后被回灌采纳 → 条收掉、旧草稿删掉、切回不提示恢复;盘上是外部那版、零写入零副本',
      r.k1.length === 1 && r.bars.length === 0 && r.k2.length === 0 && r.shown && r.d === EXT && r.dw === 0 && r.copies === 0 && r.barsBack.length === 0,
      JSON.stringify(r))
    await p.close()
  }
  // F11(收口 N-5):改名 IPC 窗口里又打了字 → 字按新路径补写(doRename),本实例退休;退休实例卸载冲洗过去不看
  //  retired:本地 ≠ 旧基线 → 在**旧路径**存一份草稿,writeNow 对退休实例不写、这份草稿永不删除 → 之后同名位置
  //  出现新笔记(又一篇 Untitled.md 之类)就误弹「恢复草稿」。要求:旧路径零草稿、新笔记不弹条、字在新路径上。
  //  负对照:卸载冲洗摘掉 retired 分支 → 红。
  {
    const p = await open(browser, '# T\n\npara1 AAA\n')
    await p.evaluate(() => {
      localStorage.clear()
      const orig = window.amadeus.renamePageFile
      window.amadeus.renamePageFile = (from, next) => new Promise((r) => setTimeout(() => r(orig(from, next)), 900)) // 改名 IPC 窗口
    })
    await p.click('.amx-title-input')
    await p.keyboard.press(platformKey('Meta+A'))
    await p.keyboard.type('Meeting', { delay: 30 })
    await p.keyboard.press('Enter')
    await wait(150) // 进了 IPC 窗口:doRename 已过 writeNow / flushAllScopes,在等 renamePageFile
    await typeIn(p, 0, 'AAA', ' INWINDOW')
    await p.waitForFunction(() => window.__upage.vault.has('Meeting.md'), null, { timeout: 5000 }).catch(() => {})
    await wait(1500) // 改名收尾 + 重挂 + 退休实例卸载冲洗
    const r = {
      keys: await draftKeys(p),
      moved: await p.evaluate(() => window.__upage.vault.get('Meeting.md') ?? null),
      oldGone: await p.evaluate(() => !window.__upage.vault.has('Unified.md')),
    }
    // 用户可见的症状:同名位置出现一篇新笔记 → 不许弹「恢复草稿」
    await p.evaluate(() => window.__upage.switchFile('Unified.md', '# Fresh\n\nnew note\n'))
    await wait(1200)
    r.bars = await p.evaluate(() => [...document.querySelectorAll('.unified-page [data-save]')].map((e) => e.dataset.save))
    r.keys2 = await draftKeys(p)
    record('F11 改名 IPC 窗口里打字:字落新路径、旧路径零草稿,同名新笔记不误弹「恢复草稿」',
      typeof r.moved === 'string' && r.moved.includes('AAA INWINDOW') && r.oldGone && r.keys.length === 0 && r.bars.length === 0 && r.keys2.length === 0,
      JSON.stringify(r))
    await p.close()
  }
  // F6:离开确认(beforeunload)只在非 Electron 宿主、且有写不进去的内容时拦
  {
    const p = await open(browser, '# T\n\npara1 AAA\n')
    const probeUnload = () => p.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(ev)
      return ev.defaultPrevented
    })
    const idle = await probeUnload()
    await p.evaluate(() => { window.__upage.failWrites = 1000 })
    await typeIn(p, 0, 'AAA', ' unsaved')
    await wait(1400)
    const failedWeb = await probeUnload()
    // web / 移动宿主也装了 window.tangu 垫片(webShim / mobileShim)—— 带着它也必须照拦,只有 Electron UA 才不拦。
    const failedWebShim = await p.evaluate(() => {
      window.tangu = { platform: 'web' }
      const ev = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(ev)
      delete window.tangu
      return ev.defaultPrevented
    })
    const failedElectron = await p.evaluate(() => {
      const real = navigator.userAgent
      Object.defineProperty(navigator, 'userAgent', { value: `${real} Electron/38.0.0`, configurable: true })
      const ev = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(ev)
      delete navigator.userAgent
      return ev.defaultPrevented
    })
    record('F6 离开确认:空闲不拦 / web 写失败中拦(带 window.tangu 垫片也拦)/ Electron 永不拦',
      idle === false && failedWeb === true && failedWebShim === true && failedElectron === false, JSON.stringify({ idle, failedWeb, failedWebShim, failedElectron }))
    await p.evaluate(() => { window.__upage.failWrites = 0 })
    await p.close()
  }
}

async function groupL(browser) {
  const MD = '# T\n\npara1 AAA\n\npara2 BBB\n\npara3 CCC\n'
  for (const k of [{ label: 'L1 在途自写 ack 前撤回到旧基线再切走(卸载冲洗)', leave: true }, { label: 'L2 在途自写 ack 前撤回到旧基线、停在原页(schedule)', leave: false }]) {
    const p = await open(browser, MD)
    await p.evaluate(() => { localStorage.clear(); window.__upage.writeLagMs = 2500 })
    await typeIn(p, 0, 'CCC', ' XY')
    await p.waitForFunction(() => (window.__upage.vault.get('Unified.md') || '').includes('CCC XY'), null, { timeout: 5000 })
    for (let i = 0; i < 3; i++) await p.keyboard.press('Backspace')
    await wait(250) // markdownUpdated 防抖 200ms:pipe.body 已是撤回后的版本,在途那发的 ack 还没回
    if (k.leave) await p.evaluate(() => window.__upage.switchFile('Other.md', '# Other\n\nx\n'))
    // 第二发写(撤回)落盘那一刻(它的 ack 还在路上):卸载冲洗存的草稿必须还在 —— 第一发 ack 不许把它删掉。
    let midDrafts = null
    try {
      await p.waitForFunction(() => window.__upage.writes.filter((w) => w.path === 'Unified.md').length >= 2, null, { timeout: 6000 })
      midDrafts = await p.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('amadeus.unsavedDraft:')).map(([, v]) => JSON.parse(v).text))
    } catch { /* 第二发根本没来:下面 disk 断言会红 */ }
    await wait(3500)
    await p.evaluate(() => { window.__upage.writeLagMs = 0 })
    const d = await disk(p)
    const keys = await draftKeys(p)
    const t = await toasts(p)
    const midOk = !k.leave || (Array.isArray(midDrafts) && midDrafts.length === 1 && midDrafts[0] === MD)
    record(`${k.label} → 撤回落盘${k.leave ? '、两发写之间草稿一直在' : ''}、收尾零草稿零提示`,
      d === MD && midOk && keys.length === 0 && t.length === 0,
      JSON.stringify({ d, midDrafts, keys, toasts: t.map((x) => x.text), writes: await p.evaluate(() => window.__upage.writes.filter((w) => w.path === 'Unified.md').map((w) => w.text)) }))
    await p.close()
  }
}

async function groupH(browser) {
  const SEED = '# 标题\n\n第一段。\n\n## 小节\n\n第二段。\n'
  const which = (p, text) => p.evaluate(([s, text]) => {
    const eds = document.querySelectorAll(s)
    return [0, 1].filter((i) => eds[i].innerText.includes(text)).map((i) => 'AB'[i]).join('')
  }, [PM, text])
  const activeIn = (p) => p.evaluate((s) => {
    const eds = document.querySelectorAll(s)
    return eds[0].contains(document.activeElement) ? 'A' : eds[1].contains(document.activeElement) ? 'B' : 'other'
  }, PM)
  const selIn = (p) => p.evaluate((s) => {
    const eds = document.querySelectorAll(s)
    const n = window.getSelection()?.anchorNode
    return eds[0].contains(n) ? 'A' : eds[1].contains(n) ? 'B' : 'none'
  }, PM)
  const settle = () => wait(80) // selectionchange 异步:放光标后先等一拍(0b 台架时序教训)

  // H1
  {
    const p = await open(browser, SEED, '&udual')
    await caretAfter(p, 1, '第二段。')
    await settle()
    const r = await p.evaluate(() => {
      const lc = window.__upage.lifecycle
      const ok = lc.unifiedInsertMarkdown('Unified.md', '## 只在B的标题', 'cursor')
      return { ok, hs: lc.unifiedHeadings('Unified.md').map((h) => h.text) }
    })
    const act1 = await activeIn(p)
    const where1 = await which(p, '只在B的标题')
    const jumped = await p.evaluate(() => window.__upage.lifecycle.unifiedRevealHeading('Unified.md', 1, '小节'))
    await settle()
    const sel1 = await selIn(p)
    await caretAfter(p, 0, '第一段。')
    await settle()
    await p.evaluate(() => window.__upage.lifecycle.unifiedInsertMarkdown('Unified.md', 'A-INSERTED', 'cursor'))
    const where2 = await which(p, 'A-INSERTED')
    record('H1 焦点在 B:插入进 B、焦点留 B、大纲是 B 的、跳转落 B;回到 A 后插入进 A',
      r.ok && where1 === 'B' && act1 === 'B' && r.hs.includes('只在B的标题') && jumped && sel1 === 'B' && where2 === 'A',
      JSON.stringify({ r, where1, act1, jumped, sel1, where2 }))
    await p.close()
  }
  // H2
  {
    const p = await open(browser, '# 页\n\n段一。\n\n段二。\n\n段三。\n', '&udual&udrop')
    await p.evaluate(() => { window.amadeus.saveAttachment = (_page, name) => Promise.resolve({ base: name, pageRel: name }) })
    await caretAfter(p, 0, '段一。') // A 是最近用过的那个
    await settle()
    const drop = await p.evaluate((s) => {
      const pm = document.querySelectorAll(s)[1]
      const el = [...pm.querySelectorAll('p')].find((x) => x.textContent.includes('段三'))
      el.scrollIntoView({ block: 'center' })
      const rr = el.getBoundingClientRect()
      const x = rr.left + 20, y = rr.bottom - 3
      const dt = new DataTransfer()
      dt.items.add(new File(['PNGDATA'], 'shot.png', { type: 'image/png' }))
      const at = document.elementFromPoint(x, y)
      const fire = (t) => at.dispatchEvent(new DragEvent(t, { dataTransfer: dt, clientX: x, clientY: y, bubbles: true, cancelable: true }))
      fire('dragenter'); fire('dragover'); fire('drop')
      return { inB: pm.contains(at) }
    }, PM)
    await wait(600)
    const shape = (idx) => p.evaluate((idx) => {
      const v = (idx ? window.__upage.probe2 : window.__upage.probe).view()
      const out = []
      v.state.doc.forEach((n) => out.push(n.textContent.replace(/\u200b/g, '')))
      return out
    }, idx)
    const a = await shape(0), b = await shape(1)
    const bi = b.findIndex((x) => x.includes('shot.png'))
    await wait(1800)
    const d = await disk(p)
    record('H2 拖进 B(A 刚用过):文件插进 B 的落点之后,A 不被插,随后落盘',
      drop.inB && bi > 0 && b[bi - 1].includes('段三') && !a.some((x) => x.includes('shot.png')) && d.includes('![[shot.png]]'),
      JSON.stringify({ drop, a, b, d }))
    await p.close()
  }
  // H3
  {
    const p = await open(browser, SEED, '&udual')
    // ⚠️ 台架里 B 的 React 根先挂、先登记:脏的必须是**后登记**的 A、最近用过的是 B —— 「交给第一个登记的」与
    //    「交给最近用过的」两种错法都会把写交给干净的 B,A 的字随后按冲突策略出一份多余的副本(或新属性被旧 fm 盖掉)。
    await typeIn(p, 0, '第一段。', 'AAA') // A 手里有未落盘的字
    await caretAfter(p, 1, '第二段。') // B 是最近用过的
    await settle()
    await p.evaluate(() => window.__upage.lifecycle.unifiedPatchFm('Unified.md', { status: 'done' }))
    await wait(2500)
    const d = await disk(p)
    const c = await copies(p)
    const t = await toasts(p)
    const fms = await p.evaluate(() => [window.__upage.probe.fmState().fm, window.__upage.probe2.fmState().fm])
    record('H3 fm 补丁 × A 有未落盘的字、B 最近用过:新属性与 A 的字都在盘上,零冲突副本零提示,两边 fm 一致',
      d.includes('status: done') && d.includes('第一段。AAA') && c.length === 0 && t.length === 0 && fms.every((f) => f.includes('status: done')) && (await domText(p, 1)).includes('AAA'),
      JSON.stringify({ d, copies: c.map(([k]) => k), toasts: t.map((x) => x.text), fms }))
    await p.close()
  }
  // H4
  {
    const p = await open(browser, SEED, '&udual')
    await p.evaluate(() => window.__upage.vault.set('Unified.md', window.__upage.vault.get('Unified.md'))) // 基线不动
    const title = p.locator('#root .amx-title-input')
    await title.click()
    await title.fill('改名后')
    await p.keyboard.press('Enter')
    await p.waitForFunction(() => document.querySelectorAll('.unified-page[data-unified-path="改名后.md"]').length === 2, null, { timeout: 8000 })
    await wait(700)
    const act = await activeIn(p)
    await p.keyboard.type('XYZ')
    await wait(300)
    const where = await which(p, 'XYZ')
    record('H4 A 标题回车改名、B 同篇先挂上:「进入正文」归 A,焦点在 A,接着打的字进 A',
      act === 'A' && where.startsWith('A'), JSON.stringify({ act, where, a: await domText(p, 0), b: await domText(p, 1) }))
    await p.close()
  }
  // H5
  {
    const p = await open(browser, SEED, '&udual')
    await p.evaluate(() => localStorage.clear())
    await typeIn(p, 0, '第一段。', 'AAA')
    await typeIn(p, 1, '第二段。', 'BBB')
    await p.evaluate(() => {
      const u = window.__upage
      u.vault.set('搬走.md', u.vault.get('Unified.md'))
      u.vault.delete('Unified.md')
      u.remapScopePaths('Unified.md', '搬走.md', 'file') // B 听广播改指;A 由台架 switchFile 改指(生产里同一条广播)
      u.switchFile('搬走.md')
    })
    await p.waitForFunction(() => document.querySelectorAll('.unified-page[data-unified-path="搬走.md"]').length === 2, null, { timeout: 8000 })
    await wait(500)
    const drafts = await p.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('amadeus.unsavedDraft:') && k.includes('搬走.md')).map(([, v]) => JSON.parse(v).text))
    const bars = await p.evaluate(() => [...document.querySelectorAll('.unified-page')].map((x) => !!x.querySelector('[data-save="draft"]')))
    await p.locator('#root [data-save="draft"] .btn.primary').click()
    await wait(300)
    const aGot = await domText(p, 0)
    await p.locator('[data-instance="B"] [data-save="draft"] .btn.primary').click()
    await wait(300)
    const bGot = await domText(p, 1)
    record('H5 两边都有未落盘的字时被别处改名:两份草稿分槽保存,A / B 各自恢复出自己的那份',
      drafts.length === 2 && drafts.some((x) => x.includes('AAA')) && drafts.some((x) => x.includes('BBB')) && bars.every(Boolean) && aGot.includes('AAA') && bGot.includes('BBB'),
      JSON.stringify({ drafts, bars, aGot, bGot }))
    await p.close()
  }
  // H6
  {
    const p = await open(browser, SEED, '&udual')
    await p.evaluate(() => window.__upage.probe2.setFm({ mine: 'B' })) // B:只有 fm 改动,还在防抖窗里
    await typeIn(p, 0, '第一段。', 'AAA') // A:正文改动、最近用过 → 被选为补丁写者,B 跟随
    await p.evaluate(() => window.__upage.lifecycle.unifiedPatchFm('Unified.md', { status: 'done' }))
    await wait(3000)
    const d = await disk(p)
    const c = await copies(p)
    const everywhere = [d, ...c.map(([, v]) => v)]
    const kept = (x) => everywhere.some((t) => t.includes(x))
    record('H6 fm 补丁 × 跟随者自己有未落盘的 fm 改动:它的 fm、新属性、写者的字都没有静默消失(盘上或冲突副本)',
      kept('mine: B') && d.includes('status: done') && kept('第一段。AAA'),
      JSON.stringify({ d, copies: c.map(([k, v]) => [k, v]) }))
    await p.close()
  }
}

async function groupH7(browser) {
  const p = await open(browser, '# 标题\n\n第一段。\n\n## 小节\n\n第二段。\n', '&udual')
  await p.evaluate(() => { localStorage.clear(); window.__upage.failWrites = Infinity })
  await typeIn(p, 1, '第二段。', 'BBB') // B 写不进去 → 草稿进 B 自己的槽(harness-B),B 还开着
  await wait(1500)
  const bKeys = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('amadeus.unsavedDraft:') && k.endsWith('\u0000harness-B')))
  const remountA = async () => {
    await p.evaluate(() => window.__upage.switchFile('Other.md', '# 别的\n\nx\n'))
    await wait(300)
    await p.evaluate(() => window.__upage.switchFile('Unified.md'))
    await p.waitForFunction(() => document.querySelector('#root .unified-page')?.getAttribute('data-unified-path') === 'Unified.md', null, { timeout: 8000 })
    await wait(400)
  }
  await remountA()
  const aBar1 = await p.evaluate(() => !!document.querySelector('#root [data-save="draft"]'))
  // 孤槽:主人(gone-leaf)已不在
  await p.evaluate(() => localStorage.setItem('amadeus.unsavedDraft::Unified.md\u0000gone-leaf', JSON.stringify({ text: '# 标题\n\n孤儿草稿。\n', base: 'x', at: Date.now() })))
  await remountA()
  const aBar2 = await p.evaluate(() => !!document.querySelector('#root [data-save="draft"]'))
  if (aBar2) await p.locator('#root [data-save="draft"] .btn:not(.primary)').click()
  await wait(200)
  const left = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('amadeus.unsavedDraft:')).map((k) => k.split('\u0000')[1] ?? '(plain)'))
  await p.evaluate(() => { window.__upage.failWrites = 0 })
  record('H7 活槽不给别人:B 还开着时 A 重挂不出 B 的草稿;孤槽照旧提示给 A,丢弃只删孤槽、B 的留着',
    bKeys.length === 1 && !aBar1 && aBar2 && left.length === 1 && left[0] === 'harness-B',
    JSON.stringify({ bKeys: bKeys.length, aBar1, aBar2, left }))
  await p.close()
}

// ─────────────────────────────── G2-08 ───────────────────────────────
/** 在 A 里打字后(不等防抖)立刻派发离场事件,150ms 内看写盘次数。 */
async function leaveAndCount(p, kind) {
  return p.evaluate(async (kind) => {
    const n0 = window.__upage.writes.length
    if (kind === 'hidden') {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    if (kind === 'pagehide') window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    if (kind === 'freeze') document.dispatchEvent(new Event('freeze'))
    if (kind === 'pause') document.dispatchEvent(new Event('pause'))
    if (kind === 'blur') window.dispatchEvent(new Event('blur'))
    await new Promise((r) => setTimeout(r, 150))
    return window.__upage.writes.length - n0
  }, kind)
}
async function groupV(browser) {
  const seed = '# 标题\n\n第一段。\n'
  const names = { hidden: 'V1 visibilitychange→hidden', pagehide: 'V2 pagehide', freeze: 'V3 freeze', pause: 'V4 Cordova pause', blur: 'V5 窗口失焦' }
  for (const kind of Object.keys(names)) {
    const p = await open(browser, seed)
    await typeIn(p, 0, '第一段。', '离场前')
    const n = await leaveAndCount(p, kind)
    const d = await disk(p)
    record(`${names[kind]} → 150ms 内落盘(不等防抖)`, n === 1 && d.includes('第一段。离场前'), JSON.stringify({ n, d }))
    await p.close()
  }
  {
    const p = await open(browser, seed)
    await typeIn(p, 0, '第一段。', '本地')
    // 别的窗口悄悄改了盘(回灌通知还在路上):离场冲洗必须带基线走 CAS,不许拿本地版直接盖掉
    await p.evaluate(() => window.__upage.vault.set('Unified.md', '# 标题\n\n第一段。别处写的。\n'))
    await leaveAndCount(p, 'hidden')
    await wait(600)
    const d = await disk(p)
    const cs = await copies(p)
    const rejects = await p.evaluate(() => window.__upage.casRejects.length)
    record('V6 盘上被悄悄改过时隐藏 → 走 CAS:被拒后盘上那版进冲突副本、本地版落盘',
      rejects >= 1 && d.includes('第一段。本地') && cs.length === 1 && cs[0][1].includes('别处写的'), JSON.stringify({ rejects, d, cs }))
    await p.close()
  }
  {
    const p = await open(browser, seed)
    await typeIn(p, 0, '第一段。', 'a')
    const n1 = await leaveAndCount(p, 'blur')
    await typeIn(p, 0, '第一段。a', 'b')
    const n2 = await leaveAndCount(p, 'blur') // 1s 内第二次失焦:节流,等防抖照常写
    await wait(1200)
    const d = await disk(p)
    record('V7 失焦节流:1s 内第二次失焦不重复写,改动仍由防抖落盘', n1 === 1 && n2 === 0 && d.includes('第一段。ab'), JSON.stringify({ n1, n2, d }))
    await p.close()
  }
  {
    const p = await open(browser, seed)
    await typeIn(p, 0, '第一段。', 'a')
    const r = await p.evaluate(async () => {
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms))
      const v = window.__upage.probe.view()
      window.dispatchEvent(new Event('blur')) // 第一次失焦:当场写
      await sleep(850)
      v.dispatch(v.state.tr.insertText('b')) // 节流窗快结束时又打了一个字(listener 200ms + 防抖 800ms 之后才轮到自动保存)
      window.dispatchEvent(new Event('blur')) // 窗内第二次失焦
      const drafts = Object.keys(localStorage).filter((k) => k.startsWith('amadeus.unsavedDraft:')).map((k) => JSON.parse(localStorage.getItem(k)).text)
      await sleep(420) // 窗口已过、防抖还远没到点
      return { drafts, disk: window.__upage.vault.get('Unified.md') }
    })
    record('V9 节流窗内的失焦:当场同步存草稿(含最新的字),窗口一过补写落盘(不等防抖)',
      r.drafts.some((t) => t.includes('第一段。ab')) && r.disk.includes('第一段。ab'), JSON.stringify(r))
    await p.close()
  }
  {
    const p = await open(browser, seed)
    const n = await leaveAndCount(p, 'hidden')
    await wait(900)
    record('V8 没有改动时隐藏 → 零写', n === 0 && (await writeCount(p)) === 0, JSON.stringify({ n, writes: await writeCount(p) }))
    await p.close()
  }
}

// ─────────────────────────────── P0-2 ───────────────────────────────
async function groupW(browser) {
  const p = await open(browser, '# 标题\n\n第一段。\n')
  await typeIn(p, 0, '第一段。', '在途的字')
  await p.evaluate(() => { window.__upage.casDelayMs = 400 })
  const flushing = p.evaluate(() => window.__upage.probe.flush().catch((e) => String(e))) // 立即发出这发写(防抖到点同理)
  await wait(100)
  await p.evaluate(() => window.__upage.vault.delete('Unified.md')) // 写还在路上,别处把文件删了(删除通知未到)
  await flushing
  await wait(600)
  const r1 = {
    disk: await disk(p),
    rejects: await p.evaluate(() => window.__upage.casRejects.map((x) => x.current)),
    copies: await copies(p),
    toasts: (await toasts(p)).filter((t) => t.level === 'error').map((t) => t.text),
  }
  await p.evaluate(() => { window.__upage.casDelayMs = 0 })
  await typeIn(p, 0, '在途的字', '又打')
  await wait(1500)
  await p.evaluate(() => window.__upage.lifecycle.retireUnifiedPath('Unified.md')) // 删除通知这时才到
  await wait(600)
  const r2 = { disk: await disk(p), copies: (await copies(p)).map(([, v]) => v), toasts: (await toasts(p)).filter((t) => t.level === 'error').length }
  record('W1 在途 CAS 写撞上别处删除 → 旧路径不重建;全文另存副本、提示点名副本;之后接着打的字不写旧路径,删除通知到时另存一份(不静默丢)',
    r1.disk == null && r1.rejects.includes(null) && r1.copies.length === 1 && r1.copies[0][1].includes('第一段。在途的字') &&
      r1.toasts.length === 1 && r1.toasts[0].includes(r1.copies[0][0].replace(/\.md$/, '')) &&
      r2.disk == null && r2.copies.length === 2 && r2.copies.some((v) => v.includes('第一段。在途的字又打')) && r2.toasts === 2,
    JSON.stringify({ r1, r2 }))
  await p.close()
}

async function groupT(browser) {
  const seed = '# 标题\n\n第一段。\n'
  const p = await open(browser, seed)
  await p.evaluate(() => localStorage.clear())
  await recordDrafts(p)
  const before = await p.evaluate(() => ({ calls: window.__upage.probe.canonicalCalls(), writes: window.__upage.writes.length }))
  await caretAfter(p, 0, '第一段。')
  const burst = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' // 88 击 × 80ms ≈ 7s:至少三跳
  await p.keyboard.type(burst, { delay: 80 })
  const endAt = await p.evaluate(() => Date.now())
  const after = await p.evaluate(() => ({ calls: window.__upage.probe.canonicalCalls(), writes: window.__upage.writes.length }))
  const during = (await draftLog(p)).filter((d) => d.op === 'set' && d.at <= endAt)
  const typedOf = (t) => ((t ?? '').match(/第一段。([0-9A-Za-z]*)/) || [, ''])[1]
  const covers = during.every((d) => typedOf(d.text).length > 0 && burst.startsWith(typedOf(d.text)) && typedOf(d.text).length >= typedOf(d.disk).length)
  const writesDuring = after.writes - before.writes
  const calls = after.calls - before.calls
  record('T1 连打没停手:草稿一跳跳地存(≥2 份)、每份都盖住当时盘上没有的字;基线规范化只随基线变才重算',
    during.length >= 2 && covers && calls <= 1 + writesDuring,
    JSON.stringify({ stashes: during.length, writesDuring, canonicalCalls: calls, typed: during.map((d) => typedOf(d.text).length + '/' + typedOf(d.disk).length) }))
  // T2:「崩溃」—— 新页面(新的存储上下文)只带某一刻的草稿和那一刻的盘
  const crash = during[during.length - 1]
  if (crash) {
    const q = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 1100 } })
    await q.addInitScript(([k, v]) => { if (!sessionStorage.getItem('__seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('__seeded', '1') } }, [crash.key, crash.raw])
    await q.goto(`${URL}?upage&useed=${encodeURIComponent(crash.disk ?? seed)}`, { waitUntil: 'domcontentloaded' })
    await q.waitForSelector(PM, { timeout: 60000 })
    await q.waitForTimeout(800)
    const bar = await q.evaluate(() => !![...document.querySelectorAll('.unified-page [data-save="draft"] button')].find((b) => b.textContent === '恢复草稿'))
    // T4:恢复条还开着时在这篇里接着连打 3 秒 → 那份还没决定的草稿不许被连打节拍盖掉
    await caretAfter(q, 0, '第一段。')
    await q.keyboard.type('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', { delay: 80 })
    const kept = await q.evaluate((k) => localStorage.getItem(k), crash.key)
    record('T4 恢复条未决时连打:原草稿原样留着', kept === crash.raw, JSON.stringify({ same: kept === crash.raw }))
    await q.evaluate(() => { const v = window.__upage.probe.view(); v.dispatch(v.state.tr.delete(v.state.selection.from - 36, v.state.selection.from)) })
    await q.evaluate(() => [...document.querySelectorAll('[data-save="draft"] button')].find((b) => b.textContent === '恢复草稿')?.click())
    await q.waitForFunction((t) => window.__upage.vault.get('Unified.md') === t, crash.text, { timeout: 10000 }).catch(() => {})
    const back = await q.evaluate(() => window.__upage.vault.get('Unified.md'))
    record('T2 崩溃后重开:出「恢复草稿」条,点了打字途中的字回到盘上', bar && back === crash.text, JSON.stringify({ bar, back }))
    await q.close()
  } else record('T2 崩溃后重开', false, 'T1 没有草稿可恢复')
  await p.waitForFunction((b) => (window.__upage.vault.get('Unified.md') ?? '').includes('第一段。' + b) && !Object.keys(localStorage).some((k) => k.startsWith('amadeus.unsavedDraft:')), burst, { timeout: 10000 }).catch(() => {})
  const end = await p.evaluate(() => ({ disk: window.__upage.vault.get('Unified.md'), keys: Object.keys(localStorage).filter((k) => k.startsWith('amadeus.unsavedDraft:')) }))
  record('T3 停手后照常落盘,打字途中存的草稿已删掉', end.disk.includes('第一段。' + burst) && end.keys.length === 0, JSON.stringify(end))
  await p.close()

  // T5:输入法组字。先打一个字让节拍起算,紧接着组字并保持 3 秒(跨过 2 秒到点)
  const r = await open(browser, seed)
  await r.evaluate(() => localStorage.clear())
  await recordDrafts(r)
  // 写一直在路上:停手后的正常写盘落不了盘,「这一刻没有待写」就遮不住组到一半时存不存草稿这件事
  await r.evaluate(() => { window.__upage.casDelayMs = 30000 })
  await caretAfter(r, 0, '第一段。')
  const cdp = await r.context().newCDPSession(r)
  await r.keyboard.type('q')
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 })
  await wait(400)
  await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 })
  await wait(2600)
  const held = { dom: await domText(r, 0), composing: await r.evaluate(() => !!window.__upage.probe.view().composing), sets: (await draftLog(r)).filter((d) => d.op === 'set').map((d) => d.text), doc: await r.evaluate(() => window.__upage.probe.view().state.doc.textContent) }
  await cdp.send('Input.insertText', { text: '中文' })
  await r.waitForFunction(() => window.__drafts.some((d) => d.op === 'set'), null, { timeout: 5000 }).catch(() => {})
  const firstSet = (await draftLog(r)).find((d) => d.op === 'set')
  record('T5 输入法组字中到点不存草稿(没有组到一半的拼音),提交后下一跳存的是提交后的字',
    held.composing && held.dom.includes('zhongwen') && held.sets.length === 0 && !!firstSet && firstSet.text.includes('第一段。q中文') && !firstSet.text.includes('zhong'),
    JSON.stringify({ held, first: firstSet?.text ?? null }))
  await r.close()

  // T7:组字中途停顿(挑候选字)跨过正常防抖写:盘上 / 每一发写都不许出现半截拼音;提交后在防抖节奏内落盘,
  //     组字之前打的那个字也在
  {
    const s = await open(browser, seed)
    await caretAfter(s, 0, '第一段。')
    const ime = await s.context().newCDPSession(s)
    await s.keyboard.type('q') // 它自己的防抖写(200 + 800ms)落在组字期间
    await ime.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 })
    await wait(400)
    await ime.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 })
    const seen = []
    for (let i = 0; i < 12; i++) { await wait(300); seen.push(await disk(s)) } // 3.6 秒
    const composing = await s.evaluate(() => !!window.__upage.probe.view().composing)
    await ime.send('Input.insertText', { text: '中文' })
    const t0 = Date.now()
    await s.waitForFunction(() => (window.__upage.vault.get('Unified.md') ?? '').includes('第一段。q中文'), null, { timeout: 4000 }).catch(() => {})
    const settleMs = Date.now() - t0
    const writes = await s.evaluate(() => window.__upage.writes.filter((w) => w.path === 'Unified.md').map((w) => w.text))
    const end = await disk(s)
    record('T7 组字中停顿 3 秒以上:盘上与每一发写都没有半截拼音;提交后在防抖节奏内落盘、组字前打的字也在',
      composing && seen.every((d) => !/zhong/.test(d ?? '')) && writes.every((w) => !/zhong/.test(w)) && end.includes('第一段。q中文') && settleMs < 3500,
      JSON.stringify({ composing, pinyinOnDisk: seen.filter((d) => /zhong/.test(d ?? '')).length, pinyinWrites: writes.filter((w) => /zhong/.test(w)).length, settleMs, end }))
    await s.close()
  }

  // T8:组字中途离场(马上存的那几条路)。
  //   T8a 窗口失焦(页面还活着,计时器一定到点):当场存本机草稿(含组字前的字),盘上不写拼音;提交后照常落盘、草稿删掉
  //   T8b 页面隐藏(之后进程随时可能没了):照旧马上写 —— 组字前打的字当场落盘(此刻盘上暂时带着拼音),提交后改回提交的字
  for (const kind of ['blur', 'hidden']) {
    const s = await open(browser, seed)
    await s.evaluate(() => localStorage.clear())
    await recordDrafts(s)
    await caretAfter(s, 0, '第一段。')
    const ime = await s.context().newCDPSession(s)
    await s.keyboard.type('q')
    await ime.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 })
    await wait(300)
    await s.evaluate((kind) => {
      if (kind === 'blur') { window.dispatchEvent(new Event('blur')); return }
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, kind)
    await wait(150)
    const right = await disk(s)
    const seen = []
    for (let i = 0; i < 8; i++) { await wait(300); seen.push(await disk(s)) } // 2.4 秒
    const stashed = (await draftLog(s)).filter((d) => d.op === 'set').map((d) => d.text)
    await s.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    })
    await ime.send('Input.insertText', { text: '中文' })
    await s.waitForFunction(() => (window.__upage.vault.get('Unified.md') ?? '').includes('第一段。q中文') && !Object.keys(localStorage).some((k) => k.startsWith('amadeus.unsavedDraft:')), null, { timeout: 4000 }).catch(() => {})
    const writes = await s.evaluate(() => window.__upage.writes.filter((w) => w.path === 'Unified.md').map((w) => w.text))
    const end = { disk: await disk(s), keys: await draftKeys(s) }
    const detail = JSON.stringify({ right, stashed, pinyinOnDisk: seen.filter((d) => /zhong/.test(d ?? '')).length, pinyinWrites: writes.filter((w) => /zhong/.test(w)).length, end })
    const settled = end.disk.includes('第一段。q中文') && !end.disk.includes('zhong') && end.keys.length === 0
    if (kind === 'blur') record('T8a 组字中窗口失焦:当场存本机草稿(含组字前的字)、盘上不写拼音;提交后照常落盘,草稿删掉',
      stashed.some((t) => t.includes('第一段。q')) && seen.every((d) => !/zhong/.test(d ?? '')) && writes.every((w) => !/zhong/.test(w)) && settled, detail)
    else record('T8b 组字中页面隐藏:照旧马上写,组字前打的字当场落盘;提交后盘上改回提交的字,草稿删掉',
      (right ?? '').includes('第一段。q') && stashed.some((t) => t.includes('第一段。q')) && settled, detail)
    await s.close()
  }

  // T9:组字结束但文档没变(提交的就是组字串本身,例如回车上屏英文):监听器不会再报一次,推后的那发写必须自己补上
  {
    const s = await open(browser, seed)
    await caretAfter(s, 0, '第一段。')
    const ime = await s.context().newCDPSession(s)
    await s.keyboard.type('q')
    await ime.send('Input.imeSetComposition', { text: 'abc', selectionStart: 3, selectionEnd: 3 })
    await wait(2000) // 跨过 q 的防抖写:被推后
    const mid = await disk(s)
    const n0 = await writeCount(s)
    await ime.send('Input.insertText', { text: 'abc' })
    await s.waitForFunction(() => (window.__upage.vault.get('Unified.md') ?? '').includes('第一段。qabc'), null, { timeout: 4000 }).catch(() => {})
    const end = await disk(s)
    record('T9 组字结束而文档没变:推后的写照样补上(组字前的字与提交的字都落盘)',
      !(mid ?? '').includes('第一段。q') && end.includes('第一段。qabc'), JSON.stringify({ mid, end, writesAfter: (await writeCount(s)) - n0 }))
    await s.close()
  }

  // T10:源码模式(textarea)组字中途停顿:同一道闸(document 上的组字状态),盘上不写拼音,提交后落盘
  {
    const s = await open(browser, seed)
    await s.evaluate(() => window.__upage.setEditorMode('source'))
    await s.waitForSelector('textarea.amx-source')
    await s.evaluate(() => { const t = document.querySelector('textarea.amx-source'); t.focus(); const i = t.value.indexOf('第一段。') + 4; t.setSelectionRange(i, i) })
    const ime = await s.context().newCDPSession(s)
    await s.keyboard.type('q')
    await ime.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 })
    const seen = []
    for (let i = 0; i < 10; i++) { await wait(300); seen.push(await disk(s)) } // 3 秒
    const ta = await s.evaluate(() => document.querySelector('textarea.amx-source').value)
    await ime.send('Input.insertText', { text: '中文' })
    await s.waitForFunction(() => (window.__upage.vault.get('Unified.md') ?? '').includes('第一段。q中文'), null, { timeout: 4000 }).catch(() => {})
    const end = await disk(s)
    record('T10 源码模式组字中停顿:盘上不写拼音,提交后落盘(组字前的字也在)',
      ta.includes('qzhongwen') && seen.every((d) => !/zhong/.test(d ?? '')) && end.includes('第一段。q中文'),
      JSON.stringify({ ta: ta.includes('qzhongwen'), pinyinOnDisk: seen.filter((d) => /zhong/.test(d ?? '')).length, end }))
    await s.close()
  }

  // T11:组字在防抖写到点前一点结束(提交事务的监听器还没把正文报上来,pipe 里仍是拼音):到点不许照写那份拼音
  {
    const s = await open(browser, seed)
    await caretAfter(s, 0, '第一段。')
    const ime = await s.context().newCDPSession(s)
    await ime.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 }) // 监听器 +200ms 报拼音 → 计时 +1000ms
    await wait(880) // 在 +800 ~ +1000 之间提交:提交后的监听器(+200ms)晚于计时到点
    await ime.send('Input.insertText', { text: '中文' })
    await s.waitForFunction(() => (window.__upage.vault.get('Unified.md') ?? '').includes('第一段。中文'), null, { timeout: 4000 }).catch(() => {})
    await wait(300)
    const writes = await s.evaluate(() => window.__upage.writes.filter((w) => w.path === 'Unified.md').map((w) => w.text))
    const end = await disk(s)
    record('T11 组字刚好在防抖到点前结束:到点不写组字中报上来的拼音,提交后的字照常落盘',
      writes.every((w) => !/zhong/.test(w)) && end.includes('第一段。中文'), JSON.stringify({ writes, end }))
    await s.close()
  }

  await sharedDraftWhileWriting(browser, seed, false)
  await sharedDraftWhileWriting(browser, seed, true)
}

// 两个同源标签同时编辑同一篇。B 的写一直在路上，分别在 A 已保存和 A 仍占用草稿槽时失焦。
async function sharedDraftWhileWriting(browser, seed, occupied) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1200, height: 1100 } })
  const a = await open(browser, seed, '', context)
  const b = await open(browser, seed, '', context)
  await a.evaluate(() => localStorage.clear())
  await recordDrafts(a)
  await recordDrafts(b)
  const focus = [await a.evaluate(() => document.hasFocus()), await b.evaluate(() => document.hasFocus())]
  await b.evaluate(() => { window.__upage.casDelayMs = 60000 })
  if (occupied) await a.evaluate(() => { window.__upage.casDelayMs = 2000 })
  await caretAfter(a, 0, '第一段。')
  // A 连打到自己存够两跳为止(第二跳盖的是自己那份)。按结果等、不按时长:机器忙时一跳的耗时变长,节拍会自己放宽。
  const aStart = Date.now()
  do await a.keyboard.type('aaaaa', { delay: 80 })
  while ((await draftLog(a)).filter((d) => d.op === 'set').length < 2 && Date.now() - aStart < 40000)
  const previous = (await draftLog(a)).filter(d => d.op === 'set').at(-1)
  if (!occupied) await a.waitForFunction(k => localStorage.getItem(k) == null, previous.key, { timeout: 10000 })
  await caretAfter(b, 0, '第一段。')
  await b.keyboard.type('BBB')
  await b.evaluate(() => window.dispatchEvent(new Event('blur')))
  const bDraft = (await draftLog(b)).find((d) => d.op === 'set' && d.text.includes('BBB'))
  const original = await b.evaluate(k => localStorage.getItem(k), previous.key)
  const kept = occupied ? bDraft?.key !== previous.key && original === previous.raw : bDraft?.key === previous.key
  await caretAfter(a, 0, 'aaa')
  await a.keyboard.type('c'.repeat(40), { delay: 80 }) // ≈ 3.2s:A 的节拍至少再到点一次
  await wait(2500)
  const aSets = (await draftLog(a)).filter((d) => d.op === 'set')
  const cell = bDraft && await a.evaluate(k => localStorage.getItem(k), bDraft.key)
  const bAt = bDraft?.at ?? Infinity
  const aBefore = aSets.filter((d) => d.at < bAt).length
  const aAfter = aSets.filter((d) => d.at > bAt && (!occupied || d.key === bDraft?.key)).length
  const cellText = cell ? JSON.parse(cell).text : null // B 自己的节拍可能用同样的字再存一遍(时间戳不同),按正文比
  record(occupied ? 'T6b A 的草稿还在时 B 失焦，A 保留原字节，B 单独存稿且不被 A 后续连打覆盖'
    : 'T6 B 用 A 保存后空出的同一槽，A 再次连打不能抢回该槽',
    focus.every(Boolean) && aBefore >= 2 && !!bDraft && kept && aAfter === 0 && cellText === bDraft.text,
    JSON.stringify({ focus, aBefore, aAfter, kept, bStored: bDraft?.text ?? null, cell: cellText }))
  await context.close()
}

async function main() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    const groups = { G: async (b) => { await groupG(b); await groupG9(b) }, H: async (b) => { await groupH(b); await groupH7(b) }, C: groupC, X: groupX, D: groupD, F: groupF, L: groupL, V: groupV, W: groupW, T: groupT }
    for (const [k, fn] of Object.entries(groups)) if (!only.length || only.includes(k)) await fn(browser)
  } finally {
    await browser.close()
  }
  const ok = results.filter(Boolean).length
  console.log(`\n${ok}/${results.length} 通过`)
  process.exit(ok === results.length ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
