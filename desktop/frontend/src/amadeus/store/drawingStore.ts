/** Excalidraw 画板(`.excalidraw.md`)渲染端 store:key = `![[ ]]` 的 ref 原文 → 同一画板的多处嵌入
 *  命中同一 entry,数据共享、写穿互见(照 dbStore 先例)。
 *  比 dbStore 简单:<Excalidraw> 自己持有编辑态,这里只管「初次读盘」+「防抖写回」,不存活场景。
 *  写回 = 在**文件原文**上只换 Drawing 段(见 shared/amadeus/excalidraw/format),
 *  frontmatter / 文本段 / 元素链接段原样保留 —— 抹了就是在 Obsidian 那边毁档。
 *
 *  跨端同步(桌面云端镜像 ↔ web)三件套 —— 白板曾是「整文件后写胜」,两端同时开着就互相覆盖:
 *  1. save() 按 lastSceneJson 去重:视口/选择级 onChange 与合并回声不再写盘;
 *  2. onExternalChange(桌面=watcher/引擎拉回,web=SSE)→ 元素级合并进打开中的画布(appliers);
 *  3. persist 写前预读:文件被别的端改过 → mergeScenes 后再写,不盲盖。 */
import { create } from 'zustand'
import { fileReferenceKey, newFileIdentity, publishFileEntry, refreshCachedFiles } from './fileIdentity'
import { textFingerprint, warmFingerprint } from '@amadeus-shared/writeConflict'
import { parseDrawing, withSceneJson, isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { readBoard, writeBoard, withToolChanges, DEFAULT_BOARD, type BoardSettings } from '@amadeus-shared/excalidraw/board'
import { mergeScenes, type SceneElement, type SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { amadeus } from '../api'
import { isElectronHost } from '../unified/writeSafety'
import { registerQuitSave } from '../../views/openMdEditors'
import { onNotePathGone, usePageStore } from './pageStore'
import { LIMIT_MS, penBusy, penLately, penQuiet, wakePenQuiet } from './penQuiet'

export interface DrawEntry {
  identity?: string
  status: 'loading' | 'ok' | 'missing' | 'corrupt'
  /** ok/corrupt 时为解析出的 vault 相对路径(写回/reveal 用)。 */
  path: string | null
  /** 文件原文;每次写回都在它之上换载荷。 */
  source: string | null
  /** 解析好的场景对象 = 新挂载画布的 initialData 种子。载入时产出,**每次落盘后跟进到最新**:
   *  已挂载的画布自持编辑态不看它,但**下一次挂载**全靠它 —— 不跟进就是「白板关掉重开回到旧内容」
   *  (load 对 ok 态幂等跳过),旧种子上再画一笔还会把磁盘上的新内容盖回去。 */
  scene: SceneLike | null
  /** 纸张 + 网格,来自 frontmatter(见 shared/amadeus/excalidraw/board)。每次 source 推进都跟着重读。 */
  settings: BoardSettings
}

interface DrawStoreState {
  /** Root generation; mounted canvases must remount when same paths change owners. */
  gen: number
  entries: Record<string, DrawEntry>
  /** 幂等加载:已 ok 的 ref 跳过(多处嵌入共用一次载入)。 */
  load(pagePath: string, ref: string): Promise<void>
  /** 强制重读(missing/corrupt 态「重试」)。 */
  reload(pagePath: string, ref: string, reuse?: boolean): Promise<void>
  /** 记下最新场景并防抖落盘;非 ok 态 no-op(损坏文件绝不回写)。 */
  save(ref: string, scene: string | (() => string), owner?: object): void
  /** 新挂载画布的种子:优先取还没落盘的 pendingScene(关了秒开、防抖窗内的竞态),否则 entry.scene。 */
  seedFor(ref: string): SceneLike | null
  /** 立即冲刷单个画板(画布卸载时调):清防抖计时器,pending 场景即刻落盘。 */
  flush(ref: string): Promise<void>
  /** strict is the account-switch barrier: unresolved writes must reject. */
  flushAll(strict?: boolean): Promise<void>
  /** 把一份画板从内存里放掉(笔记本翻远了的页)。path = 完整的库内路径。还开着、还有没写完的、
   *  或有笔记按别的引用嵌着它时什么都不做:那些地方手里的条目不会再自己载入。 */
  release(path: string): void
  /** 改纸张/网格:写 frontmatter,**不碰 Drawing 段**。
   *  收的是**增量**而不是整份快照:面板连点两下(先改纸张、紧接着开网格)时,第二下手里的 settings
   *  还是没落盘的旧值,传整份就会把第一下带回去。增量落在「刚读到的盘面」上合并,两下都留得住。 */
  toolsFor(ref: string): Record<string, unknown>
  setSettings(ref: string, patch: Partial<BoardSettings>): Promise<void>
}

let generation = 0
/** Root generation now: bumps synchronously when the window's vault root changes (subscriber at the end of this file).
 *  The board agent pins it when it claims a command (boardAgent/surface) and hands it to writeDrawingConfirmed. */
export const drawingGeneration = (): number => generation
const identityOf = (ref: string): string => useDrawStore.getState().entries[ref]?.identity ?? ref
const pendingSettings = new Map<string, Partial<BoardSettings>>()
function updateEntry(ref: string, patch: Partial<DrawEntry>): void {
  useDrawStore.setState(s => {
    const current = s.entries[ref]
    if (!current) return s
    // 每次存盘都重读一遍 frontmatter。内容没变就留着原对象,画布不用跟着重渲染。
    const settings = patch.settings && JSON.stringify(patch.settings) === JSON.stringify(current.settings) ? current.settings : patch.settings ?? current.settings
    return { entries: publishFileEntry(s.entries, ref, { ...current, ...patch, settings }) }
  })
}
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
/** ref → 待落盘的场景 JSON(只留最后一次)。 */
const pendingScene = new Map<string, string>()
/** ref → 待落盘的那份场景是哪块画布报的。并过别处的内容、或不是画布报的,就没有。 */
const sceneOwner = new Map<string, object>()
/** ref → 从什么时候起有东西没存。 */
const dirtySince = new Map<string, number>()
// While the pen is down, keep the latest scene available for an immediate flush or remount.
const inkDrafts = new Map<string, { owner?: object; read: () => string }>()
const sceneRevisions = new Map<string, number>()
/** ref → 最近一次「与盘面一致」的场景 JSON(load/persist/外部合并时推进)。save 去重基线。 */
const lastSceneJson = new Map<string, string>()
/** 画板的 onChange 是鼠标级高频(拖一根线就几十次)→ 比 dbStore 的 500ms 更宽。 */
const SAVE_DELAY = 800

/** 正等着结果的冲刷(关画布、退出、切到后台、Agent 要写、改纸张、写在图片页上的笔)。有一个在等,这份画板的计时存盘就不再等停笔。 */
const urgent = new Map<string, number>()
let urgentAll = 0
const hurried = (ref: string): boolean => urgentAll > 0 || urgent.has(ref)
async function urgently<T>(ref: string, run: () => Promise<T>): Promise<T> {
  urgent.set(ref, (urgent.get(ref) ?? 0) + 1)
  wakePenQuiet()
  try {
    return await run()
  } finally {
    const left = (urgent.get(ref) ?? 1) - 1
    if (left > 0) urgent.set(ref, left)
    else urgent.delete(ref)
  }
}
/** 计时存盘在每一段重活之前调:正在画就等停笔。没在画时不产生等待。 */
async function untilQuiet(ref: string, since: number): Promise<void> {
  const gen = generation
  if (!hurried(ref) && penBusy(Date.now() - since)) await penQuiet(since, () => gen !== generation || hurried(ref))
}
/** 让出主线程一次,攒着的触点先处理;其间又落笔就等它停。 */
async function breathe(ref: string, since: number): Promise<void> {
  if (hurried(ref) || !penLately()) return
  await new Promise<void>((done) => setTimeout(done, 0))
  await untilQuiet(ref, since)
}

/** 活画布的「远端场景应用器」:由 ExcalidrawCanvas 注册(合并逻辑在 lazy chunk 内,
 *  这里绝不 import @excalidraw/excalidraw)。同一画板多处嵌入 → 多个应用器。
 *  第二个参数只在 Agent 写(board_edit / 聊天卡「撤销这次修改」,见 writeDrawingConfirmed)时给:
 *  新 Xuan 把这次写记进打开白板的画布历史(每次写一步,Ctrl+Z 可撤);旧 Xuan 的应用器只收一个参数,自然忽略。
 *  agentTurn 必填:与 Xuan 0.2.0 的 RemoteApplyOptions 同形(参数逆变,可选在这边就赋不给它的应用器)。 */
export interface DrawingApplyHint { agentTurn: string }
export type DrawingRemoteApplier = (remote: SceneLike, hint?: DrawingApplyHint) => void
/** 应用器 → 它那块画布的 owner(与 save 的第三个参数是同一个对象)。 */
const appliers = new Map<string, Map<DrawingRemoteApplier, object | undefined>>()
export function registerDrawingApplier(ref: string, fn: DrawingRemoteApplier, owner?: object): () => void {
  ref = identityOf(ref)
  let set = appliers.get(ref)
  if (!set) {
    set = new Map()
    appliers.set(ref, set)
  }
  set.set(fn, owner)
  return () => {
    set.delete(fn)
    if (!set.size && appliers.get(ref) === set) appliers.delete(ref)
  }
}

const fanoutRemote = (ref: string, remote: SceneLike, hint?: DrawingApplyHint): void => {
  for (const fn of appliers.get(ref)?.keys() ?? []) {
    try {
      fn(remote, hint)
    } catch {
      /* 画布侧异常不打断 store */
    }
  }
}

const tryParseScene = (json: string): SceneLike | null => {
  try {
    return JSON.parse(json) as SceneLike
  } catch {
    return null
  }
}

/** 外部变更(watcher/SSE,自写回声已在事件源过滤)→ 重读文件,元素级合并进内存态与活画布。
 *  同一路径可能挂多个 ref(独立视图用全路径、笔记嵌入用 `![[X.excalidraw]]` 原文)→ 逐个处理。 */
async function applyExternal(rawPath: string): Promise<void> {
  const gen = generation
  const p = rawPath.replace(/\\/g, '/')
  if (!isDrawingPath(p)) return
  const s = useDrawStore.getState()
  const seen = new Set<string>()
  for (const [alias, e] of Object.entries(s.entries)) {
    const ref = e.identity ?? alias
    if (seen.has(ref)) continue
    seen.add(ref)
    if (!e.path || e.path.replace(/\\/g, '/') !== p) continue
    if (e.status !== 'ok') {
      await s.reload(p, p) // 损坏的文件也占一个补读名额，等它读完再看下一个
      continue
    }
    try {
      const since = Date.now()
      let r: Awaited<ReturnType<typeof amadeus.readDrawing>>
      for (;;) {
        await untilQuiet(ref, since)
        const before = useDrawStore.getState().entries[ref]?.source
        r = await amadeus.readDrawing(e.path, e.path)
        if (!penBusy(Date.now() - since) || hurried(ref)) break
        // 读回来时正在画:等停笔再合并。等的时候这份画板自己存过盘,手里这份就旧了,重读。
        await untilQuiet(ref, since)
        if (gen !== generation || useDrawStore.getState().entries[ref]?.source === before) break
      }
      if (gen !== generation) return
      if (useDrawStore.getState().entries[ref]?.path !== e.path) continue
      if (r.status !== 'ok') continue // 删除/移动交给 structureChange/树
      const parsed = parseDrawing(r.source)
      const remote = parsed ? tryParseScene(parsed.sceneJson) : null
      if (!parsed || !remote) continue // 对面写了坏档:本端保持现状
      const localSeed = (s.seedFor(ref) ?? e.scene ?? {}) as SceneLike
      const merged = mergeScenes(localSeed, remote)
      // 远端落盘态成为去重基线:本端无增量时,画布应用合并后的 onChange 回声不再写盘。
      lastSceneJson.set(ref, parsed.sceneJson)
      // 防抖窗内有未落盘笔画:计划中的那次写升级为合并结果(画布活着时其 onChange 会再覆盖,等价)。
      if (pendingScene.has(ref)) mergedScene(ref, JSON.stringify(merged))
      updateEntry(ref, { source: r.source, scene: merged as SceneLike, settings: readBoard(r.source) })
      fanoutRemote(ref, remote)
    } catch {
      /* 读失败:保持现状,下次事件再试 */
    }
  }
}

/** 同一份文件的写必须排队。防抖 persist 与 setSettings 是两条独立的「读-改-写」:计时器已清、
 *  pendingScene 已被取走之后,flush() 察觉不到「有一次 persist 正在飞」,两边各自基于旧原文整文件写回
 *  → 后落地的那次把对方抹掉(丢笔画或丢设置)。
 *  按**解析出的 path** 排队而非 ref:同一份画板可能被独立视图(全路径)与笔记内嵌(`![[X]]` 原文)
 *  两个 ref 同时打开。ponytail: 进程内串行足够(写的是本机文件);跨进程/跨端的竞态仍靠 persist 的读-合并-写。 */
const writeChain = new Map<string, Promise<unknown>>()
const inkHolders = new Set<() => void>()
const quitSaveChanged = registerQuitSave({
  // 上下滚动的画布只需交一次笔。交完仍挂着的画布不触发重试。
  unsaved: (retry) => inkDrafts.size > 0 || pendingScene.size > 0 || pendingSettings.size > 0 ||
    saveTimers.size > 0 || writeChain.size > 0 || (!retry && inkHolders.size > 0),
  save: () => useDrawStore.getState().flushAll(),
})

function serialize<T>(ref: string, fn: () => Promise<T>): Promise<T> {
  const key = useDrawStore.getState().entries[ref]?.path ?? ref
  const prev = writeChain.get(key) ?? Promise.resolve()
  const gen = generation
  const guarded = (): Promise<T> | T => gen === generation ? fn() : undefined as T
  const run = prev.then(guarded, guarded) // Retired-root queued work cannot start against a new root.
  const tail = run.catch(() => {})
  writeChain.set(key, tail)
  quitSaveChanged()
  void tail.then(() => {
    if (writeChain.get(key) !== tail) return
    writeChain.delete(key)
    quitSaveChanged()
  })
  return run
}

/** 待落盘的场景并进了别处的内容:不再等于哪一块画布此刻的样子。 */
function mergedScene(ref: string, json: string): void {
  pendingScene.set(ref, json)
  sceneOwner.delete(ref)
}

function rememberScene(ref: string, json: string, owner?: object): boolean {
  if (lastSceneJson.get(ref) === json || pendingScene.get(ref) === json) return false
  pendingScene.set(ref, json)
  if (owner) sceneOwner.set(ref, owner)
  else sceneOwner.delete(ref)
  sceneRevisions.set(ref, (sceneRevisions.get(ref) ?? 0) + 1)
  quitSaveChanged()
  return true
}

function captureInk(ref: string): void {
  const draft = inkDrafts.get(ref)
  if (!draft) return
  rememberScene(ref, draft.read(), draft.owner)
  inkDrafts.delete(ref)
  quitSaveChanged()
}

const persist = (ref: string, patient = false): Promise<void> => { ref = identityOf(ref); return serialize(ref, () => persistNow(ref, patient)) }

/** 挂着的只有一块画布,手里的场景(和它之后又报的)都来自它。 */
function onlyFrom(ref: string, owner: object | undefined): boolean {
  const on = appliers.get(ref)
  if (!owner || on?.size !== 1 || (holds.get(ref) ?? 0) > 1 || [...on.values()][0] !== owner) return false
  const draft = inkDrafts.get(ref)
  return (!draft || draft.owner === owner) && (!pendingScene.has(ref) || sceneOwner.get(ref) === owner)
}

/** patient = 计时存盘:解析、序列化、算指纹都避开正在画的一笔(见 penQuiet)。等停笔之后才向画布取场景;
 *  取完以后又画的留在待写里,下一次存。 */
async function persistNow(ref: string, patient = false): Promise<void> {
  dirtySince.delete(ref)
  const gen = generation
  const since = Date.now()
  const moved = (path: string): boolean => gen !== generation || useDrawStore.getState().entries[ref]?.path !== path
  if (patient) await untilQuiet(ref, since)
  captureInk(ref)
  const e = useDrawStore.getState().entries[ref]
  if (!pendingScene.has(ref) || !e || e.status !== 'ok' || !e.path || !e.source) return
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fresh = await amadeus.readDrawing(e.path, e.path)
      if (moved(e.path)) return
      if (fresh.status !== 'ok') return // Never recreate a deleted/moved drawing.
      if (patient) {
        await untilQuiet(ref, since)
        if (moved(e.path)) return
        if (inkDrafts.has(ref)) {
          captureInk(ref)
          await breathe(ref, since)
          if (moved(e.path)) return
        }
      }
      const queued = pendingScene.get(ref)
      const revision = sceneRevisions.get(ref)
      const owner = sceneOwner.get(ref)
      if (queued === undefined) return
      const mine = tryParseScene(queued)
      if (!mine) return
      // The file is still the one this entry was read from or last wrote: nothing to merge, nothing to parse.
      const unchanged = fresh.source === useDrawStore.getState().entries[ref]?.source
      let scene = mine
      let sceneJson = queued
      if (!unchanged) {
        const parsed = parseDrawing(fresh.source)
        const remote = parsed ? tryParseScene(parsed.sceneJson) : null
        if (!remote) return
        scene = mergeScenes(mine, remote)
        sceneJson = JSON.stringify(scene)
      }
      const next = withSceneJson(fresh.source, sceneJson)
      if (!next) return
      if (patient) {
        // The host fingerprints the new text once the write is answered, when the next stroke may be under way.
        for (const text of [fresh.source, next]) {
          await breathe(ref, since)
          await warmFingerprint(text, () => breathe(ref, since))
        }
        if (moved(e.path)) return
      }
      const result = await amadeus.writeDrawing(e.path, next, textFingerprint(fresh.source))
      if (moved(e.path)) return
      if (result?.ok === false) continue
      // The only canvas on this file is the one this scene came from, and the file held nothing it had not seen: what it
      // drew meanwhile already contains this write, so there is nothing to merge and nothing to hand back. A canvas that
      // closed after its last stroke does not count: the one still open has not seen that stroke.
      const alone = unchanged && onlyFrom(ref, owner)
      if (!alone) captureInk(ref) // Include edits made while the write was in flight in the remote merge.
      lastSceneJson.set(ref, sceneJson)
      if (sceneRevisions.get(ref) === revision) pendingScene.delete(ref)
      // Edits added during CAS remain pending and receive the committed remote
      // elements as well, so their next save cannot regress the merged scene.
      const remaining = pendingScene.get(ref)
      if (remaining && !alone) mergedScene(ref, JSON.stringify(mergeScenes(tryParseScene(remaining) ?? {}, scene)))
      updateEntry(ref, { source: next, scene, settings: readBoard(next) })
      if (!alone) fanoutRemote(ref, scene)
      return
    } catch {
      return // pending is retained; strict flush reports failure.
    }
  }
}

