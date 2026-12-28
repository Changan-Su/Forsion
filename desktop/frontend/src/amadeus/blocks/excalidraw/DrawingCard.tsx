/** 笔记里的白板卡片 `![[x.excalidraw.md]]`(卡片视图方案 A,2026-12-11,docs/ToBeImproved/Xuan白板体验方案_2026-12-11 三节 A):
 *  缺省是预览(整张适配、引擎界面全收、一笔不写),上面盖一层挡板 —— 滚轮永远滚笔记、点不进画布;
 *  悬停右上出「编辑」「在白板中打开」;点「编辑」或双击 = 同一张卡原地换成可编辑画布(Xuan 的 embed 档精简工具岛),
 *  Esc / 点卡外 / 「完成」退出,退出即保存(Board 从可写切回只读时冲刷,同卸载那条)。
 *  手机(粗指针 + 窄屏)只预览:点一下 = 打开整页白板,卡下一行小字说明能点;不做原地编辑。
 *  高度:md 里有 `|宽x高` 用 H,否则按场景包围盒的比例算(drawingCardSize);编辑中底边把手上下拖改高,松手一次事务写回。
 *  只接在 v4 嵌入层(unified/embedLayer)的 `case 'draw'`;白板文件视图(AmadeusDrawingView)与 v3 BlockHost 不走这里。 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import { ExternalLink, PenTool, Pencil } from 'lucide-react'
import { ExcalidrawEmbed } from './ExcalidrawEmbed'
import { useDrawStore } from '../../store/drawingStore'
import { fileReferenceKey } from '../../store/fileIdentity'
import { usePluginStore } from '../../plugins/pluginStore'
import { XUAN_ID } from './xuanSource'
import { registerMessages, useI18n } from '../../../i18n'
import { autoCardHeight, clampCardHeight, CARD_DRAG_MAX_H, type ElementLike } from './drawingCardSize'
import './drawingCard.css'

registerMessages({
  'drawcard.edit': { zh: '编辑', en: 'Edit' },
  'drawcard.open': { zh: '在白板中打开', en: 'Open in board' },
  'drawcard.done': { zh: '完成', en: 'Done' },
  'drawcard.resize': { zh: '拖动调整高度', en: 'Drag to resize' },
  'drawcard.tapToOpen': { zh: '{name} · 点一下打开', en: '{name} · Tap to open' },
})

/** 手机判据(同 SettingsPage isPhoneSettings 的回落那条;不 import 设置页,也不新写 tangu.mobile 门控)。 */
const PHONE_QUERY = '(pointer: coarse) and (max-width: 820px)'
function usePhoneCard(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const q = window.matchMedia(PHONE_QUERY)
    const on = (): void => setPhone(q.matches)
    on()
    q.addEventListener('change', on)
    return () => q.removeEventListener('change', on)
  }, [])
  return phone
}

/** 引擎此刻开着的弹层 / 菜单 / 对话框 / 文字编辑框(Esc 让给它们)。卡内的 + 引擎 portal 到 body 上的根(见 Xuan useBoardPortalRoots)。 */
const ENGINE_LAYER = '.dropdown-menu, .context-menu, [data-radix-popper-content-wrapper], .Modal, .color-picker-content, .excalidraw-wysiwyg'
function engineLayerOpen(card: HTMLElement): boolean {
  if (card.querySelector(ENGINE_LAYER)) return true
  for (const el of document.querySelectorAll<HTMLElement>('body > .excalidraw')) {
    if (!el.closest('.amx-boardhost') && (el.childElementCount > 0 || el.querySelector(ENGINE_LAYER))) return true
  }
  return !!document.querySelector('body > [data-radix-popper-content-wrapper], .amx-keys-overlay')
}

/** 指针落在卡片之外、且不在引擎挂到 body 上的弹层里(取色器 / 菜单 / 快捷键表)。点同页另一张白板卡算「外」。 */
function outsideCard(target: EventTarget | null, card: HTMLElement): boolean {
  if (!(target instanceof Element)) return false
  if (card.contains(target)) return false
  const engine = target.closest('.excalidraw')
  if (engine && !engine.closest('.amx-boardhost')) return false
  return !target.closest('[data-radix-popper-content-wrapper], .amx-board-portal, .amx-keys-overlay')
}

/** 捕获相位记下的「这一下 Esc 归引擎」(写字中 / 弹层开着);卡片冒泡时查它。 */
const escBlocked = new WeakSet<Event>()

