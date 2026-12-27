/**
 * SketchCard —— sketch 工具画在对话流里的可交互 HTML 卡片(三端共用,按消息顺序段穿插渲染)。
 * 隔离配方与主题桥见 sketchWrapper.ts 头注;高度由卡内 ResizeObserver 经 postMessage 上报,
 * 父侧只认 event.source 配对并夹断范围(srcdoc 的 event.origin 恒为字符串 "null",不可用)。
 * 折叠:只夹超过聊天栏 1.6 倍高的巨卡,见 base.css .sketch-clip。
 * 直播(item.draft,10-09 二轮):**iframe 只装一次**(srcdoc 按挂载时的 html 定死,之后永不变);参数还在流式生成时,
 * 把去掉行为脚本的 html 经 postMessage('sketch-draft')发进卡里**原地打补丁**(sketchRuntime.js morph:同位同标签保留、
 * 文字原地续写、新节点淡入),终稿经 'sketch-final' 在原地接上脚本 —— 全程不重载、不闪、高度带过渡。
 * 回头改答案(forsionSketch.ask → 'sketch-ask'):只在对话里接(onAsk 由 ChatView 的 onSuggest 给),限长 400、每卡 1.5s 一次。
 * 复制(forsionSketch.copy → 'sketch-copy'):宿主代写剪贴板,同一道手势闸。
 * 渲染回执(#1089):卡内运行时在终稿初始化落定后报 'sketch-receipt'(ready / error),第一次看得见内容时报 'sketch-visible';
 * 宿主只认带本卡 nonce、本次修订号(rev)、来自本卡 iframe 的。出错的卡保留 iframe(已填的值不丢),下面加一行提示和「重新加载」
 * (换一份新文档 = rev + 1;重新加载的结果只在本卡显示,不再回报引擎)。回报去向由 sketchReceipts 决定(只有本窗口直播中的卡才发)。
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  buildSketchDoc, buildSketchShell, readSketchTheme, subscribeThemeChange,
  sketchCsp, SKETCH_SANDBOX, SKETCH_MIN_H, SKETCH_MAX_H, SKETCH_INITIAL_H,
} from './sketchWrapper'
import { registerMessages, useI18n } from '../i18n'
import { adoptSketchState, widgetSketchKey, readSketchState, saveSketchState, serializeSketchState, sketchStateKey } from './sketchState'
import { draftHtml } from './sketchDraft'
import { sketchReadableText } from './sketchReadable'
import { reportSketchReceipt, sketchReceiptKey } from './sketchReceipts'
// Tangu 界面(tanguSlice)经本模块拿回执的接线口:SketchCard 已在 Tangu → 宿主的边界基线里(tanguHostDeps 只许减),
// 直引 sketchReceipts 会多出一个宿主依赖。热更新的 Tangu 包跑在没有这几个导出的旧宿主上时拿到 undefined,调用方先判再调。
export { forgetSketchRun, markLiveSketch, setSketchReceiptSink, sketchReceiptKey } from './sketchReceipts'
import type { SketchItem } from '../types'

registerMessages({
  'sketch.stateUnsaved': {
    zh: '这次操作未保存。其他位置可能已有修改，重新加载会放弃这里未保存的操作。',
    en: 'This change was not saved. Another copy may have changed. Reloading discards unsaved changes here.',
  },
})

/** 卡内 ask() 的接口:把这句话当用户的下一条消息发出去(对话给 onSuggest;笔记里的交互块不给 → 不接)。 */
type SketchAsk = (text: string) => void
const ASK_MAX_CHARS = 400
const ASK_MIN_GAP_MS = 1500
const COPY_MAX_CHARS = 20000
const DRAFT_THROTTLE_MS = 150

/** ⚠️Capacitor 原生 App(Android WebView):addJavascriptInterface 原生桥对子 iframe 可见,sandbox/CSP
 *  拦不住 JS 桥对象——绝不在此渲染模型 HTML(见 sketch.ts 引擎门禁头注)。web-on-phone 是普通浏览器
 *  无 window.Capacitor → 不误伤;desktop/web 恒无此全局。跨端(desktop 画的卡在手机上看历史)靠这道兜底。 */