/** 画布上还没落盘的场景与盘面相比有没有元素级改动:版本 / nonce 不同、盘上没有的新元素、盘上活着的元素画布里没了。
 *  只差视口 / appState(平移缩放)不算 —— 不该因此拒掉 Agent 的写。 */
function unsavedElementEdits(pending: SceneLike, disk: SceneLike): boolean {
  const onDisk = new Map((disk.elements ?? []).map(e => [e.id, e]))
  const seen = new Set<string>()
  for (const e of pending.elements ?? []) {
    const d = onDisk.get(e.id)
    seen.add(e.id)
    if (!d || (d.version ?? 0) !== (e.version ?? 0) || (d.versionNonce ?? 0) !== (e.versionNonce ?? 0)) return true
  }
  return (disk.elements ?? []).some(d => !d.isDeleted && !seen.has(d.id))
}

export type ConfirmedDrawingWrite<T> =
  | { status: 'written'; value: T; scene: SceneLike }
  | { status: 'declined'; value: T }
  /** 文件不在 / 被挪走 / 解析出的路径不是请求的那份。 */
  | { status: 'missing' }
  /** 文件在,但认不出 Drawing 段:绝不回写。 */
  | { status: 'corrupt' }
  /** 算新场景期间画布上有了还没落盘的元素改动(用户在画):没写。调用方按 stale 处理(重读再来)。 */
  | { status: 'changed' }
  | { status: 'failed'; reason: 'conflict' | 'deadline' | 'root' | 'error'; error?: string }