const swallow = (e: React.SyntheticEvent): void => {
  // 不让 ProseMirror 按坐标改选区(白板段属于「光标进来就露源码」那类:露出源码行会把卡片顶下去)。
  e.preventDefault()
  e.stopPropagation()
}

const boardName = (target: string): string => (target.split('/').pop() || target).replace(/\.excalidraw(\.md)?$/i, '')

/** 卡宽低于它时工具岛(约 300px,居中)和右上的「完成」会撞上:实测 464px 宽时重叠 18px。 */
const NARROW_W = 560

export function DrawingCard({ target, pagePath, readOnly, height, onOpen, onResize }: {
  target: string
  pagePath: string
  readOnly: boolean
  /** md 里 `|宽x高` 的 H;没有 = 按内容比例算。 */
  height?: number
  /** 「在白板中打开」(= 嵌入层右上「打开」那一个动作,走 openWikiLink)。 */
  onOpen?: (newTab: boolean) => void
  /** 拖完把手:写回 `|宽x高`。返回 false = 这次没写(段里还有别的内容,不能整段换文本),卡片弹回原高。 */
  onResize?: (width: number, height: number) => boolean | void
}): React.JSX.Element {
  const { t } = useI18n()
  const disabled = usePluginStore((s) => s.disabledIds.includes(XUAN_ID))
  const entry = useDrawStore((s) => s.entries[fileReferenceKey(pagePath, target)])
  const ok = !disabled && entry?.status === 'ok' && !!entry.scene
  const phone = usePhoneCard()
  const canEdit = ok && !readOnly && !phone
  const [editing, setEditing] = useState(false)
  const cardRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  /** 进编辑那一刻的高:编辑中每一笔都在推进 entry.scene,不冻住卡片会在笔下长高。 */
  const [frozen, setFrozen] = useState<number | null>(null)
  /** 刚拖完、md 还没回渲染时先用它,免得弹回旧高一帧。 */
  const [dragH, setDragH] = useState<number | null>(null)
  useEffect(() => setDragH(null), [height])

  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el) return
    setWidth(el.offsetWidth)
    const ro = new ResizeObserver(() => setWidth(el.offsetWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ok])

  const autoH = ok ? autoCardHeight(entry?.scene?.elements as ReadonlyArray<ElementLike> | undefined, width) : 0
  const h = dragH ?? height ?? frozen ?? autoH

  /** 每进一次编辑 +1:上一次「点卡外退出」排队的放开冻高,不许放掉这一次的。 */
  const freezeSeq = useRef(0)
  const enter = useCallback((): void => {
    if (!canEdit) return
    freezeSeq.current++
    setFrozen(cardRef.current?.offsetHeight || null)
    setEditing(true)
  }, [canEdit])
  /** 退出编辑(Esc /「完成」/ 点卡外三条路都走这里)。
   *  · 正在改字:先让引擎把文字框提交进场景 —— 它的提交路径是 blur,而「完成」按下时 preventDefault 拦住了天然的 blur、
   *    点卡外又在捕获相位就退出,文字框没提交就被卸载,改的字丢掉。所以显式 blur,等两帧(引擎 setState → onChange →
   *    drawingStore.save)再卸载;卸载即冲刷,写盘里就有新字。
   *  · afterClick(点卡外):卡高(冻住的那个)要等「已退出」和「这一下 click 走完」都到了再放开 —— 放早了卡片当场按新内容
   *    长高,抬起与 click 落到已经挪位的正文上(点的是待办勾选框就点空了)。没有 click(右键、拖选)时 1s 兜底。 */
  const leaving = useRef(false)
  const exit = useCallback((afterClick = false): void => {
    if (leaving.current) return
    leaving.current = true
    const seq = freezeSeq.current
    let exited = false
    let clicked = !afterClick
    let released = false
    let timer = 0
    const release = (): void => {
      if (released || !exited || !clicked) return
      released = true
      window.removeEventListener('click', onClick, true)
      window.clearTimeout(timer)
      requestAnimationFrame(() => { if (freezeSeq.current === seq) setFrozen(null) })
    }
    const settle = (): void => { clicked = true; release() }
    const onClick = (): void => { window.setTimeout(settle, 0) }
    if (afterClick) {
      window.addEventListener('click', onClick, true)
      timer = window.setTimeout(settle, 1000)
    }
    const done = (): void => {
      leaving.current = false
      exited = true
      setEditing(false)
      release()
    }
    const card = cardRef.current
    const active = document.activeElement
    const text = card?.querySelector<HTMLTextAreaElement>('textarea.excalidraw-wysiwyg')
      ?? (active instanceof HTMLTextAreaElement && card?.contains(active) ? active : null)
    if (!text) { done(); return }
    text.blur()
    requestAnimationFrame(() => requestAnimationFrame(done))
  }, [])
  const exitRef = useRef(exit)
  exitRef.current = exit

  // 只读 / 手机 / 文件失效时不许留在编辑态。
  useEffect(() => { if (editing && !canEdit) exit() }, [editing, canEdit, exit])

  useEffect(() => {
    if (!editing) return
    const card = cardRef.current
    if (!card) return
    // 从 chip / 双击进来时焦点还在笔记里:引擎一挂好就把焦点送进画布,否则按 R 会打进笔记。
    let raf = 0
    let tries = 0
    const focus = (): void => {
      const el = card.querySelector<HTMLElement>('.excalidraw-container')
      if (el) el.focus({ preventScroll: true })
      else if (tries++ < 120) raf = requestAnimationFrame(focus)
    }
    focus()
    // Esc:捕获相位只先记下「按下那一刻引擎弹层开着 / 正在写字」(弹层可能在冒泡途中就被引擎关掉,冒泡时已经看不见了)。
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      const tg = e.target instanceof HTMLElement ? e.target : null
      const typing = !!tg && !outsideCard(tg, card) && (tg.tagName === 'TEXTAREA' || tg.tagName === 'INPUT' || tg.tagName === 'SELECT' || tg.isContentEditable)
      if (typing || engineLayerOpen(card)) escBlocked.add(e)
    }
    // 退出的判定在 window 冒泡相位:引擎自己消化掉的 Esc(取消选中 / 退出非选择工具)停止冒泡,到不了这里 ——
    // 于是第一下取消选中、第二下才退出;引擎只 preventDefault 的也不算。焦点掉到 body 上(关掉取色器之后)照样收得到。
    const onEscBubble = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || escBlocked.has(e)) return
      const tg = e.target
      const ours = tg === document.body || tg === document.documentElement || tg === document || (tg instanceof Element && !outsideCard(tg, card))
      if (!ours) return
      e.preventDefault()
      exitRef.current()
    }
    // 卡内按着的指针(笔 / 手指 / 鼠标):还有没抬起的,别的指针点卡外不退出 —— 平板上一边用笔画、一边手指碰到页边,
    // 当场卸载会截断这一笔。卡上捕获 pointerdown 记,window 上 pointerup / pointercancel 销(画布的抬起可能被引擎拦,捕获相位先拿到)。
    const pressed = new Set<number>()
    const onCardDown = (e: PointerEvent): void => { pressed.add(e.pointerId) }
    const onUp = (e: PointerEvent): void => { pressed.delete(e.pointerId) }
    const onBlur = (): void => pressed.clear() // 窗口失焦(切走应用)时抬起事件可能收不到
    // 点卡外:document 捕获相位(画布的 pointerdown 在 Board 上被 stopPropagation 了),引擎挂到 body 上的弹层不算外。
    const onDown = (e: PointerEvent): void => {
      if (pressed.size === 0 && outsideCard(e.target, card)) exitRef.current(true)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keydown', onEscBubble)
    card.addEventListener('pointerdown', onCardDown, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    window.addEventListener('blur', onBlur)
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keydown', onEscBubble)
      card.removeEventListener('pointerdown', onCardDown, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [editing])

  /** 底边把手:拖动中只改 style.height,松手一次写回 `|宽x高`(同图片改宽:缩放比按下时实测,含界面缩放 / 画布舞台变换)。 */
  const startResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    const card = cardRef.current
    if (e.button !== 0 || !card || !onResize) return
    e.preventDefault()
    e.stopPropagation()
    const grip = e.currentTarget
    const startY = e.clientY
    const startH = card.offsetHeight
    const startStyle = card.style.height
    const scale = startH > 0 ? card.getBoundingClientRect().height / startH : 1
    const at = (y: number): number => clampCardHeight(startH + (y - startY) / scale, CARD_DRAG_MAX_H)
    grip.setPointerCapture(e.pointerId)
    card.dataset.resizing = ''
    let live = true
    const move = (ev: PointerEvent): void => { card.style.height = `${at(ev.clientY)}px` }
    const finish = (ev: PointerEvent, commit: boolean): void => {
      if (!live) return
      live = false
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', up)
      grip.removeEventListener('pointercancel', cancel)
      grip.removeEventListener('lostpointercapture', cancel)
      try { grip.releasePointerCapture(ev.pointerId) } catch { /* 已丢 */ }
      delete card.dataset.resizing
      const next = commit ? at(ev.clientY) : startH
      if (commit && next !== startH) {
        setDragH(next)
        if (onResize(Math.round(card.offsetWidth), next) === false) {
          setDragH(null)
          card.style.height = startStyle
        }
      } else card.style.height = startStyle
    }
    const up = (ev: PointerEvent): void => finish(ev, true)
    const cancel = (ev: PointerEvent): void => finish(ev, false)
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', up)
    grip.addEventListener('pointercancel', cancel)
    grip.addEventListener('lostpointercapture', cancel)
  }

  // 读取中 / 缺失 / 损坏 / 插件停用:原样交给 ExcalidrawEmbed 的状态行(重试、在文件管理器中显示),卡片的挡板与按钮都不上。
  if (!ok) {
    return (
      <div className="amx-drawcard-wrap">
        <ExcalidrawEmbed target={target} pagePath={pagePath} readOnly={readOnly} preview chrome="embed" rememberViewport={false} />
      </div>
    )
  }
  const name = boardName(target)
  return (
    <div className="amx-drawcard-wrap">
      <div
        ref={cardRef}
        className="amx-drawcard"
        data-editing={editing || undefined}
        data-phone={phone || undefined}
        data-ro={readOnly || undefined}
        // 窄卡:居中的引擎工具岛会伸到右上角,「完成」挪到右下角(撤销 / 重做在左下,把手在正中)
        data-narrow={width > 0 && width < NARROW_W ? '' : undefined}
        style={{ height: h || undefined }}
        // 编辑态:画布里的点击(工具岛按钮、属性面板)别冒到 ProseMirror,否则它按坐标改选区、露出源码行。
        onMouseDown={editing ? (e) => e.stopPropagation() : swallow}
      >
        {/* 预览 ↔ 编辑换 key 重挂:Xuan 的 embed 档在新挂载时按全部内容适配一次,宿主尺寸不变(两态同高)= 画面不跳;
            卸载即冲刷(Board 的卸载 effect)= 退出即保存;重挂顺带清掉工具、选区与查看 / 禅模式。 */}
        <ExcalidrawEmbed key={editing ? 'edit' : 'view'} target={target} pagePath={pagePath} readOnly={readOnly || !editing} preview={!editing} chrome="embed" rememberViewport={false} />
        {!editing && (
          <div
            className="amx-drawcard-shield"
            onMouseDown={swallow}
            onDoubleClick={canEdit ? enter : undefined}
            onClick={phone && onOpen ? () => onOpen(false) : undefined}
            {...(phone && onOpen ? { role: 'button', 'aria-label': t('drawcard.tapToOpen', { name }) } : { 'aria-hidden': true })}
          />
        )}
        {!editing && !phone && (canEdit || onOpen) && (
          <div className="amx-drawcard-chips">
            {canEdit && (
              <button type="button" className="amx-drawcard-chip" data-act="edit" onMouseDown={swallow} onClick={enter}>
                <Pencil size={14} aria-hidden />{t('drawcard.edit')}
              </button>
            )}
            {onOpen && (
              <button type="button" className="amx-drawcard-chip" data-act="open" onMouseDown={swallow} onClick={(e) => onOpen(e.metaKey || e.ctrlKey)}>
                <ExternalLink size={14} aria-hidden />{t('drawcard.open')}
              </button>
            )}
          </div>
        )}
        {editing && (
          <button type="button" className="amx-drawcard-chip amx-drawcard-done" onMouseDown={swallow} onClick={() => exit()}>
            {t('drawcard.done')}
          </button>
        )}
        {editing && onResize && (
          <div
            className="amx-drawcard-grip"
            role="separator"
            aria-orientation="horizontal"
            aria-label={t('drawcard.resize')}
            title={t('drawcard.resize')}
            onPointerDown={startResize}
          />
        )}
      </div>
      {phone && onOpen && (
        <div className="amx-drawcard-caption">
          <PenTool size={13} aria-hidden />{t('drawcard.tapToOpen', { name })}
        </div>
      )}
    </div>
  )
}