function isCapacitorNative(): boolean {
  try {
    const cap = (window as any).Capacitor
    return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform())
  } catch { return false }
}

/** 卡头右侧的附加操作(对话里给「插入笔记」;笔记里的交互块不给,免得插回自己)。 */
type SketchActions = (item: SketchItem) => React.ReactNode

/** 宿主侧的手势判定(ask / copy 的授权)之一:这张 iframe 是当前焦点,且父文档带着瞬时用户激活(子帧里的点击 / 键盘会上传)。
 *  ⚠️这两条单独不够(Codex 10-09 二轮 P1):卡内脚本可以 focus() 自己的控件把焦点抢过来,用户 5s 内刚在 composer 里敲过键时父文档的
 *  激活还在 —— 所以消息还必须带卡内运行时持有的 nonce(见 sketchRuntime.js 头注):运行时自己核的是**子帧**的 userActivation,父文档
 *  的输入传不进去;绕过运行时直接 postMessage 的没有 nonce。 */
export function userTouchedFrame(frame: HTMLIFrameElement | null): boolean {
  if (!frame || document.activeElement !== frame) return false
  const activation = (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation
  return activation?.isActive === true
}
// iframe 的 csp 属性:第二道。自导航先被壳的 frame-src 挡住(buildSketchShell);万一到了 frame-src 放行的本机页,响应没声明接受这份 CSP 就拒显,否则新 realm 不受 sketchGuard 和内层 CSP 管。
// 只有 Chromium 认它;Firefox / Safari 忽略,网页端靠宿主 frame-src 只放行同源和几个固定的源(微信扫码、两家视频播放器;数据落到那里拿不回来)。
// 要和文档里那份一致(sketchCsp,带随包库来源):Chromium 把这个属性也强制到 srcdoc 上,写成 SKETCH_CSP 库就全被拦,卡只剩占位。
const frameCsp = () => ({ csp: sketchCsp() }) as React.IframeHTMLAttributes<HTMLIFrameElement>
const newNonce = (): string => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''))

type SketchFrameProps = { item: SketchItem; head?: React.ReactNode; widgetId?: string; actions?: SketchActions; stateScope?: string; onAsk?: SketchAsk }