/** Agent 写画板(board_edit 与聊天卡的撤销;调用方 amadeus/boardAgent)。与 persistNow 的区别 = **绝不静默合并**:
 *  persistNow 遇到盘面变了就 mergeScenes 后照写、失败只留 pending 不报;Agent 写必须基于「此刻盘上 + 画布上的全部改动」,
 *  对不上就不写,并把确切结果告诉调用方(引擎要据此回答模型)。
 *  1. load 进 store(没开过的板也走同一套 entry / 队列),flush 清计时器、冲掉待写笔画;
 *  2. 进本路径的写队列(serialize,与 persist / setSettings 互斥),槽内再补冲一次 flush 之后才到的笔画
 *     (直接调 persistNow —— 在槽内调 flush 会排到自己后面、死锁);
 *  3. 读盘 → build(盘面场景) —— build 自己做版本比对,返回无 scene = 拒写(stale / invalid);
 *  4. 写前再看一眼:build 期间画布上又有了元素级改动(unsavedElementEdits)→ changed;过了期限(引擎已不再等)→ deadline;
 *  5. CAS 写(base = 刚读到原文的 textFingerprint)。输了 → 重读一次、再调一次 build(revision 变了它会拒写);再输 → conflict;
 *  6. 写成:去重基线、在途笔画并入已提交场景、entry(source / scene / settings)与 persistNow 成功分支一致,再带 hint 扇出给活画布。
 *  build 在写队列槽内运行:里面不许再调本 store 的 flush / setSettings(同一路径会死锁)。
 *  opts.generation:调用方更早钉住的根代数(Agent 认领命令那一刻,drawingGeneration());那之后换过库 → 一开始就
 *  failed/root、一笔不读不写(否则命令等 Xuan 加载期间切到另一个库,就落进那个库里同名的板)。 */
export async function writeDrawingConfirmed<T>(
  path: string,
  build: (disk: { scene: SceneLike; source: string }, attempt: number) => Promise<{ scene?: SceneLike; value: T }>,
  opts: { hint?: DrawingApplyHint; deadline?: number; generation?: number } = {},
): Promise<ConfirmedDrawingWrite<T>> {
  const gen = opts.generation ?? generation
  if (gen !== generation) return { status: 'failed', reason: 'root' }
  try {
    await useDrawStore.getState().load(path, path)
    if (gen !== generation) return { status: 'failed', reason: 'root' }
    const e = useDrawStore.getState().entries[path]
    if (!e || e.path !== path || e.status === 'missing' || e.status === 'loading') return { status: 'missing' }
    if (e.status !== 'ok') return { status: 'corrupt' }
    const ref = identityOf(path)
    const out = await urgently(ref, async () => { await useDrawStore.getState().flush(ref); return serialize(ref, async (): Promise<ConfirmedDrawingWrite<T>> => {
      const lost = (): ConfirmedDrawingWrite<T> | null =>
        gen !== generation ? { status: 'failed', reason: 'root' } : useDrawStore.getState().entries[ref]?.path !== path ? { status: 'missing' } : null
      captureInk(ref)
      if (pendingScene.has(ref)) await persistNow(ref)
      for (let attempt = 0; attempt < 2; attempt++) {
        let gone = lost()
        if (gone) return gone
        const fresh = await amadeus.readDrawing(path, path)
        if ((gone = lost())) return gone
        if (fresh.status !== 'ok' || fresh.path.replace(/\\/g, '/') !== path) return { status: 'missing' }
        const parsed = parseDrawing(fresh.source)
        const disk = parsed ? tryParseScene(parsed.sceneJson) : null
        if (!disk) return { status: 'corrupt' }
        const built = await build({ scene: disk, source: fresh.source }, attempt)
        if ((gone = lost())) return gone
        if (!built.scene) return { status: 'declined', value: built.value }
        const sceneJson = JSON.stringify(built.scene)
        const next = withSceneJson(fresh.source, sceneJson)
        if (!next) return { status: 'corrupt' }
        captureInk(ref)
        const pending = pendingScene.has(ref) ? tryParseScene(pendingScene.get(ref)!) : null
        if (pending && unsavedElementEdits(pending, disk)) return { status: 'changed' }
        if (opts.deadline !== undefined && Date.now() > opts.deadline) return { status: 'failed', reason: 'deadline' }
        const result = await amadeus.writeDrawing(path, next, textFingerprint(fresh.source))
        if ((gone = lost())) return { status: 'failed', reason: 'root', error: 'the vault changed while the board was being written' }
        if (result?.ok === false) continue
        // 以下与 persistNow 成功分支同构:新盘面成为去重基线;写的同时画进来的笔画保留为 pending,
        // 但并入已提交的场景 —— 否则下次 persist 时 fresh.source === entry.source,会把不含 Agent 改动的旧画布整份写回。
        const scene = tryParseScene(sceneJson)!
        lastSceneJson.set(ref, sceneJson)
        captureInk(ref)
        const remaining = pendingScene.get(ref)
        if (remaining) mergedScene(ref, JSON.stringify(mergeScenes(tryParseScene(remaining) ?? {}, scene)))
        updateEntry(ref, { source: next, scene, settings: readBoard(next) })
        fanoutRemote(ref, scene, opts.hint)
        return { status: 'written', value: built.value, scene }
      }
      return { status: 'failed', reason: 'conflict' }
    }) })
    // serialize 在根已换代时不跑 fn、回 undefined:当失败,不当写成。
    return out ?? { status: 'failed', reason: 'root' }
  } catch (err) {
    return { status: 'failed', reason: 'error', error: err instanceof Error ? err.message : String(err) }
  }
}