const SketchFrame: React.FC<SketchFrameProps & { rev: number; onReload: () => void }> = ({ item, head, widgetId, actions, stateScope, onAsk, rev, onReload }) => {
  const { t } = useI18n()
  // 草稿不存状态(半截 html 的 key 没有意义,也不该被恢复);终稿到达时 key 才成立。
  const chatKey = useMemo(() => stateScope && !item.draft ? sketchStateKey(stateScope, item.callId, item.html) : null, [stateScope, item.callId, item.html, item.draft])
  const stateKey = useMemo(() => widgetId && !item.draft ? widgetSketchKey(widgetId, item.html) : chatKey, [widgetId, item.html, item.draft, chatKey])
  useEffect(() => {
    if (widgetId && stateKey && chatKey) adoptSketchState(stateKey, chatKey)
  }, [widgetId, stateKey, chatKey])
  // 渲染回执按「这张卡在哪条消息」+ 调用 id 认(sketchReceipts.sketchReceiptKey);没有 stateScope 的卡(笔记里的块)不回报
  const receiptKey = stateScope ? sketchReceiptKey(stateScope, item.callId) : ''
  const askRef = useRef<SketchAsk | undefined>(onAsk)
  askRef.current = onAsk
  const draftRef = useRef(!!item.draft)
  draftRef.current = !!item.draft
  const lastAsk = useRef(0)
  // ⚠️srcdoc 只按**挂载那一刻**定:html 与本地状态都冻在 ref 里。之后的草稿增量 / 终稿全部走 postMessage 原地打补丁,
  //    任何一处让 doc 重算 = iframe 重载 = 闪 + 丢交互状态(草稿→终稿时 stateKey 从 null 变成有值,也不许触发重建)。
  const mountHtml = useRef(item.draft ? draftHtml(item.html) : item.html)
  const mountState = useRef<unknown>(stateKey ? readSketchState(stateKey, chatKey ?? undefined) : null)
  const lastSaved = useRef(JSON.stringify(mountState.current))
  const [unsaved, setUnsaved] = useState(false)
  const nonce = useRef(newNonce())
  const rootRef = useRef<HTMLDivElement>(null)
  const clipRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  // 直播中挂载的卡从最小高度长起(高度带过渡),历史卡照旧先给个占位高度免得页面跳。
  const [h, setH] = useState(item.draft ? SKETCH_MIN_H : SKETCH_INITIAL_H)
  const [open, setOpen] = useState(false)
  const [over, setOver] = useState(false)
  // 首帧主题快照。必须在 paint 前拿到(useLayoutEffect),否则 srcdoc 二次重建 = iframe 重载 + 闪一下。
  // ⚠️此后**永不再 set**:换肤走下面的 postMessage 就地改,重建 srcdoc 会丢掉卡内交互状态。
  const [vars, setVars] = useState<Record<string, string> | null>(null)
  useLayoutEffect(() => { if (rootRef.current) setVars(readSketchTheme(rootRef.current)) }, [])

  // 换肤/明暗/扁平切换 → 就地推变量(targetOrigin 只能是 '*':沙箱帧是不透明源,载荷仅颜色值)
  useEffect(() => subscribeThemeChange(() => {
    const el = rootRef.current
    const w = frameRef.current?.contentWindow
    if (el && w) w.postMessage({ type: 'sketch-theme', vars: readSketchTheme(el) }, '*')
  }), [])

  // 直播补丁:iframe load 之后才发(之前发的会丢);草稿节流 150ms,发时再看一次 draftRef —— 终稿已到就不能再把卡打回无脚本的草稿;
  // 终稿只发一次(finalSent)。历史卡(挂载即终稿)什么都不发。
  const ready = useRef(false)
  const finalSent = useRef(false)
  const pendingDraft = useRef<string | null>(null)
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const post = (msg: unknown): void => { frameRef.current?.contentWindow?.postMessage(msg, '*') }
  const flushDraft = (): void => {
    draftTimer.current = undefined
    if (!ready.current) return // iframe 还没 load:留着,onFrameLoad 补发(Codex 10-09 P3:别在这里把它清掉)
    const html = pendingDraft.current
    pendingDraft.current = null
    if (html !== null && draftRef.current && !finalSent.current) post({ type: 'sketch-draft', html })
  }
  const sendFinal = (): void => {
    if (!ready.current || finalSent.current) return
    finalSent.current = true
    clearTimeout(draftTimer.current); draftTimer.current = undefined; pendingDraft.current = null
    post({ type: 'sketch-final', html: item.html })
  }
  const wasDraft = useRef(!!item.draft)
  useEffect(() => {
    if (item.draft) {
      pendingDraft.current = draftHtml(item.html)
      if (!draftTimer.current) draftTimer.current = setTimeout(flushDraft, DRAFT_THROTTLE_MS)
    } else if (wasDraft.current) {
      sendFinal()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.html, item.draft])
  useEffect(() => () => clearTimeout(draftTimer.current), [])
  const onFrameLoad = (): void => {
    ready.current = true
    // 挂载后 load 之前到达的增量 / 终稿在这里补发
    if (!draftRef.current && wasDraft.current) sendFinal()
    else if (pendingDraft.current !== null) flushDraft()
    // 挂载时就是终稿:脚本已在解析时跑过,问一次初始化结果(草稿卡的结果随终稿那一次报)
    if (!wasDraft.current) post({ type: 'sketch-probe', rev })
  }

  // 渲染回执:一张卡(这一份文档)只收一次结果。rev > 0 = 用户点过重新加载,结果只在本卡显示。
  const settled = useRef(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => () => {
    // 结果还没出来就卸载了(切走会话 / 消息被移除):告诉引擎别等了。sketchReceipts 会稍等一下,同一张卡马上又挂上来的不算。
    if (!settled.current && rev === 0) reportSketchReceipt(receiptKey, 'cancelled', { rev })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 「重新加载」前同步落盘:新实例在渲染期就读存值(mountState),早于旧实例卸载时那次 flush —— 不先存,200ms 内的改动会被旧值盖回(评审 12-11)
  const flushRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    let pending: string | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = (): void => {
      if (stateKey && pending !== undefined) saveSketchState(stateKey, JSON.parse(pending))
      pending = undefined
      timer = undefined
    }
    flushRef.current = flush
    const onMsg = (e: MessageEvent): void => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return
      const d: any = e.data
      if (d?.type === 'sketch-state' && stateKey) {
        const next = serializeSketchState(d.state)
        if (widgetId && next !== undefined) {
          const ok = saveSketchState(stateKey, d.state, lastSaved.current)
          if (ok) lastSaved.current = next
          setUnsaved(!ok)
        } else if (next !== undefined) {
          pending = next
          if (!timer) timer = setTimeout(flush, 200)
        }
      }
      // Wheel inside the card (sketchRuntime.js): re-dispatch it on the iframe element so the chat around it sees the
      // reader's gesture, as it would over any other message (ChatView releases / resumes bottom-following on wheel).
      // Synthetic, so it scrolls nothing. Only the runtime's own (nonce; it forwards trusted wheels only), and only inside
      // the chat stream: canvases (chat canvas, notes canvas) pan on wheel, and a ±1 re-dispatch would make them crawl.
      if (d?.type === 'sketch-wheel' && d.nonce === nonce.current && (d.dir === -1 || d.dir === 1) && frameRef.current.closest('.t2-stream')) {
        frameRef.current.dispatchEvent(new WheelEvent('wheel', { deltaY: d.dir, bubbles: true }))
      }
      if (d && d.type === 'sketch-height' && Number.isFinite(Number(d.height))) {
        setH(Math.min(SKETCH_MAX_H, Math.max(SKETCH_MIN_H, Math.ceil(Number(d.height)))))
      }
      // 卡内 ask():草稿不接(半成品的按钮不算数),没有接口不接(笔记 / 只读),限频限长;文本是模型写的,照常当用户消息发出、用户看得见。
      // ⚠️ 授权在宿主侧,不信卡内:模型 HTML 可以绕过 forsionSketch.ask() 直接 parent.postMessage(Codex 10-09)。
      //    「用户刚在这张卡里点过」= 子帧里的用户手势会把瞬时激活上传给祖先文档(navigator.userActivation,≈5s)
      //    + 焦点落在这张 iframe 上。卡一加载就自己发的:焦点还在输入框,拒;老浏览器没有 userActivation 一律拒。
      const authed = d && d.nonce === nonce.current && !draftRef.current && userTouchedFrame(frameRef.current)
      if (authed && d.type === 'sketch-ask' && typeof d.text === 'string' && askRef.current) {
        const now = Date.now()
        const text = d.text.trim().slice(0, ASK_MAX_CHARS)
        if (text && now - lastAsk.current >= ASK_MIN_GAP_MS) { lastAsk.current = now; askRef.current(text) }
      }
      // 卡内 copy():同一道手势闸;剪贴板写失败(权限 / 旧壳)静默。
      if (authed && d.type === 'sketch-copy' && typeof d.text === 'string') {
        const text = d.text.slice(0, COPY_MAX_CHARS)
        if (text) navigator.clipboard?.writeText(text).catch(() => {})
      }
      // 渲染回执:只认运行时发的(带 nonce)、这一份文档的(rev)。模型 HTML 直接 postMessage 伪造的没有 nonce,不算数。
      const own = !!d && d.nonce === nonce.current && d.rev === rev
      if (own && d.type === 'sketch-visible' && rev === 0) reportSketchReceipt(receiptKey, 'first-visible', { rev })
      if (own && d.type === 'sketch-receipt' && !settled.current && (d.phase === 'ready' || d.phase === 'error')) {
        settled.current = true
        if (d.phase === 'error') setFailed(true)
        if (rev === 0) reportSketchReceipt(receiptKey, d.phase, { stage: d.stage, message: d.message, count: d.count, rev, blank: d.blank === true })
      }
    }
    window.addEventListener('message', onMsg)
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('message', onMsg)
      window.removeEventListener('pagehide', flush)
      clearTimeout(timer)
      flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey])

  // 溢出判定(决定露不露展开钮)。⚠️只在**收起态**量:展开时 max-height:none → scrollHeight
  // 恒等 clientHeight,量出来永远是「不溢出」,钮会消失、收不回去。展开期间沿用上一次判定。
  useEffect(() => {
    const el = clipRef.current
    if (!el || open) return
    const measure = (): void => setOver(el.scrollHeight > el.clientHeight + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [h, open])

  const doc = useMemo(() => (vars ? buildSketchShell(buildSketchDoc(mountHtml.current, vars, mountState.current, nonce.current, rev), vars['color-scheme']) : ''), [vars])
  // 草稿不给头部操作(「插入笔记」插半截没意义)。
  const headActions = item.draft ? undefined : actions
  return (
    <div className="sketch-card" ref={rootRef} data-sketch-call-id={item.callId} data-sketch-draft={item.draft ? '' : undefined}>
      {(item.title || headActions) && (
        <div className="sketch-card-head">
          {item.title && <div className="sketch-card-title">{item.title}</div>}
          {headActions?.(item)}
        </div>
      )}
      {head}
      <div ref={clipRef} className={`sketch-clip${open ? ' open' : ''}${over && !open ? ' faded' : ''}`}>
        {/* webhost-ok: sketch 卡的能力包络就是规格本身(JS 可跑、无网络无宿主 API,内层 CSP default-src 'none' 收口,
            见 sketchWrapper.ts 实证注);webview 反而错配:Electron-only(web/mobile 没有)且每卡一个 OS 进程。 */}
        {vars && <iframe ref={frameRef} className="sketch-frame" sandbox={SKETCH_SANDBOX} {...frameCsp()} srcDoc={doc} style={{ height: h }} title={item.title || 'Intelligent UI'} onLoad={onFrameLoad} />}
      </div>
      {over && (
        <button type="button" className="sketch-card-toggle" onClick={() => setOpen((v) => !v)}>
          {t(open ? 'sketch.collapse' : 'sketch.expand')}
        </button>
      )}
      {/* 错误只留在这张卡里:iframe 照旧在上面(能看见的、填过的都还在),下面一行说明 + 重新加载 */}
      {(failed || unsaved) && (
        <>
          <div className="sketch-card-note" role="status" data-sketch-error="">{t(unsaved ? 'sketch.stateUnsaved' : 'sketch.loadError')}</div>
          <button type="button" className="sketch-card-toggle" data-sketch-reload="" onClick={() => { flushRef.current?.(); onReload() }}>{t('sketch.reload')}</button>
        </>
      )}
    </div>
  )
}

/** 「重新加载」= 换一份新文档(新 nonce、rev + 1),从终稿与已存的卡内状态重建;key 变了整张 iframe 重挂。 */
const SketchLive: React.FC<SketchFrameProps> = (props) => {
  const [rev, setRev] = useState(0)
  return <SketchFrame key={rev} {...props} rev={rev} onReload={() => setRev((r) => r + 1)} />
}

/** 手机 App 里不跑卡内 HTML:给出卡里能读的文字(惰性解析、纯文本渲染,见 sketchReadable),再说明交互部分在哪儿能用(#1085)。 */
const SketchUnavailable: React.FC<{ item: SketchItem; actions?: SketchActions }> = ({ item }) => {
  const { t } = useI18n()
  const text = useMemo(() => sketchReadableText(item.html || ''), [item.html])
  return (
    <div className="sketch-card" data-sketch-call-id={item.callId} data-sketch-readonly="">
      {item.title && <div className="sketch-card-title">{item.title}</div>}
      {text && <div className="sketch-card-readable">{text}</div>}
      <div className="sketch-card-note">{t(text ? 'sketch.mobileReadOnly' : 'sketch.mobileUnavailable')}</div>
    </div>
  )
}

export const SketchCards: React.FC<Omit<SketchFrameProps, 'item'> & { items: SketchItem[] }> = ({ items, head, widgetId, actions, stateScope, onAsk }) => {
  // 原生壳内一律拒渲染 iframe(桥暴露);普通浏览器/Electron 正常画。整批同判,不逐卡重算。
  const native = isCapacitorNative()
  const Card = native ? SketchUnavailable : SketchLive
  return <>{items.map((s) => <Card key={`${stateScope || ''}:${s.callId}`} item={s} head={head} widgetId={widgetId} actions={native ? undefined : actions} stateScope={stateScope} onAsk={native ? undefined : onAsk} />)}</>
}