function uncommittedFields(queued: Record<string, unknown> = {}, written: Record<string, unknown> = {}) {
  return Object.fromEntries(Object.entries(queued).filter(([key, value]) => written[key] !== value))
}

function withSettings(source: string, patch: Partial<BoardSettings>): string {
  const { tools, ...paper } = patch
  const board = Object.keys(paper).length ? writeBoard(source, { ...readBoard(source), ...paper }) : source
  return tools ? withToolChanges(board, tools) : board
}

async function persistSettings(ref: string, patient = false): Promise<void> {
  const gen = generation
  const since = Date.now()
  const patch = pendingSettings.get(ref)
  const e = useDrawStore.getState().entries[ref]
  if (!patch || !e?.path || e.status !== 'ok') return
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fresh = await amadeus.readDrawing(e.path, e.path)
      if (gen !== generation || useDrawStore.getState().entries[ref]?.path !== e.path) return
      if (fresh.status !== 'ok') return
      if (patient) {
        await untilQuiet(ref, since)
        if (gen !== generation || useDrawStore.getState().entries[ref]?.path !== e.path) return
      }
      const unchanged = fresh.source === useDrawStore.getState().entries[ref]?.source
      const parsed = unchanged ? null : parseDrawing(fresh.source)
      const scene = parsed ? tryParseScene(parsed.sceneJson) : null
      if (!unchanged && !scene) return // An external edit may have replaced the drawing since it was opened.
      const source = withSettings(fresh.source, patch)
      if (patient) {
        for (const text of [fresh.source, source]) await warmFingerprint(text, () => breathe(ref, since)) // See persistNow.
        if (gen !== generation || useDrawStore.getState().entries[ref]?.path !== e.path) return
      }
      const result = source === fresh.source ? undefined : await amadeus.writeDrawing(e.path, source, textFingerprint(fresh.source))
      if (gen !== generation || useDrawStore.getState().entries[ref]?.path !== e.path) return
      if (result?.ok === false) continue
      const queued = pendingSettings.get(ref)
      if (queued === patch) pendingSettings.delete(ref)
      else if (queued) {
        const { tools, ...paper } = patch
        const { tools: queuedTools, ...queuedPaper } = queued
        const rest = uncommittedFields(queuedPaper, paper)
        const toolChanges = uncommittedFields(queuedTools, tools)
        if (Object.keys(toolChanges).length) rest.tools = toolChanges
        if (Object.keys(rest).length) pendingSettings.set(ref, rest)
        else pendingSettings.delete(ref)
      }
      // Same scene as before: only the settings moved. Ink queued meanwhile needs nothing from this write.
      if (!parsed || !scene) {
        updateEntry(ref, { source, settings: readBoard(source) })
        return
      }
      // A stroke can queue while this settings write awaits IPC. Carry remote ink
      // into it before advancing its disk baseline, even if the canvas just closed.
      captureInk(ref)
      const queuedScene = pendingScene.get(ref)
      if (queuedScene && e.source !== fresh.source && parseDrawing(e.source ?? '')?.sceneJson !== parsed.sceneJson) {
        const mine = tryParseScene(queuedScene)
        if (mine) mergedScene(ref, JSON.stringify(mergeScenes(mine, scene)))
      }
      updateEntry(ref, { source, settings: readBoard(source), scene: scene as SceneLike })
      fanoutRemote(ref, scene)
      return
    } catch { return }
  }
}

function scheduleFlush(ref: string): void {
  clearTimeout(saveTimers.get(ref))
  // 一直不停地写,每一笔都会把计时推后:从第一处没存的改动算起,最多推这么久。
  const since = dirtySince.get(ref) ?? Date.now()
  dirtySince.set(ref, since)
  const left = Math.max(0, since + LIMIT_MS - Date.now())
  saveTimers.set(ref, setTimeout(() => { void flushQueued(ref, true) }, Math.min(SAVE_DELAY, left)))
  quitSaveChanged()
}

async function flushQueued(ref: string, patient = false): Promise<void> {
  const t = saveTimers.get(ref)
  // 只看过的画布卸载时也会 flush。没有待写内容就不占写队列。
  if (!t && !inkDrafts.has(ref) && !pendingScene.has(ref) && !pendingSettings.has(ref)
    && !writeChain.has(useDrawStore.getState().entries[ref]?.path ?? ref)) return
  if (t) {
    clearTimeout(t)
    saveTimers.delete(ref)
  }
  await persist(ref, patient)
  if (pendingSettings.has(ref)) await serialize(ref, () => persistSettings(ref, patient))
}

/** 写在这一页上、但那一刻它没有画布的笔(笔记本上下滚动):接在它已有的内容后面。
 *  当场进「待写」,从此和画布自己画的一笔一样走落盘、合并、退出前冲刷;挂着的画布(睡着的、还在装的)同一刻收到,
 *  不然它们下次整份存场景会把这几笔冲掉。同一个 id 给两次只算一次。返回 false = 这份文件没读进来或不能写,笔没有收下。 */
export function appendInk(ref: string, ink: readonly SceneElement[]): boolean {
  ref = identityOf(ref)
  if (useDrawStore.getState().entries[ref]?.status !== 'ok') return false
  const scene = useDrawStore.getState().seedFor(ref)
  if (!scene) return false
  const have = new Set((scene.elements ?? []).map((e) => e.id))
  // index 是另一块画布编的,在这里没有意义;空着 = 排在最后,引擎载入时补上
  const fresh = ink.filter((e) => !have.has(e.id)).map((e) => ({ ...e, index: null }))
  if (!fresh.length) return true
  const next = { ...scene, elements: [...(scene.elements ?? []), ...fresh] }
  rememberScene(ref, JSON.stringify(next))
  fanoutRemote(ref, next)
  void useDrawStore.getState().flush(ref)
  return true
}

/** 手里可能还攥着没交的笔的画布(笔记本上下滚动时写在图片页上的)。`handOver` 当场经 appendInk 全交出来。返回注销。 */
export function registerInkHolder(handOver: () => void): () => void {
  inkHolders.add(handOver)
  quitSaveChanged()
  return () => { if (inkHolders.delete(handOver)) quitSaveChanged() }
}
/** 要读、关、删页文件之前先叫一声:没交的笔这时才进「待写」。 */
export function collectInk(): void {
  for (const handOver of [...inkHolders]) {
    try { handOver() } catch { /* 一块画布出错不挡别的画布 */ }
  }
}

/** flush 之后还有没写进盘的改动(盘写不了、文件被占着)。 */
export function drawingUnsaved(ref: string): boolean {
  ref = identityOf(ref)
  captureInk(ref)
  return pendingScene.has(ref) || pendingSettings.has(ref)
}

const holds = new Map<string, number>()
/** 有画布挂着这份文件。画布从挂上到注册 applier 之间要等引擎装好,这段时间 release 也不能把它放掉。返回松手。 */
export function holdDrawing(ref: string): () => void {
  ref = identityOf(ref)
  holds.set(ref, (holds.get(ref) ?? 0) + 1)
  return () => {
    const left = (holds.get(ref) ?? 1) - 1
    if (left) holds.set(ref, left)
    else holds.delete(ref)
  }
}

export const useDrawStore = create<DrawStoreState>((set, get) => ({
  entries: {},
  gen: generation,

  async load(pagePath, ref) {
    const key = fileReferenceKey(pagePath, ref)
    const cur = get().entries[key]
    if (cur && cur.status !== 'missing' && (pagePath !== ref || cur.path === ref)) return
    await get().reload(pagePath, ref, true)
  },

  async reload(pagePath, ref, reuse = false) {
    if (!usePageStore.getState().vaultRoot) return
    const gen = generation
    const key = fileReferenceKey(pagePath, ref)
    const previous = get().entries[key]
    if (!previous) set((s) => ({ entries: { ...s.entries, [key]: { status: 'loading', path: null, source: null, scene: null, settings: DEFAULT_BOARD } } }))
    let entry: DrawEntry = { status: 'missing', path: null, source: null, scene: null, settings: DEFAULT_BOARD }
    try {
      const r = await amadeus.readDrawing(pagePath, ref)
      if (gen !== generation) return
      // 文件在补读期间挪走、删掉或已经修好，旧结果不能再接管它的引用。
      if (pagePath === ref && previous?.path === ref && get().entries[key] !== previous) return
      if (r.status === 'ok') {
        const existing = Object.values(get().entries).find(e => e.path === r.path && e.identity)
        if (reuse && existing) entry = existing
        else {
          const parsed = parseDrawing(r.source)
          const scene = parsed ? tryParseScene(parsed.sceneJson) as SceneLike | null : null
          const identity = existing?.identity ?? newFileIdentity()
          entry = { status: scene ? 'ok' : 'corrupt', path: r.path, source: r.source, scene, settings: readBoard(r.source), identity }
          if (scene && parsed) lastSceneJson.set(identity, parsed.sceneJson)
        }
      }
    } catch {
      if (previous) return
    }
    if (gen !== generation) return
    set((s) => ({ entries: publishFileEntry(s.entries, key, entry) }))
  },

  save(ref, scene, owner) {
    ref = identityOf(ref)
    if (get().entries[ref]?.status !== 'ok') return
    // A complete snapshot supersedes earlier samples from this canvas. An echo from
    // a different embed must go through the existing deduplication check independently.
    if (inkDrafts.has(ref) && inkDrafts.get(ref)?.owner !== owner) captureInk(ref)
    if (typeof scene === 'function') {
      inkDrafts.set(ref, { owner, read: scene })
    } else {
      inkDrafts.delete(ref)
      if (!rememberScene(ref, scene, owner)) { quitSaveChanged(); return }
    }
    scheduleFlush(ref)
  },

  seedFor(ref) {
    ref = identityOf(ref)
    captureInk(ref)
    const pending = pendingScene.get(ref)
    if (pending !== undefined) {
      try {
        return JSON.parse(pending)
      } catch {
        /* 回落 entry.scene */
      }
    }
    return get().entries[ref]?.scene ?? null
  },

  flush(ref) {
    ref = identityOf(ref)
    return urgently(ref, () => flushQueued(ref))
  },

  async flushAll(strict = false) {
    urgentAll++
    wakePenQuiet()
    try {
      collectInk()
      // Timers are removed before asynchronous IO starts. Wait for the path queues
      // as well, including scene/settings writes already in progress.
      for (const t of saveTimers.values()) clearTimeout(t)
      saveTimers.clear()
      quitSaveChanged()
      await Promise.all([...writeChain.values()])
      const refs = new Set([...pendingScene.keys(), ...inkDrafts.keys()])
      await Promise.all([...refs].map((r) => persist(r)))
      await Promise.all([...pendingSettings.keys()].map(ref => serialize(ref, () => persistSettings(ref))))
      // Applying the committed scene can synchronously report the same pen draft.
      // Resolve those echoes before treating pending data as a failed account barrier.
      if (strict) for (const ref of inkDrafts.keys()) captureInk(ref)
      if (strict && (pendingScene.size || pendingSettings.size)) {
        throw new Error(`Drawing changes could not be saved: ${[...pendingScene.keys()].join(', ')}`)
      }
    } finally {
      urgentAll--
    }
  },

  release(path) {
    const e = get().entries[path]
    if (!e || e.status === 'loading') return
    const ref = e.identity ?? path
    if (holds.has(ref) || appliers.has(ref) || inkDrafts.has(ref) || pendingScene.has(ref) || pendingSettings.has(ref) || saveTimers.has(ref) || writeChain.has(path)) return
    const keys = Object.entries(get().entries).filter(([, x]) => x === e).map(([key]) => key)
    if (keys.some((key) => key !== path && key !== ref)) return
    sceneRevisions.delete(ref)
    lastSceneJson.delete(ref)
    set((s) => ({ entries: Object.fromEntries(Object.entries(s.entries).filter(([key]) => !keys.includes(key))) }))
  },

  toolsFor(ref) {
    ref = identityOf(ref)
    return { ...get().entries[ref]?.settings.tools, ...pendingSettings.get(ref)?.tools }
  },

  async setSettings(ref, patch) {
    ref = identityOf(ref)
    const pending = pendingSettings.get(ref)
    pendingSettings.set(ref, { ...pending, ...patch, ...(patch.tools ? { tools: { ...pending?.tools, ...patch.tools } } : {}) })
    quitSaveChanged()
    if (patch.tools) scheduleFlush(ref)
    else await get().flush(ref)
  },
}))

// 外部变更 → 热合并(桌面=chokidar watcher/引擎拉回镜像;web=SSE onPageChange;
// 两端事件源都已过滤自写回声:自写账本 / clientId+seq)。dbStore 同款模块级订阅。
amadeus?.onExternalChange?.((p) => {
  // amadeus 也可能整个 undefined(web harness/无桥环境),方法级 ?. 拦不住
  void applyExternal(p)
})

amadeus?.onStructureChange?.((reason) => {
  if (reason !== 'replay-gap') return
  void refreshCachedFiles(useDrawStore.getState, applyExternal)
})

// 树上挪走 / 删除之后:同 dbStore —— 白板写同样缺文件即新建。挪走 → 条目改指,还挂着旧引用的画布接着画
// 落到新位置;删除 → 清掉待写与去重基线,标缺失(画布卸载时的 flush 也就无事可写)。
onNotePathGone((from, kind, to) => {
  const dead = (p: string | null): p is string => !!p && (kind === 'file' ? p === from : p === from || p.startsWith(`${from}/`))
  const refs = Object.keys(useDrawStore.getState().entries).filter((ref) => dead(useDrawStore.getState().entries[ref].path))
  if (!refs.length) return
  if (!to) {
    for (const ref of refs) {
      clearTimeout(saveTimers.get(ref))
      saveTimers.delete(ref)
      inkDrafts.delete(ref)
      pendingScene.delete(ref)
      sceneRevisions.delete(ref)
      pendingSettings.delete(ref)
      lastSceneJson.delete(ref)
    }
    quitSaveChanged()
  }
  useDrawStore.setState((s) => {
    const entries = { ...s.entries }
    for (const ref of refs) {
      const e = entries[ref]
      if (!dead(e.path)) continue
      const updated: DrawEntry = to
        ? { ...e, path: kind === 'file' ? to : to + e.path!.slice(from.length) }
        : { status: 'missing', path: null, source: null, scene: null, settings: DEFAULT_BOARD, identity: e.identity }
      Object.assign(entries, publishFileEntry(entries, ref, updated))
    }
    return { entries }
  })
})

// 只有本地桌面桥能在关窗时当场把写入交给主进程核对原文指纹。在线库的桥要先预读，关窗时这一笔仍可能丢失。
// 其他宿主可能直接覆盖文件。
// 直接写不确认落盘。关窗若被取消,仍由 flushAll 等待写队列、合并和收尾。
function writeOnUnload(): void {
  if (!isElectronHost()) return
  // 图片页的笔交给 appendInk 才进入 pendingScene。它排队的预读不影响本次写入用的原文指纹。
  collectInk()
  const { entries } = useDrawStore.getState()
  const refs = new Set([...inkDrafts.keys(), ...pendingScene.keys(), ...pendingSettings.keys()])
  for (const ref of refs) {
    const entry = entries[ref]
    if (entry?.status !== 'ok' || !entry.path || !entry.source) continue
    try {
      const draft = inkDrafts.get(ref)?.read()
      const scene = draft !== undefined && draft !== lastSceneJson.get(ref) ? draft : pendingScene.get(ref)
      const patch = pendingSettings.get(ref)
      if (scene === undefined && !patch) continue
      if (scene !== undefined && !tryParseScene(scene)) continue
      const next = scene === undefined ? entry.source : withSceneJson(entry.source, scene)
      if (!next) continue
      const source = patch ? withSettings(next, patch) : next
      if (source !== entry.source) {
        void amadeus.writeDrawing(entry.path, source, textFingerprint(entry.source)).catch(() => {})
      }
    } catch { /* 一份画板取不到快照不挡其他画板 */ }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    writeOnUnload()
    void useDrawStore.getState().flushAll().catch(() => {})
  })
}
// 手机切到后台后随时可能被系统收掉,没有 beforeunload。转入后台这一刻就把等着的都写出去。
if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void useDrawStore.getState().flushAll().catch(() => {})
  }, true)
}


// Account transitions flush before changing this root. Cache keys are relative
// refs, so retaining either scenes or deduplication baselines across roots would
// show A’s same-named drawing in B and merge A’s elements into B on the next edit.
usePageStore.subscribe((next, previous) => {
  if (next.vaultRoot === previous.vaultRoot && next.onlineVault?.account === previous.onlineVault?.account) return
  ++generation
  for (const timer of saveTimers.values()) clearTimeout(timer)
  saveTimers.clear()
  inkDrafts.clear()
  sceneOwner.clear()
  dirtySince.clear()
  pendingScene.clear()
  sceneRevisions.clear()
  pendingSettings.clear()
  lastSceneJson.clear()
  appliers.clear()
  quitSaveChanged()
  useDrawStore.setState({ entries: {}, gen: generation })
})
