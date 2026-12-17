import { groupPickerModels, useModelPickerPreferences } from '../modelPickerPreferences'
import { formatModelMultiplier, ModelMetadata } from './ModelMetadata'
import { ModelNameLabel } from './ModelNameLabel'
import { modelPickerPresenter, pickerChanges, type ModelPickerRequest, type ModelPickerValues, type PickerField, type PickerGroup } from './modelPickerHost'
/**
 * Chat View 模型 / Effort 控制器。
 *
 * 展开层固定为三段：①「高级」折叠区；②主模型选择器；③ ChatGPT 式可拖拽 Effort 条。
 * 高级与模型之间按需多一行「上下文上限」：模型本身窗口超过引擎缺省上限(272k)时才露，选的是本机该模型的窗口覆盖。
 * 高级区复用 config.json 的默认辅助 / 生图 / 识图模型槽；Effort 与模型一样由 store 记住，
 * 在后续会话继续继承。外部 ACP 引擎没有 Tangu 推理档与辅助模型时，保留单独的模型选择行。
 */
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronDown, ChevronRight, Bot, Lock, Search, Settings2 } from 'lucide-react'
import { useApp } from '../stores/appStore'
import { nestedPanelPlacement, nestedPanelTop, UI_ZOOM_EVENT, zoomOf, useEdgeNudge, NATIVE_MENU_MAX_ITEMS, readNativeTheme, nativeSheetPresenter, runNativeSheetMenu, useNativeChromeInstalled, useSubPanelFlow } from '@lcl/engine'
import { useKnobFlow } from '@lcl/engine/segFlow'
import type { NestedPanelPlacement, SheetMenu, SheetMenuItem } from '@lcl/engine'
import { registerMessages, useI18n } from '../i18n'
import { isModelTierLocked, trialEndsAt, useModelTierGate, visibleModelTags } from '../services/modelTierLock'
import { formatDate, formatDateTime, formatMonthDay, formatTime } from '../format/time'
import { minTierForMultiplier, upgradeTierLabel, useUpgradeTiers } from '../services/upgradeTier'
import { THINKING_LEVELS } from '../types'
import { thinkingChoices, thinkingLabel, useExtraLevels } from './thinkingLabel'
import { ComposerMenuSurface, ComposerMenuHeader, composerMenuHasFocus, useComposerLayout } from './ComposerMenuSurface'
import type { CapsuleControl } from '@tangu/ui/views/chat2/useCapsuleDroplet'
import type { AgentConfig, CtxInfo, DefaultModelSlot, ModelInfo, ModelsResponse } from '../types'

registerMessages({
  'pill.compactTitle': { zh: '模型与思考档位', en: 'Model and thinking effort' },
  'pill.rowAdvanced': { zh: '高级', en: 'Advanced' },
  'pill.nativeDone': { zh: '完成', en: 'Done' },
  'pill.nativeSearch': { zh: '搜索模型', en: 'Search models' },
  'pill.nativeBack': { zh: '返回', en: 'Back' },
  'pill.unnamedModel': { zh: '未命名模型 {n}', en: 'Unnamed model {n}' },
  'pill.rowModel': { zh: '模型', en: 'Model' },
  // 字段名统一「思考档位 / Thinking effort」(U-28a:此前有思考强度 / 推理强度 / Effort 多种叫法)。
  'pill.rowEffort': { zh: '思考档位', en: 'Thinking effort' },
  'pill.reasoningStrength': { zh: '思考档位', en: 'Thinking effort' },
  'pill.defaultAuxModel': { zh: '默认辅助模型', en: 'Default auxiliary model' },
  'pill.defaultImageModel': { zh: '生图模型', en: 'Image generation model' },
  'pill.defaultVisionModel': { zh: '识图辅助模型', en: 'Vision auxiliary model' },
  'pill.followCloudDefault': { zh: '跟随云端默认', en: 'Follow cloud default' },
  'pill.noModels': { zh: '暂无可用模型', en: 'No available models' },
  'pill.showEffort': { zh: '显示 {levels} 档', en: 'Show {levels}' },
  'pill.moreEffort': { zh: '显示更多档位', en: 'Show more levels' },
  'pill.promptEffort': { zh: '仅提示词', en: 'Prompt only' },
  'pill.promptNote': { zh: '仅调整提示词，Off 也无法保证关闭模型思考。', en: 'Prompt only. Off may still allow the model to reason.' },
  'pill.unknownEffort': { zh: '模型支持的档位未知', en: 'Supported levels unknown' },
  'pill.adjustedEffort': { zh: '偏好为 {level}，此模型使用 {actual}', en: 'Preferred {level}, this model uses {actual}' },
  'pill.thinking': { zh: '思考', en: 'Thinking' },
  'pill.thinkingOn': { zh: '开启', en: 'On' },
  'pill.fixedEffort': { zh: '模型自动控制', en: 'Model controlled' },
  'pill.faster': { zh: '更快', en: 'Faster' },
  'pill.smarter': { zh: '更智能', en: 'Smarter' },
  'pill.rowContext': { zh: '上下文上限', en: 'Context limit' },
  'pill.ctxDefault': { zh: '默认 · {n}', en: 'Default · {n}' },
  'pill.ctxMax': { zh: '最大 · {n}', en: 'Maximum · {n}' },
  'pill.ctxCustom': { zh: '自定义', en: 'Custom' },
  'pill.ctxCustomPlaceholder': { zh: '{min}–{max}，回车确定', en: '{min}–{max}, press Enter' },
  'pill.ctxCustomInvalid': { zh: '请填 {min} 到 {max} 之间的数（单位 k）', en: 'Enter a number from {min} to {max} (in k)' },
  'pill.ctxHint': { zh: '对本机这个模型的所有会话生效。超过 {n} 后每轮都要重发更多上下文，额度消耗随之上升。', en: 'Applies to every conversation with this model on this device. Past {n}, each turn resends more context, so usage rises with it.' },
  'pill.ctxUltra': { zh: 'Ultra 下自动用满 {n}；关掉 Ultra 后按这里的设置。', en: 'Ultra uses the full {n} automatically. This setting applies again once Ultra is off.' },
  // Ultra 是对标 Codex 的模式专名(同 Chat / Work),中文界面也写 Ultra(i18nCoverage F 已逐键登记)。
  'pill.ultra': { zh: 'Ultra', en: 'Ultra' },
  'pill.ultraNote': { zh: '思考拉满，主动并行派子代理', en: 'Max thinking + parallel subagents' },
  'pill.ultraTitle': { zh: 'Ultra：思考拉满 + 主动并行派子代理（额度消耗会成倍增加）', en: 'Ultra: max thinking plus proactive parallel subagents (uses several times the quota)' },
  // Fast 对标 Codex /fast;说明取引擎给的原文再翻译,见 fastTierText。
  'pill.rowFast': { zh: '快速模式', en: 'Fast mode' },
  'pill.fastTag': { zh: '快速', en: 'Fast' },
  'pill.speedStandard': { zh: '标准', en: 'Standard' },
  'pill.fastDesc': { zh: '约 {speed} 倍速度', en: '{speed}x speed' },
  'pill.fastDescUsage': { zh: '约 {speed} 倍速度，额度消耗更快', en: '{speed}x speed, higher usage' },
  'pill.fastDescPrice': { zh: '更快出字，约 {price} 倍单价', en: 'Faster output, {price}x price' },
  'pill.rowUltrafast': { zh: '极速模式', en: 'Ultrafast mode' },
  'pill.ultrafastTag': { zh: '极速', en: 'Ultrafast' },
  'pill.ultrafastDesc': { zh: '比快速更快，约 {price} 倍单价', en: 'Faster than Fast, {price}x price' },
  // 模型倍率门槛(2026-11-13):当前会员档位用不了的云端模型照常列出,变淡 + 锁,点了就地说明
  'pill.locked': { zh: '升级后可用', en: 'Upgrade to use' },
  'pill.lockTip': { zh: '当前会员档位不能使用 {name}。升级会员或换一个模型。', en: "Your current plan can't use {name}. Upgrade your membership or pick another model." },
  'pill.lockUpgrade': { zh: '升级会员', en: 'Upgrade membership' },
  'pill.manageModels': { zh: '管理模型…', en: 'Manage models…' },
  // 算得出最低够用的档位时(services/upgradeTier,按服务端公开方案的倍率上限算)代替上面两条;算不出回落上面两条
  'pill.lockedTier': { zh: '{tier} 起可用', en: 'Available from {tier}' },
  'pill.lockTipTier': { zh: '当前会员档位不能使用 {name}。升级到 {tier} 或以上即可，也可以换一个模型。', en: "Your current plan can't use {name}. Upgrade to {tier} or higher, or pick another model." },
  // 限时开放(2026-11-15):后台临时开给这一档的高倍率模型,名字下面一行「[限时] 至 11/30」,最后 24 小时「[限时] 今天 23:59」
  'pill.trialChip': { zh: '限时', en: 'Trial' },
  'pill.trialUntil': { zh: '至 {date}', en: 'to {date}' },
  'pill.trialToday': { zh: '今天 {time}', en: 'today {time}' },
  'pill.trialTip': { zh: '限时体验：{datetime} 结束，之后 {tier} 起可用', en: 'Free trial ends {datetime}. After that it needs {tier} or higher.' },
  'pill.trialTipBare': { zh: '限时体验：{datetime} 结束', en: 'Free trial ends {datetime}.' },
  'pill.trialDetail': { zh: '限时体验 · 至 {date}', en: 'Trial · until {date}' },
})

/** Fast 说明原文 → 当前语言:Codex 目录给速度(「2x speed, increased usage」),官方 API 给单价倍数(「2x price」);认不出的格式原样显示。 */
export function fastTierText(desc: string, t: (key: string, vars?: Record<string, string>) => string): string {
  const price = /(\d+(?:\.\d+)?)x price/i.exec(desc)?.[1]
  if (price) return t('pill.fastDescPrice', { price })
  const speed = /(\d+(?:\.\d+)?)x speed/i.exec(desc)?.[1]
  if (!speed) return desc
  return t(/increased usage/i.test(desc) ? 'pill.fastDescUsage' : 'pill.fastDesc', { speed })
}

export interface ModelPillOption extends Pick<ModelInfo, 'id' | 'name' | 'tags' | 'multiplier' | 'thinkingLevels' | 'thinkingAliases' | 'thinkingControl' | 'thinkingMode'> { description?: string; provider?: string; source?: ModelInfo['source'] }
export interface ModelPillGroup { key?: string; label: string; source?: ModelInfo['source']; options: ModelPillOption[] }
type Thinking = NonNullable<AgentConfig['thinkingLevel']>
type Pane = 'model' | 'context' | DefaultModelSlot
/** 一级行悬停多久才开 / 切二级面板(手感旋钮:调大更不易误切,但悬停开面板更迟钝)。 */
const PANE_HOVER_MS = 150

// The catalog can substitute an opaque hosted route for a missing name.
// Direct models may legitimately use their public model code as their name.
function publicModelName(m: ModelPillOption): string {
  const name = m.name?.trim()
  if (m.source === 'direct' && (!name || name === m.id) && m.provider && m.id.startsWith(m.provider + '/')) {
    return m.id.slice(m.provider.length + 1)
  }
  if (m.source === 'forsion' && /^pr-[a-f0-9]{32,}$/i.test(name)) return ''
  return name || ''
}

function pickerDescription(m: ModelPillOption, group: string): string | undefined {
  if (m.source === 'forsion') return undefined
  if (m.provider && m.description === `${m.provider} · ${m.id}`) {
    return m.provider === group ? undefined : m.provider
  }
  return m.description
}

/** 当前模型的名字在可选列表里重名时,返回它所在通道的名字(模型的 provider,查不到退回分组标题);不重名返回空串。 */
export function duplicateNameChannel(id: string, name: string, groups: readonly ModelPillGroup[], catalog?: ReadonlyArray<Pick<ModelInfo, 'id' | 'name' | 'provider'>> | null): string {
  const listed = groups.flatMap((g) => g.options)
  // 通道名以模型自己的 provider 为准:分组标题可以是用户自建的组名(「常用」之类),只在目录里查不到时兜底
  const channelOf = (mid: string): string => (catalog?.find((m) => m.id === mid)?.provider
    || listed.find((m) => m.id === mid)?.provider
    || groups.find((g) => g.options.some((o) => o.id === mid))?.label || '').trim()
  const pool: ReadonlyArray<{ id: string; name: string }> = listed.length ? listed : catalog ?? []
  const own = channelOf(id)
  // 只算挂在**别的通道**下的同名模型:同一通道里两条同名(不同 id)带上通道名也分不出来,反而添噪音
  return own && pool.some((m) => m.name === name && m.id !== id && channelOf(m.id) !== own) ? own : ''
}

const thinkingLabelKey = (lv: Thinking): string => `input.thinking.${lv}`
// 档位显示名走 thinkingLabel 单源(U-28a);原先这里 'max' 写死英文 'Max',中文界面也露英文。
const effortDisplay = (lv: Thinking, t: (key: string) => string): string => thinkingLabel(lv, t)
/** 与输入框进度环同一写法(272k / 1M);环在 Composer2 里,这边反向 import 会成环。 */
const fmtWindow = (n: number): string => n >= 1e6 ? `${Math.floor(n / 1e5) / 10}M` : `${Math.floor(n / 100) / 10}k`

/** Ultra 会话实际用的窗口(与引擎 effectiveContextWindowInfo(…, uncapped) 同口径,09-27):没手动覆盖的不封顶,覆盖照旧。 */
export function ultraContextWindow(model: ModelInfo | undefined): number | undefined {
  if (!model?.contextWindow) return undefined
  return model.contextWindowSource === 'override' ? model.contextWindow : Math.max(model.contextWindow, model.maxContextWindow ?? 0)
}

/**
 * 输入框进度环的分母(09-27 Ultra 拉满上下文)。上一轮 context_info 按另一种 Ultra 状态算的(切了开关、还没发下一条),
 * 或还没有它而 Ultra 开着,就按下一轮会用的窗口现算;在飞的 run 照用它自己报的。stale = 那份 context_info 的窗口相关项
 * (压缩线、封顶提示)已不作数。引擎没声明 ultraUncapped(老引擎 Ultra 也封顶、context_info 不带 ultra)时 Ultra 不影响窗口。
 * 按 ctxInfo.ultra 判而不是切换时清 store:重放事件会把旧的那份原样放回来。
 */
export function contextRingWindow(o: {
  ctxInfo?: CtxInfo | null; contextWindow?: number; running?: boolean; ultra: boolean; model?: ModelInfo; engineUncapped?: boolean
}): { window?: number; stale: boolean } {
  const ultra = o.ultra && !!o.engineUncapped
  const stale = !!o.ctxInfo && !o.running && !!o.ctxInfo.ultra !== ultra
  if (!stale && (o.ctxInfo || !ultra)) return { window: o.contextWindow, stale }
  return { window: (ultra ? ultraContextWindow(o.model) : o.model?.contextWindow) || o.contextWindow, stale }
}

/** 1M 级模型在默认与最大之间多给的一档(老引擎缺省 272k 时);新引擎下它就是 1M 级模型的缺省。 */
export const CTX_MID_TOKENS = 512_000
/** 自定义档的下限(k);与设置页手填的下限 4000 token 同量级,再小压缩会一直转。 */
export const CTX_CUSTOM_MIN_K = 16

/** 「上下文上限」行:模型本身窗口 > 缺省才有得开;已手动覆盖过的也露(好改回默认)。老引擎不下发 max/cap → null。
 *  缺省 = 引擎按模型下发的 defaultContextWindow(11-06 起 1M 级 512k,其余 272k);老引擎没有它 → min(max, cap)。
 *  另给一档 alt:缺省低于 512k 而模型超过 512k → 512k(老引擎);缺省是 512k → 272k(想省点的人不用手填)。
 *  selected=null = 自定义(菜单里手填 / 设置页填的其它值)。
 *  ultra:行上显示 Ultra 下实际用的窗口;选项与勾选仍描述本机存的按模型设置(关掉 Ultra 后照它)。 */
export function contextLimitOptions(model: ModelInfo | undefined, cap: number | undefined, ultra = false): { current: number; defaultTokens: number; altTokens?: number; maxTokens?: number; selected: 'default' | 'alt' | 'max' | null } | null {
  const max = model?.maxContextWindow
  if (!model?.contextWindow || !max || !cap) return null
  const overridden = model.contextWindowSource === 'override'
  const def = Math.min(max, model.defaultContextWindow || cap)
  if (max <= def && !overridden) return null
  const alt = max > CTX_MID_TOKENS && def < CTX_MID_TOKENS ? CTX_MID_TOKENS : def > cap ? cap : undefined
  return {
    current: (ultra && ultraContextWindow(model)) || model.contextWindow,
    defaultTokens: def,
    ...(alt ? { altTokens: alt } : {}),
    ...(max > def ? { maxTokens: max } : {}),
    // 手填的其它值(如 500000)算自定义,行上照实显示当前值
    selected: !overridden ? 'default' : max > def && model.contextWindow === max ? 'max'
      : alt && model.contextWindow === alt ? 'alt' : null,
  }
}

/** 「自定义」档:按 k 填(400 = 400k),回车写进本机覆盖;范围 [16k, 模型最大],超过模型真实窗口会直接撞上游。 */
function ContextCustomRow({ ctx, onPick }: { ctx: { current: number; maxTokens?: number; selected: string | null }; onPick: (tokens: number) => void }): React.ReactElement {
  const { t } = useI18n()
  const maxK = Math.floor((ctx.maxTokens || 0) / 1000)
  const [text, setText] = useState(ctx.selected === null ? String(Math.round(ctx.current / 1000)) : '')
  const [bad, setBad] = useState(false)
  const range = { min: `${CTX_CUSTOM_MIN_K}k`, max: `${maxK}k` }
  const commit = (): void => {
    const k = Number(text.trim().replace(/k$/i, ''))
    if (!Number.isFinite(k) || k < CTX_CUSTOM_MIN_K || k > maxK) { setBad(true); return }
    onPick(Math.round(k * 1000))
  }
  return (
    <>
      <label className={`model-picker-search cm-ctx-custom${ctx.selected === null ? ' active' : ''}`}>
        <span className="cm-ctx-custom-k">{t('pill.ctxCustom')}</span>
        <input
          inputMode="decimal" aria-label={t('pill.ctxCustom')} aria-invalid={bad || undefined}
          placeholder={t('pill.ctxCustomPlaceholder', range)} value={text}
          onChange={(e) => { setText(e.target.value); setBad(false) }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit() } }}
        />
        <span className="mi-check">{ctx.selected === null ? '✓' : ''}</span>
      </label>
      {bad && <div className="menu-section cm-foot cm-ctx-custom-bad" role="alert">{t('pill.ctxCustomInvalid', range)}</div>}
    </>
  )
}

/** 原生 range 的 index ↔ 可见档位映射集中在这里，避免视图和键盘路径各算一套。 */
export function effortAt(index: number, levels = THINKING_LEVELS): Thinking {
  return levels[Math.max(0, Math.min(levels.length - 1, Math.round(index)))]
}

/** 带 Ultra 的滑杆:可见档之后多一格。Ultra = { max, ultra:true };其余格 = 该档 + ultra:false(显式关)。
 *  不把 'ultra' 塞进 THINKING_LEVELS —— 那张表还喂 Agent 档案 / 团队 / 项目设置等七八处下拉,它们都没有 Ultra。 */
export function effortStopAt(index: number, allowUltra: boolean, levels = THINKING_LEVELS): { level: Thinking; ultra?: boolean } {
  const i = Math.round(index)
  if (allowUltra && i >= levels.length) return { level: 'max', ultra: true }
  return { level: effortAt(i, levels), ...(allowUltra ? { ultra: false } : {}) }
}

/** 高级区各模型槽的候选过滤规则（与设置页一致）。 */
export function catalogForDefaultSlot(models: ModelInfo[], slot: DefaultModelSlot): ModelInfo[] {
  if (slot === 'imageModelId') return models.filter((m) => m.modelType === 'image_gen')
  const llms = models.filter((m) => (m.modelType || 'llm') === 'llm')
  return slot === 'visionModelId' ? llms.filter((m) => m.supportsVision !== false) : llms
}

/** 仅当文本溢出才在 hover 时跑马灯。位移按实测溢出量(scrollWidth − clientWidth)走 --marquee-shift,宽度一变
 *  (展开、Ultra 标签占位、窄栏)就重新量 —— 原来写死按 160px 框算、只在文字变化时量,名字被挤窄时不滚或滚不到头(creview 09-27)。 */
/** Ultra 胶囊的流星只在 agent 运行时出现:开跑由慢渐快、停下由快渐慢。
 *  改 CSS 的 animation-duration 会让进度跳帧,所以逐帧改各条动画的 playbackRate(浏览器保持当前进度);
 *  整组透明度随速率升降,停稳后暂停。中途反向从当前速率接着走。 */
const STREAK_RAMP_MS = 1200
function useStreakRamp(ref: React.RefObject<HTMLSpanElement | null>, active: boolean, mounted: boolean): void {
  const rate = useRef(0)
  const seen = useRef<HTMLSpanElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (seen.current !== el) { seen.current = el; rate.current = 0 } // 刚挂上的新动画从静止起步
    // 每帧现取:减少动效开关一翻,CSS 会重建这几条动画,攥着旧对象就调不到新的(jsdom 没有 getAnimations)
    const anims = (): Animation[] => el.getAnimations?.({ subtree: true }) ?? []
    const from = rate.current
    const to = active ? 1 : 0
    const dur = STREAK_RAMP_MS * Math.abs(to - from)
    // 跑 / 停交给 CSS 的 animation-play-state(data-on 放行):不调 play()/pause(),CSS 重建出来的动画也天然守规矩
    anims().forEach((a) => { a.playbackRate = from })
    if (active) el.dataset.on = ''
    const t0 = performance.now()
    let raf = 0
    const step = (now: number): void => {
      const p = dur ? Math.min(1, (now - t0) / dur) : 1
      const r = from + (to - from) * p * p * (3 - 2 * p)
      const list = anims()
      rate.current = r
      list.forEach((a) => { a.playbackRate = r })
      el.style.opacity = String(Math.min(1, r * 2))
      if (p < 1) raf = requestAnimationFrame(step)
      else if (!active) delete el.dataset.on
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [ref, active, mounted])
}

/**
 * 模型胶囊第三档(用户 11-17 定 3A):缩写档(卡宽 ≤480,useComposerLayout)还放不下 —— 缩写被截断或底行溢出 —— 就只剩图标。
 * 回到缩写要看底行的 .t2c-grow 空出来的宽度够不够换回去(多留 12px 回滞,防在临界宽度来回跳)。
 * 判据是「这一行放不放得下」而不是固定宽度:左边多一个芯片(Agent、权限)也会触发。
 */
function usePillIconTier(wrapRef: React.RefObject<HTMLSpanElement | null>, compact: boolean, labelKey: string): boolean {
  const [icon, setIcon] = useState(false)
  const need = useRef(0)
  useLayoutEffect(() => {
    if (!compact) { setIcon(false); return }
    const wrap = wrapRef.current
    const row = wrap?.closest<HTMLElement>('.t2c-row')
    if (!wrap || !row) return
    // 名字 / 档位变了:上一次记的「缩写要多宽」作废,先回缩写档按新内容重判
    need.current = 0
    const check = (): void => {
      const btn = wrap.querySelector<HTMLElement>('.model-pill-btn')
      if (!btn) return
      const spare = row.querySelector<HTMLElement>(':scope > .t2c-grow')?.offsetWidth ?? 0
      if (wrap.dataset.tier !== 'icon') {
        const label = wrap.querySelector<HTMLElement>('.model-pill-compact')
        // 截断发生在里面那段带省略号的名字上(外层 inline-flex 自己不溢出),逐段量。
        // 长名字在缩写档本来就被 180px 上限截短 —— 那不算放不下:只有这一行已经没空余(spare≈0)时的截断才降档。
        const cut = label ? Math.max(label.scrollWidth - label.clientWidth, ...[...label.children].map((c) => c.scrollWidth - c.clientWidth)) : 0
        const spill = row.scrollWidth - row.clientWidth
        if ((cut > 1 && spare < 1) || spill > 1) {
          // 要换回缩写得空出多宽:截掉的那截加回来,但不超过缩写档自己的上限(max-width 180,再长本来就省略)
          const cap = parseFloat(getComputedStyle(wrap).maxWidth) || Infinity
          need.current = Math.min(btn.offsetWidth + Math.max(cut, spill, 0), cap)
          setIcon(true)
        }
        return
      }
      if (spare >= need.current - btn.offsetWidth + 12) setIcon(false)
    }
    check()
    const ro = new ResizeObserver(check)
    ro.observe(row)
    ro.observe(wrap)
    // 图标档下 wrap 定宽、row 随卡片:停止钮 / 芯片消失只让空位变宽,不观察它就回不到缩写档(评审 11-17)
    const grow = row.querySelector<HTMLElement>(':scope > .t2c-grow')
    if (grow) ro.observe(grow)
    return () => ro.disconnect()
  }, [wrapRef, compact, labelKey])
  return compact && icon
}

/** Prompt hosts can sit anywhere in a scrolling View; their menus escape its clipping context. */
export const ModelPill: React.FC<{
  className?: string
  /** Revoke an open native sheet when its session / execution target changes. */
  scopeKey?: string
  /** Atomic draft update for shared prompt hosts; avoids two callbacks overwriting each other's draft. */
  onSelectionChange?: (patch: { modelId?: string; thinkingLevel?: Thinking; ultra?: boolean }) => void
  /** Escape a prompt host's scrolling/clipping context and flip vertically when needed. */
  menuPortal?: boolean
  /** Composer2 传入时由三颗胶囊共用一个排他开关；harness / 独立用法仍可不受控。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Chat Box 底排的水滴开合(views/chat2/useCapsuleDroplet):胶囊撑宽 / 倒放 / 再点同一颗。不传 = 开着就撑宽、关就直接收。 */
  capsule?: CapsuleControl
  disabled?: boolean
  modelId?: string
  groups: ModelPillGroup[]
  onSelect: (id: string) => void
  thinkingLevel?: Thinking
  /** 第二参只在 allowUltra 时给:true = 停在 Ultra 格,false = 其余格(显式关 Ultra)。 */
  onThinkingChange?: (lv: Thinking, ultra?: boolean) => void
  /** 滑杆在 max 之后多一格 Ultra(本机 work 会话才给:delegate 只在本机引擎有)。 */
  allowUltra?: boolean
  /** 会话的 Ultra 开关;allowUltra 时它压过 thinkingLevel 决定显示(引擎那边 ultra 也压过存值的档)。 */
  ultra?: boolean
  /** agent 正在跑:Ultra 胶囊的流星只在这时出现(开跑渐快、停下渐慢)。 */
  running?: boolean
  /** 旧目录兼容。完整能力优先取模型条目。 */
  supportedThinking?: string[]
  /** 会话的 Fast 开关;fastTier(当前模型目录里的 Fast 说明)缺席或不给 onFastChange 时不露这一行。
   *  'ultra' = 极速档:只在 ultrafastTier 在场时多露一行「极速模式」;换到没有极速档的模型时按 Fast 显示(引擎同口径)。 */
  fast?: boolean | 'ultra'
  fastTier?: string
  ultrafastTier?: string
  onFastChange?: (fast: boolean | 'ultra') => void
  /** 本 run 实际生效档；与请求档不同则在推理强度摘要中显示降档。 */
  effectiveThinking?: string
  /** 高级区需要全量目录（主模型列表可能已按云端会话过滤，不能拿它代替）。 */
  modelsResponse?: ModelsResponse | null
  defaultModelIds?: Partial<Record<DefaultModelSlot, string>>
  onDefaultModelChange?: (slot: DefaultModelSlot, modelId: string) => void
  /** 写本机该模型的窗口覆盖(null = 交还默认)。不传、或引擎报 modelOverridesWritable 不为 true,就不露「上下文上限」行。 */
  onContextWindowChange?: (modelId: string, tokens: number | null) => void
  /** 无可选模型时的只读标签（外部引擎：用引擎默认）。 */
  emptyLabel?: string
  footnote?: string
  title?: string
  /** 药丸最前面的图标:不传 = 机器人;null = 不要图标。 */
  icon?: React.ReactNode
  /** 手机(有原生半屏时):点药丸出的是一张合并菜单 —— 模型 / 思考档位各一行(当前值写在行上,点进去是选项页),
   *  后面接 `extra` 给的行(Composer2 给「模式」),再往下是高级。原生呈现不了、或目录太大放不下时调
   *  `onUnavailable`,并照旧走模型选择器。不传 = 模型选择器(插件的输入框等)。 */
  hub?: { title: string; back: string; extra: () => SheetMenuItem[]; onUnavailable?: () => void }
}> = ({
  className, scopeKey, onSelectionChange, menuPortal = false, open: controlledOpen, onOpenChange, capsule,
  disabled, modelId, groups, onSelect, thinkingLevel, onThinkingChange, allowUltra = false, ultra, running = false, supportedThinking, effectiveThinking,
  fast, fastTier, ultrafastTier, onFastChange, modelsResponse, defaultModelIds, onDefaultModelChange, onContextWindowChange, emptyLabel, footnote, title, icon, hub,
}) => {
  const { t, locale } = useI18n()
  const pickerPrefs = useModelPickerPreferences()
  const phone = useNativeChromeInstalled()
  const [query, setQuery] = useState('')
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setPillOpen = (next: boolean): void => {
    if (!next && menuRef.current?.contains(document.activeElement)) wrapRef.current?.querySelector('button')?.focus({ preventScroll: true })
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }
  /** 点空白 / Esc / 标题栏 × / 再点胶囊:有水滴开合就倒放,否则直接收。 */
  const dismissPill = (): void => {
    if (!capsule) { setPillOpen(false); return }
    if (menuRef.current?.contains(document.activeElement)) wrapRef.current?.querySelector('button')?.focus({ preventScroll: true })
    capsule.dismiss()
  }
  const [advanced, setAdvanced] = useState(false)
  const [pane, setPane] = useState<Pane | null>(null)
  const returnPaneFocus = useRef<Pane | null>(null)
  const [placement, setPlacement] = useState<NestedPanelPlacement>('right')
  const [subTop, setSubTop] = useState(0)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const { compact } = useComposerLayout(wrapRef)
  const menuRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (pane || !returnPaneFocus.current) return
    const previous = returnPaneFocus.current
    returnPaneFocus.current = null
    menuRef.current?.querySelector<HTMLElement>(`[data-pane-trigger="${previous}"]`)?.focus()
  }, [pane])
  const nativeCall = useRef<AbortController | null>(null)
  const [nativeOpen, setNativeOpen] = useState(false)
  const expanded = open && !nativeOpen && (capsule ? capsule.expanded : true)
  const catalogKey = groups.flatMap(g => g.options.map(m => m.id)).join('\n')
  useEffect(() => () => { nativeCall.current?.abort(); nativeCall.current = null }, [])
  useLayoutEffect(() => {
    if (nativeCall.current) { nativeCall.current.abort(); nativeCall.current = null; setNativeOpen(false); setPillOpen(false) }
  }, [scopeKey, disabled, modelId, thinkingLevel, ultra, fast, catalogKey])
  useEffect(() => { if (!open) { nativeCall.current?.abort(); nativeCall.current = null; setNativeOpen(false) } }, [open])
  const subRef = useRef<HTMLDivElement>(null)
  const hoverTimer = useRef(0)
  const cancelHover = (): void => window.clearTimeout(hoverTimer.current)
  const menuFix = useEdgeNudge(open && !menuPortal && !compact, { boundary: '.t2-chat-view', subPanels: true })
  const subFix = useEdgeNudge(pane && !compact ? `${pane}:${placement}` : '', { boundary: '.t2-chat-view' })

  useEffect(() => {
    if (!open) { cancelHover(); setPane(null); setAdvanced(false); setQuery(''); return }
    // data-keep-menus:从本菜单弹出的确认框(开 Ultra)—— 点它、在它里面按 Esc 都不算离开菜单
    const keep = (t: EventTarget | null): boolean => !!(t as HTMLElement | null)?.closest?.('[data-keep-menus]')
    const onDown = (e: MouseEvent) => { if (!keep(e.target) && !wrapRef.current?.contains(e.target as Node) && !menuRef.current?.contains(e.target as Node)) dismissPill() }
    // 确认框开着时 Esc 只关确认框(焦点被 Tab 到背景也一样),不连带关菜单
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[data-keep-menus]')) return
      if (compact && !composerMenuHasFocus(menuRef.current, wrapRef.current)) return
      if (compact && pane) { e.preventDefault(); e.stopImmediatePropagation(); backToMain() }
      else dismissPill()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open, compact, pane]) // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const menu = menuRef.current
    const sub = subRef.current
    if (compact || !pane || !menu || !sub) return
    const update = (): void => {
      const menuRect = menu.getBoundingClientRect()
      const boundaryRect = (menu.closest('.t2c-card') || menu.closest('.t2-chat-view'))?.getBoundingClientRect()
      const viewRect = menu.closest('.t2-chat-view')?.getBoundingClientRect()
      const triggerRect = menu.querySelector<HTMLElement>(`[data-pane-trigger="${pane}"]`)?.getBoundingClientRect()
      const zoom = zoomOf(sub)
      const next = nestedPanelPlacement(menuRect.left, menuRect.right, sub.offsetWidth, boundaryRect?.left ?? 0, boundaryRect?.right ?? window.innerWidth, zoom)
      setPlacement((prev) => prev === next ? prev : next)
      if (triggerRect) {
        const nextTop = nestedPanelTop(
          triggerRect.top,
          sub.offsetHeight,
          menuRect.top,
          menuRect.bottom,
          viewRect?.top ?? 0,
          viewRect?.bottom ?? window.innerHeight,
          zoom,
        )
        setSubTop((prev) => Math.abs(prev - nextTop) < 0.5 ? prev : nextTop)
      }
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener(UI_ZOOM_EVENT, update)
    const ro = new ResizeObserver(update)
    ro.observe(menu)
    ro.observe(sub)
    const boundary = menu.closest('.t2c-card') || menu.closest('.t2-chat-view')
    if (boundary) ro.observe(boundary)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener(UI_ZOOM_EVENT, update)
      ro.disconnect()
    }
  }, [pane, compact])
  // 子面板从那一行渗出来(Chat Box 水滴开合时;放在定位之后,拿到改过的左右 / 高度)
  useSubPanelFlow(!!capsule && expanded && !compact, pane, `${placement}:${Math.round(subTop)}`,
    () => menuRef.current?.querySelector<HTMLElement>(`[data-pane-trigger="${pane}"]`) ?? null, subRef, menuRef)

  const all = groups.flatMap((g) => g.options)
  const hasModels = all.length > 0
  const current = all.find((m) => m.id === modelId) || modelsResponse?.models.find((m) => m.id === modelId)
  const readonly = !onThinkingChange && !hasModels && !!emptyLabel
  // 倍率门槛:cap 读不到(没登录 / 老扩展 / 读失败)= null,一个都不锁。限时开放中的(trials)不锁,到点 trialNow 往后跳、锁翻回来
  const { cap: multiplierCap, trials, now: trialNow } = useModelTierGate()
  // 原生选择器 / 合并菜单答回时用的是打开那一刻的闭包:上限可能在那之后才读到,判定读 ref 里最新的值
  const multiplierCapRef = useRef(multiplierCap)
  multiplierCapRef.current = multiplierCap
  const trialsRef = useRef(trials)
  trialsRef.current = trials
  const lockedModel = (id?: string | null): boolean => {
    if (!id) return false
    return isModelTierLocked(all.find((m) => m.id === id) || modelsResponse?.models.find((m) => m.id === id), multiplierCapRef.current, trialsRef.current)
  }
  const currentLocked = isModelTierLocked(current, multiplierCap, trials, trialNow)
  /** 限时开放真解锁了这个模型 → 到期毫秒(选择器第二行、原生菜单说明段、悬停提示用) */
  const trialOf = (m: { id?: string; multiplier?: number | null; source?: string } | null | undefined): number | null => trialEndsAt(m, multiplierCap, trials, trialNow)
  const trialLine = (at: number): string => (at - trialNow < 86_400_000 && new Date(at).toDateString() === new Date(trialNow).toDateString()
    ? t('pill.trialToday', { time: formatTime(at) })
    : t('pill.trialUntil', { date: formatMonthDay(at) })) // 那一列只有 ~88px:数字短日期,中英同形
  // 锁住的模型要升到哪一档:有上限(可能有锁)才去拉方案;算不出回落「升级后可用」
  const upgradeTiers = useUpgradeTiers(multiplierCap != null)
  const minTier = (m: { multiplier?: number | null } | null | undefined) => {
    const tier = minTierForMultiplier(upgradeTiers, m?.multiplier)
    return tier ? upgradeTierLabel(tier, locale) : null
  }
  const lockedNote = (m: { multiplier?: number | null } | null | undefined): string => {
    const tier = minTier(m)
    return tier ? t('pill.lockedTier', { tier }) : t('pill.locked')
  }
  const lockTipText = (m: { name: string; multiplier?: number | null }): string => {
    const tier = minTier(m)
    return tier ? t('pill.lockTipTier', { name: m.name, tier }) : t('pill.lockTip', { name: m.name })
  }
  const trialTipText = (m: { multiplier?: number | null }, at: number): string => {
    const tier = minTier(m), datetime = formatDateTime(at, { locale })
    return tier ? t('pill.trialTip', { datetime, tier }) : t('pill.trialTipBare', { datetime })
  }
  // Only index missing names on demand, in catalog order before any search filtering.
  let unnamed: Map<string, number> | undefined
  const displayName = (m: ModelPillOption): string => {
    const name = publicModelName(m)
    if (name) return name
    if (!unnamed) {
      unnamed = new Map()
      for (const option of modelsResponse?.models ?? all) {
        if (!publicModelName(option) && !unnamed.has(option.id)) unnamed.set(option.id, unnamed.size + 1)
      }
    }
    if (!unnamed.has(m.id)) unnamed.set(m.id, unnamed.size + 1)
    return t('pill.unnamedModel', { n: unnamed.get(m.id)! })
  }
  // 同一个模型名挂在多个通道下(codex 和 openai-2 都有 gpt-6.2-sol)→ 按钮带上通道名,不然只能展开菜单 / 查库才知道在哪个通道上。
  // 没重名就不变(同子会话「不同才显示芯片」一个思路)。compactName 仍按裸名缩写:窄排只放得下名字,通道名在 title / aria-label 里。
  const baseName = current ? displayName(current) : ''
  const channel = baseName ? duplicateNameChannel(current!.id, baseName, groups, modelsResponse?.models) : ''
  const label = (channel ? `${baseName} · ${channel}` : baseName) || emptyLabel || t('input.selectModel')
  const [lockTip, setLockTip] = useState<string | null>(null)
  useEffect(() => { if (!open || !pane) setLockTip(null) }, [open, pane])
  const isUltra = allowUltra && !!ultra
  // Ultra 开着时请求档恒 max(引擎同口径),存值是什么都不看。
  const requested = isUltra ? 'max' : thinkingLevel || 'medium'
  const [showExtra, setShowExtra] = useExtraLevels(modelId)
  const choices = thinkingChoices(current?.thinkingLevels ? current : { thinkingLevels: supportedThinking }, requested, showExtra)
  const { visible: levels, level: effLevel, fixed, toggle } = choices
  const levelText = (lv: Thinking) => toggle && lv !== 'off' ? t('pill.thinkingOn') : effortDisplay(lv, t)
  const effortText = isUltra ? t('pill.ultra') : fixed ? t('pill.fixedEffort') : levelText(effLevel)
  const showEffort = !!onThinkingChange && (!fixed || isUltra)
  const adjustment = !isUltra && choices.adjusted
    ? t('pill.adjustedEffort', { level: effortDisplay(requested, t), actual: effortText }) : ''
  const showFast = !!onFastChange && !!fastTier
  const fastOn = showFast && !!fast
  const showUltrafast = showFast && !!ultrafastTier
  const ultrafastOn = showUltrafast && fast === 'ultra'
  const fastText = fastTier ? fastTierText(fastTier, t) : ''
  const ultrafastPrice = ultrafastTier ? /(\d+(?:\.\d+)?)x price/i.exec(ultrafastTier)?.[1] : undefined
  const ultrafastText = ultrafastPrice ? t('pill.ultrafastDesc', { price: ultrafastPrice }) : ultrafastTier || ''
  const speedTag = ultrafastOn ? t('pill.ultrafastTag') : t('pill.fastTag')
  const compactName = (baseName || label).replace(/^gpt-[0-9.]+-(luna|sol|astra|terra)$/i, (_, name: string) => name[0].toUpperCase() + name.slice(1))
  const compactEffort = !showEffort ? '' : isUltra ? 'Ultra' : toggle ? effortText : ({ off: 'Off', minimal: 'Min', low: 'L', medium: 'M', high: 'H', xhigh: 'XH', max: 'Max' } as const)[effLevel]
  const effort = `${showEffort ? ` · ${effortText}` : ''}${fastOn ? ` · ${speedTag}` : ''}`
  const iconOnly = usePillIconTier(wrapRef, compact, `${compactName}|${compactEffort}|${fastOn}|${currentLocked}`)
  const lastStop = Math.max(1, levels.length - (allowUltra ? 0 : 1))
  const effortIndex = isUltra ? lastStop : Math.max(0, levels.indexOf(effLevel))
  const effortPct = `${(effortIndex / lastStop) * 100}%`
  const effortThumbLeft = `calc(${effortPct} + ${(0.5 - effortIndex / lastStop) * 25}px)`
  // Retain the runtime correction when it differs from both the request and the catalog.
  const effectiveText = effectiveThinking && effectiveThinking !== requested && effectiveThinking !== effLevel
    ? ` → ${effortDisplay(effectiveThinking as Thinking, t)}`
    : ''
  const isMax = isUltra || (!fixed && effLevel === 'max')
  const effortCls = `${isMax ? ' is-max' : ''}${isUltra ? ' is-ultra' : ''}`
  const streaksRef = useRef<HTMLSpanElement>(null)
  useStreakRamp(streaksRef, running, isUltra)
  // 冲击波只在菜单开着时「刚切进 Ultra」放一次(动画结束即卸载);重开菜单、启动时本来就是 Ultra 都不放。
  const [burst, setBurst] = useState(0)
  const prevUltra = useRef(isUltra)
  useEffect(() => {
    if (isUltra && !prevUltra.current && open) setBurst((n) => n + 1)
    prevUltra.current = isUltra
  }, [isUltra, open])
  // 动画没放完就关了菜单:元素卸载、onAnimationEnd 不会来,不清的话重开菜单会重播(creview 09-27)
  useEffect(() => { if (!open) setBurst(0) }, [open])
  const ultraNoteId = useId()
  // 能不能写由引擎说了算(桌面连外部 / 云端 worker 那边 PUT 404):别按宿主猜
  const ctx = onContextWindowChange && modelId && modelsResponse?.modelOverridesWritable
    ? contextLimitOptions(modelsResponse.models.find((m) => m.id === modelId), modelsResponse.contextWindowCap, isUltra && !!modelsResponse.ultraUncapped)
    : null
  const pickContext = (tokens: number | null): void => {
    cancelHover()
    setPane(null)
    if (modelId) onContextWindowChange?.(modelId, tokens)
  }

  const groupCatalog = (models: ModelInfo[]): ModelPillGroup[] => groupPickerModels(models, pickerPrefs).map((g) => ({
    key: g.key, source: g.source, label: g.provider, options: g.models.map((m) => ({ ...m, description: `${m.provider} · ${m.id}` })),
  }))

  const slotModels = (slot: DefaultModelSlot): ModelInfo[] => catalogForDefaultSlot(modelsResponse?.models || [], slot)
  const cloudDefaultFor = (slot: DefaultModelSlot): string | null | undefined => modelsResponse?.[slot]
  const modelName = (id?: string | null): string => {
    if (!id) return ''
    return displayName(modelsResponse?.models.find((m) => m.id === id) ?? { id, name: id, source: 'forsion' })
  }
  const slotLabel = (slot: DefaultModelSlot): string => {
    const selected = defaultModelIds?.[slot]
    if (selected) return modelName(selected)
    const cloud = cloudDefaultFor(slot)
    return cloud ? `${t('pill.followCloudDefault')} · ${modelName(cloud)}` : t('pill.followCloudDefault')
  }
  const slotRows: Array<{ slot: DefaultModelSlot; label: string }> = [
    { slot: 'backgroundModelId', label: t('pill.defaultAuxModel') },
    { slot: 'imageModelId', label: t('pill.defaultImageModel') },
    { slot: 'visionModelId', label: t('pill.defaultVisionModel') },
  ]

  const slot: DefaultModelSlot | null = pane && pane !== 'model' && pane !== 'context' ? pane : null
  const rawPaneGroups = pane === 'model' ? groups : slot ? groupCatalog(slotModels(slot)) : []
  const q = query.trim().toLowerCase()
  const paneGroups = rawPaneGroups.map((g) => ({ ...g, options: g.options.filter((m) => `${g.label} ${displayName(m)} ${m.id} ${m.tags?.map((tag) => tag.text).join(' ') || ''}`.toLowerCase().includes(q)) })).filter((g) => g.options.length)
  const paneValue = pane === 'model' ? modelId : slot ? (defaultModelIds?.[slot] || '') : ''
  const selectDefault = (slot: DefaultModelSlot, id: string): void => {
    if (lockedModel(id)) { setLockTip(id); return }
    onDefaultModelChange?.(slot, id)
    cancelHover()
    setPane(null)
  }
  const showPane = (p: Pane) => (): void => { cancelHover(); if (pane !== p) setQuery(''); setPane(p) }
  // ponytail: 悬停要停够 PANE_HOVER_MS 才开 / 切二级面板 —— 朝面板划过别的行(叠放时必经)不再被抢走。
  // 划得比这还慢仍会误切;真有人报,再上「朝面板方向移动时不切」的安全三角。聚焦 / 点击照旧立即。
  // 辅助模型槽的面板是点开的,列的又和「模型」面板几乎是同一份清单:它开着时,鼠标停在「模型」/「上下文」行上不许把面板悄悄换掉 ——
  // 换过去看不出来,点下去改的却是主模型,还会被记成新会话的默认(用户 2026-10-13 实报:新对话卡在辅助模型上)。要换就点那一行。
  const hoverPane = (p: Pane) => (): void => { cancelHover(); if (slot || compact) return; hoverTimer.current = window.setTimeout(showPane(p), PANE_HOVER_MS) }

  function backToMain(): void {
    returnPaneFocus.current = pane
    cancelHover(); setPane(null); setQuery('')
  }

  const canUpgrade = typeof window !== 'undefined' && !!window.tangu?.openPayCenter
  const openUpgrade = (): void => { setPillOpen(false); void window.tangu?.openPayCenter?.({ entry: 'other' }) } // entry:下单入口(遥测 v3),模型锁的升级不属额度提示
  /** 选中了当前档位用不了的模型:不选,就地说明。原生菜单那两条路答回后菜单已收,改弹一张原生小卡;没有原生面就回到网页菜单里那一行下面说。 */
  const lockedPicked = (id: string): void => {
    const model = all.find((m) => m.id === id) || modelsResponse?.models.find((m) => m.id === id)
    const name = model ? displayName(model) : modelName(id)
    if (nativeSheetPresenter()) {
      void runNativeSheetMenu({ title: name, sections: [{
        items: canUpgrade ? [{ id: 'upgrade', label: t('pill.lockUpgrade'), run: openUpgrade }] : [{ id: 'locked', label: lockedNote(model) }],
        footer: lockTipText({ name, multiplier: model?.multiplier }),
      }] })
      return
    }
    setPillOpen(true); setPane('model'); setLockTip(id)
  }

  const thinkingField = (c: ReturnType<typeof thinkingChoices>, mode = current?.thinkingMode): PickerField => {
    const option = (lv: Thinking) => ({ value: lv, label: c.toggle && lv !== 'off' ? t('pill.thinkingOn') : effortDisplay(lv, t) })
    const options = c.fixed ? [] : c.visible.map(option)
    const extra = c.all.filter(l => !c.visible.includes(l)).map(option)
    return { id: 'thinking', label: mode === 'prefix' ? t('pill.promptEffort') : t('pill.rowEffort'), value: isUltra ? 'ultra' : c.fixed && allowUltra ? 'max' : c.level, groups: [
      { label: '', options: [
        ...options,
        ...(allowUltra && c.fixed ? [{ value: 'max', label: t('pill.fixedEffort') }] : []),
        ...(allowUltra ? [{ value: 'ultra', label: t('pill.ultra'), detail: t('pill.ultraTitle') }] : []),
      ] },
      ...(extra.length ? [{ label: t('pill.moreEffort'), options: extra }] : []),
    ] }
  }

  /** 原生呈现的两种形态(模型选择器 / 合并菜单)共用的一份字段:目录、当前值、可选项。 */
  const pickerFields = (): PickerField[] => {
    const toGroups = (input: ModelPillGroup[]): PickerGroup[] => input.map(g => ({
      label: g.label,
      options: g.options.map(m => {
        const trial = trialOf(m)
        const multiplier = m.source === 'forsion' ? formatModelMultiplier(m.multiplier) : undefined
        const detail = [
          trial != null && t('pill.trialDetail', { date: formatDate(trial, { locale }) }),
          ...visibleModelTags(m.tags).map(tag => tag.text),
          pickerDescription(m, g.label),
        ].filter(Boolean).join(' · ') || undefined
        const locked = multiplier && isModelTierLocked(m, multiplierCap, trials, trialNow)
        return { value: m.id, label: displayName(m), detail, badge: locked ? `${multiplier} · ${lockedNote(m)}` : multiplier }
      }),
    }))
    const fields: PickerField[] = [{ id: 'model', label: t('pill.rowModel'), value: modelId || '', groups: toGroups(groups) }]
    if (onThinkingChange) fields.push(thinkingField(choices))
    if (showFast) fields.push({ id: 'speed', label: t('pill.rowFast'), value: ultrafastOn ? 'ultra' : fastOn ? 'fast' : 'standard', groups: [{ label: '', options: [
      { value: 'standard', label: t('pill.speedStandard') },
      { value: 'fast', label: t('pill.fastTag'), detail: fastText },
      ...(showUltrafast ? [{ value: 'ultra', label: t('pill.ultrafastTag'), detail: ultrafastText }] : []),
    ] }] })
    if (onDefaultModelChange) for (const { slot, label } of slotRows) fields.push({ id: slot, label, value: defaultModelIds?.[slot] || '', groups: [
      { label: '', options: [{ value: '', label: t('pill.followCloudDefault') }] }, ...toGroups(groupCatalog(slotModels(slot))),
    ] })
    if (ctx) fields.push({ id: 'context', label: t('pill.rowContext'), value: ctx.selected || 'custom', groups: [{ label: '', options: [
      { value: 'default', label: t('pill.ctxDefault', { n: fmtWindow(ctx.defaultTokens) }), detail: t('pill.ctxHint', { n: fmtWindow(ctx.defaultTokens) }) },
      ...(ctx.altTokens ? [{ value: 'alt', label: fmtWindow(ctx.altTokens) }] : []),
      ...(ctx.maxTokens ? [{ value: 'max', label: t('pill.ctxMax', { n: fmtWindow(ctx.maxTokens) }) }] : []),
    ] }] })
    return fields
  }
  /** 把原生答回的改动落到调用方(两种形态同一条路)。 */
  const applyChanges = (changes: ModelPickerValues): void => {
    const patch: { modelId?: string; thinkingLevel?: Thinking; ultra?: boolean } = {}
    // 唯一的选模型闸(原生选择器、合并菜单都经这里):用不了的不落,改给说明;别的改动照常
    if ('model' in changes && lockedModel(changes.model)) { lockedPicked(changes.model); changes = { ...changes }; delete changes.model }
    if ('model' in changes) patch.modelId = changes.model
    if ('thinking' in changes) {
      patch.thinkingLevel = changes.thinking === 'ultra' || (isUltra && toggle && changes.thinking === 'medium')
        ? 'max' : changes.thinking as Thinking
      if (allowUltra) patch.ultra = changes.thinking === 'ultra'
    }
    if (Object.keys(patch).length) {
      if (onSelectionChange) onSelectionChange(patch)
      else { if (patch.modelId !== undefined) onSelect(patch.modelId); if (patch.thinkingLevel) onThinkingChange?.(patch.thinkingLevel, patch.ultra) }
    }
    if ('speed' in changes) onFastChange?.(changes.speed === 'ultra' ? 'ultra' : changes.speed === 'fast')
    for (const { slot } of slotRows) if (slot in changes) {
      if (lockedModel(changes[slot])) lockedPicked(changes[slot])
      else onDefaultModelChange?.(slot, changes[slot])
    }
    // 原生菜单填不了数,自定义只在网页面板里;这里只有默认 / 另一档(512k 或 272k)/ 最大
    if ('context' in changes && !('model' in changes) && modelId) onContextWindowChange?.(modelId, changes.context === 'max' ? ctx?.maxTokens ?? null : changes.context === 'alt' ? ctx?.altTokens ?? null : null)
  }
  /** 合并菜单;条目数超过原生上限时先去掉高级,还放不下返回 null。 */
  const hubMenu = (extra: SheetMenuItem[]): SheetMenu | null => {
    const page = (f: PickerField): SheetMenuItem => {
      const kids = f.groups.map((g, gi) => ({
        ...(g.label ? { title: g.label } : {}),
        // 条目 id 用序号:原生那边 id 最长 160 字符,模型 id 不保证;答回的 id 只在这份快照里找回条目
        items: g.options.map((o, oi): SheetMenuItem => ({
          id: `${f.id}:${gi}:${oi}`, label: o.label, detail: [o.badge, o.detail].filter(Boolean).join(' · ') || undefined,
          ...(f.id === 'model' ? { searchText: o.value } : {}),
          checked: o.value === f.value, run: () => applyChanges({ [f.id]: o.value }),
        })),
      })).filter((s) => s.items.length)
      if (f.id === 'thinking' && kids.length > 1) {
        const extra = kids.pop()!
        kids[0].items.push({ id: 'effort-more', label: t('pill.moreEffort'), children: [{ items: extra.items }] })
      }
      const last = kids.length - 1
      return {
        id: `field:${f.id}`, label: f.label, detail: f.id === 'model' ? label : f.groups.flatMap((g) => g.options).find((o) => o.value === f.value)?.label,
        children: f.id === 'model' && footnote && last >= 0 ? [...kids.slice(0, last), { ...kids[last], footer: footnote }] : kids,
        ...(f.id === 'model' ? { search: { placeholder: t('pill.nativeSearch'), empty: t('pill.noModels') } } : {}),
      }
    }
    const count = (items: SheetMenuItem[]): number => items.reduce((n, it) => n + 1 + (it.children || []).reduce((m, s) => m + count(s.items), 0), 0)
    const fields = pickerFields().filter((f) => f.groups.some((g) => g.options.length))
    const isMain = (f: PickerField): boolean => f.id === 'model' || f.id === 'thinking' || f.id === 'speed'
    const main = [...fields.filter(isMain).map(page), ...extra]
    const advanced = fields.filter((f) => !isMain(f)).map(page)
    if (!main.length || count(main) > NATIVE_MENU_MAX_ITEMS) return null
    return { title: hub!.title, back: hub!.back, sections: [
      { items: main },
      ...(advanced.length && count(main) + count(advanced) <= NATIVE_MENU_MAX_ITEMS ? [{ title: t('pill.rowAdvanced'), items: advanced }] : []),
    ] }
  }

  const openPicker = async (): Promise<void> => {
    if (hub && !open && nativeSheetPresenter()) {
      const menu = hubMenu(hub.extra())
      if (menu) {
        // 上一次还没答回就又点了一下:先撤掉它 —— 否则换会话时只撤得到后一次,前一次的菜单还会出来、选中后落到旧会话的回调上
        nativeCall.current?.abort()
        const call = new AbortController()
        nativeCall.current = call
        const handled = await runNativeSheetMenu(menu, { signal: call.signal })
        if (nativeCall.current === call) nativeCall.current = null
        if (handled) return // 选了、取消了、或被撤回(撤回的那次到此为止)
      }
      // 原生菜单出不来:告诉调用方(模式药丸回来),这一下接着走下面的模型选择器,不让这次点击落空
      hub.onUnavailable?.()
    }
    const present = modelPickerPresenter()
    if (!present || open) { if (capsule) capsule.toggle(); else setPillOpen(!open); return }
    const fields = pickerFields()
    const palette = readNativeTheme()
    const request: ModelPickerRequest = { title: t('input.selectModel'), fields, footnote,
      labels: { done: t('pill.nativeDone'), search: t('pill.nativeSearch'), empty: t('pill.noModels'), back: t('pill.nativeBack'), advanced: t('pill.rowAdvanced') },
      // Older hosts use accent directly for text. Newer sheets also read the surfaces.
      theme: { ...palette, accent: palette.accentInk ?? palette.accent },
    }
    // A dedicated native sheet can change the model and the effort together.
    // Reuse the same choices for models with identical capabilities.
    if (onThinkingChange) {
      const variants: PickerField[] = []
      const indices = new Map<string, number>()
      const map = new Map(all.map(m => [m.id, m]))
      for (const option of fields[0].groups.flatMap(g => g.options)) {
        const variant = thinkingField(thinkingChoices(map.get(option.value), requested), map.get(option.value)?.thinkingMode ?? 'native')
        const key = JSON.stringify(variant)
        if (!indices.has(key)) { indices.set(key, variants.length); variants.push(variant) }
        option.thinkingIndex = indices.get(key)
      }
      request.thinkingVariants = variants
      // Preserve the raw preference across model changes, even when both models
      // render different effective values for it. The native UI reads the variant.
      const initial = fields.find(f => f.id === 'thinking')!
      if (!isUltra && all.some(m => m.id === modelId)) initial.value = requested
    }
    const call = new AbortController()
    nativeCall.current = call; setNativeOpen(true); setPillOpen(true)
    try {
      const result = await present(request, call.signal)
      if (call.signal.aborted || nativeCall.current !== call) return
      const changes = pickerChanges(request, result)
      nativeCall.current = null; setNativeOpen(false); setPillOpen(false)
      if (changes) applyChanges(changes)
    } catch {
      // Older/broken native hosts retain the existing fully functional Web picker.
      if (!call.signal.aborted && nativeCall.current === call) { nativeCall.current = null; setNativeOpen(false) }
    }
  }

  if (readonly) {
    return (
      <span ref={wrapRef} className={`composer-chip composer-chip--readonly${className ? ` ${className}` : ''}`} title={title}>
        {icon === undefined ? <Bot size={13} /> : icon}
        <ModelNameLabel className="pill-marquee" text={label} />
      </span>
    )
  }

  return (
    <span ref={wrapRef} className={`model-pill-wrap${expanded ? ' is-open' : ''}${open && !nativeOpen && capsule ? ' t2c-capsule-held' : ''}${className ? ` ${className}` : ''}`} data-compact={compact || undefined} data-tier={iconOnly ? 'icon' : compact ? 'short' : undefined} data-cmenu>
      <button type="button"
        className={`composer-chip model-pill-btn capsule-pill${icon === null ? '' : ' has-icon'}${expanded ? ' is-open' : ''}${capsule?.retracting ? ' is-retracting' : ''}${effortCls}${modelPickerPresenter() ? ' model-pill-btn--native' : ''}`}
        title={`${title || t('input.modelChipTitle')}: ${label}${effort}${currentLocked ? ` · ${lockedNote(current)}` : ''}`}
        aria-label={`${label}${effort}${currentLocked ? ` · ${lockedNote(current)}` : ''}`}
        data-tier-locked={currentLocked || undefined}
        disabled={disabled}
        aria-expanded={expanded}
        onClick={() => { void openPicker() }}
      >
        {isUltra && <span ref={streaksRef} className="pill-ultra-streaks" aria-hidden="true">{[0, 1, 2, 3].map((i) => <i key={i} />)}</span>}
        {icon === undefined ? <Bot size={13} /> : icon}
        {compact ? (
          <span className="model-pill-compact" aria-hidden="true">
            <ModelNameLabel text={compactName} />
            {compactEffort && <span className="model-pill-compact-effort"> · {compactEffort}</span>}
            {fastOn && <span> · {speedTag}</span>}
            {currentLocked && <Lock size={10} className="pill-lock" />}
          </span>
        ) : (
          <span className={`pill-model-label${isUltra ? ' pill-ultra-label' : ''}`}>
            <ModelNameLabel className="pill-marquee" text={label} />
            {isUltra ? (
              <>
                {currentLocked && <Lock size={11} className="pill-lock" aria-hidden="true" />}
                <span className="pill-ultra-tag">{effortText}</span>
              </>
            ) : (
              <>
                {effort && <span className="pill-model-effort">{effort}</span>}
                {currentLocked && <Lock size={11} className="pill-lock" aria-hidden="true" />}
              </>
            )}
          </span>
        )}
        {currentLocked && <span className="model-pill-corner-lock" aria-hidden="true"><Lock size={9} /></span>}
        <ChevronDown size={10} />
      </button>
      {open && !nativeOpen && (
        <ComposerMenuSurface
          portal={menuPortal || compact} compact={compact}
          className={`composer-menu composer-menu--model${compact && pane ? ' has-inline-pane' : ''}${capsule ? ' t2c-pour' : ''}`}
          anchorRef={wrapRef}
          innerRef={(el) => { menuRef.current = el; menuFix.ref.current = el; if (capsule) capsule.panelRef.current = el }}
          style={menuFix.style}
        >
          {compact && <ComposerMenuHeader title={pane === 'model' ? t('pill.rowModel') : pane === 'context' ? t('pill.rowContext') : slot ? slotRows.find(row => row.slot === slot)!.label : t('pill.compactTitle')} onBack={pane ? backToMain : undefined} onClose={dismissPill} />}
          <div className="cm-main" hidden={compact && !!pane}>
          {onThinkingChange && (
            <>
              {/* 高级内容放在触发行上方；菜单底边固定，所以展开时卡片向上生长、后三行不位移。 */}
              <div className={`cm-advanced-reveal${advanced ? ' is-open' : ''}`} aria-hidden={!advanced}>
                <div className="cm-advanced-reveal-inner">
                  <div className="cm-advanced-list">
                    {showEffort && <div className="cm-row cm-row--static">
                      <span className="cm-row-k">{t('pill.reasoningStrength')}</span>
                      <span className={`cm-row-v${effortCls}`}>{effortText}{effectiveText}</span>
                    </div>}
                    {choices.extras.length > 0 && <button type="button" className="cm-row cm-effort-extra"
                      role="switch" aria-checked={showExtra} tabIndex={advanced ? 0 : -1}
                      onClick={() => setShowExtra(!showExtra)}>
                      <span className="cm-row-k">{t('pill.showEffort', { levels: choices.extras.map(levelText).join(' / ') })}</span>
                      <span className="cm-row-v" /><MenuKnob on={showExtra} />
                    </button>}
                    {onDefaultModelChange && slotRows.map(({ slot, label: rowLabel }) => (
                      <button type="button"
                        key={slot}
                        className={`cm-row${pane === slot ? ' is-open' : ''}`}
                        data-pane-trigger={slot}
                        tabIndex={advanced ? 0 : -1}
                        onFocus={compact ? undefined : showPane(slot)}
                        onClick={showPane(slot)}
                      >
                        <span className="cm-row-k">{rowLabel}</span>
                        <span className="cm-row-v">{slotLabel(slot)}</span>
                        <ChevronRight size={13} />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              {/* 第一行：高级；它本身仍留在模型和 Effort 上方。 */}
              <button type="button"
                className={`cm-row cm-advanced-toggle${advanced ? ' is-open' : ''}`}
                aria-expanded={advanced}
                onClick={() => { setAdvanced((v) => !v); setPane(null) }}
              >
                <span className="cm-row-k">{t('pill.rowAdvanced')}</span>
                <span className="cm-row-v" />
                <ChevronRight size={13} />
              </button>
            </>
          )}

          {/* 高级与模型之间：上下文上限(只对窗口超过缺省上限的模型露出)。 */}
          {ctx && (
            <button type="button"
              className={`cm-row${pane === 'context' ? ' is-open' : ''}`}
              data-pane-trigger="context"
              onMouseEnter={hoverPane('context')}
              onMouseLeave={cancelHover}
              onFocus={compact ? undefined : showPane('context')}
              onClick={showPane('context')}
            >
              <span className="cm-row-k">{t('pill.rowContext')}</span>
              <span className="cm-row-v">{fmtWindow(ctx.current)}</span>
              <ChevronRight size={13} />
            </button>
          )}

          {/* 第二行：保留原有按 provider 分组的模型选择器。 */}
          <button type="button"
            className={`cm-row cm-model-row${pane === 'model' ? ' is-open' : ''}`}
            data-pane-trigger="model"
            onMouseEnter={hoverPane('model')}
            onMouseLeave={cancelHover}
            onFocus={compact ? undefined : showPane('model')}
            onClick={showPane('model')}
          >
            <span className="cm-row-k">{t('pill.rowModel')}</span>
            <ModelNameLabel className="cm-row-v" text={label} />
            <ChevronRight size={13} />
          </button>

          {/* 模型与思考条之间：Fast 开关(只对目录列了 Fast 档的模型露出;说明随模型变,如 1.5 倍 / 2 倍且额度消耗更快)。 */}
          {showFast && (
            <button type="button"
              role="switch"
              aria-checked={fastOn}
              className="cm-row cm-fast-row"
              onMouseEnter={cancelHover}
              onClick={() => onFastChange!(!fastOn)}
            >
              <span className="cm-fast-text"><span className="cm-row-k">{t('pill.rowFast')}</span><span className="cm-fast-note">{fastText}</span></span>
              <MenuKnob on={fastOn} />
            </button>
          )}
          {/* 极速:只对有极速档的模型(官方 OpenAI astra / 6.1-sol)露出;开它连带开 Fast,关它退回 Fast,关 Fast 一并关掉。 */}
          {showUltrafast && (
            <button type="button"
              role="switch"
              aria-checked={ultrafastOn}
              className="cm-row cm-fast-row"
              onMouseEnter={cancelHover}
              onClick={() => onFastChange!(ultrafastOn ? true : 'ultra')}
            >
              <span className="cm-fast-text"><span className="cm-row-k">{t('pill.rowUltrafast')}</span><span className="cm-fast-note">{ultrafastText}</span></span>
              <MenuKnob on={ultrafastOn} />
            </button>
          )}

          {/* 第三行：ChatGPT 式离散拖动条。Max 单独切换蓝紫渐变 + 星点层；Ultra 把星点换成并行光流(几路子代理同时在跑)。 */}
          {onThinkingChange && toggle && <button type="button" className="cm-row" role="switch"
            aria-checked={effLevel !== 'off'} onClick={() => onThinkingChange(effLevel === 'off' ? 'medium' : 'off', allowUltra ? false : undefined)}>
            <span className="cm-row-k">{t('pill.thinking')}</span><span className="cm-row-v" /><MenuKnob on={effLevel !== 'off'} />
          </button>}
          {onThinkingChange && (fixed || toggle) && allowUltra && <button type="button" className="cm-row" role="switch"
            title={t('pill.ultraTitle')} aria-checked={isUltra} onClick={() => onThinkingChange('max', !isUltra)}>
            <span className="cm-row-k">{t('pill.ultra')}</span><span className="cm-row-v" /><MenuKnob on={isUltra} />
          </button>}
          {onThinkingChange && !fixed && !toggle && (
            <div className={`cm-effort${effortCls}`} data-effort={isUltra ? 'ultra' : effLevel}>
              <div className="cm-effort-head">
                <span>{t('pill.rowEffort')}</span>
                <span key={isUltra ? 'ultra' : effLevel} className="cm-effort-value">{effortText}{effectiveText}</span>
              </div>
              {adjustment && <div className="cm-fast-note">{adjustment}</div>}
              {current?.thinkingMode === 'prefix' && <div className="cm-fast-note">{t('pill.promptNote')}</div>}
              {!choices.known && <div className="cm-fast-note">{t('pill.unknownEffort')}</div>}
              {(levels.length > 1 || allowUltra) && <>
              <div className="cm-effort-ends"><span>{levelText(levels[0])}</span><span>{allowUltra ? t('pill.ultra') : levelText(levels[levels.length - 1])}</span></div>
              <div className="cm-effort-slider-wrap">
                <span className="cm-effort-track" aria-hidden="true">
                  <span className="cm-effort-range" style={{ width: effortPct }} />
                  {isMax && !isUltra && (
                    <span className="cm-effort-sparkles">
                      {Array.from({ length: 10 }, (_, i) => <i key={i} />)}
                    </span>
                  )}
                  {isUltra && (
                    <span className="cm-effort-streaks">
                      {Array.from({ length: 4 }, (_, i) => <i key={i} />)}
                    </span>
                  )}
                  <span className="cm-effort-ticks">
                    {levels.map((lv, i) => (
                      <i
                        key={lv}
                        className={i <= effortIndex ? 'is-on' : ''}
                        style={{ left: `${(i / lastStop) * 100}%` }}
                      />
                    ))}
                    {/* Ultra 格不按模型档位表标「不支持」:它上线就是 max,由引擎照常降档。 */}
                    {allowUltra && <i key="ultra" className={`is-ultra-stop${isUltra ? ' is-on' : ''}`} style={{ left: '100%' }} />}
                  </span>
                </span>
                <span className="cm-effort-thumb" style={{ left: effortThumbLeft }} aria-hidden="true">
                  {burst > 0 && isUltra && <i key={burst} className="cm-effort-burst" onAnimationEnd={() => setBurst(0)} />}
                </span>
                <input
                  className="cm-effort-input"
                  type="range"
                  min={0}
                  max={lastStop}
                  step={1}
                  value={effortIndex}
                  aria-label={t('pill.reasoningStrength')}
                  // Ultra 格念完整说明(含额度提示):title 读屏不可靠,可见说明行另经 aria-describedby 关联
                  aria-valuetext={isUltra ? t('pill.ultraTitle') : adjustment || effortText}
                  aria-describedby={isUltra ? ultraNoteId : undefined}
                  title={isUltra ? t('pill.ultraTitle') : t(thinkingLabelKey(effLevel))}
                  onChange={(e) => {
                    const stop = effortStopAt(Number(e.currentTarget.value), allowUltra, levels)
                    if (allowUltra) onThinkingChange(stop.level, stop.ultra)
                    else onThinkingChange(stop.level)
                  }}
                />
              </div>
              </>}
              {isUltra && <div id={ultraNoteId} className="cm-effort-note">{t('pill.ultraNote')}</div>}
            </div>
          )}

          {footnote && <div className="menu-section cm-foot">{footnote}</div>}
          </div>
          {pane && (pane !== 'context' || ctx) && (
            <div
              ref={(el) => { subRef.current = el; subFix.ref.current = el }}
              className={`cm-sub ${compact ? 'cm-sub--inline' : placement}${capsule && !compact ? ' t2c-pour' : ''}`}
              data-pane={pane}
              style={{ ...subFix.style, '--cm-sub-top': `${subTop}px` } as React.CSSProperties}
            >
              {pane === 'context' && ctx ? (
                <>
                  <button type="button" className={`menu-item${ctx.selected === 'default' ? ' active' : ''}`} onClick={() => pickContext(null)}>
                    <span className="grow">{t('pill.ctxDefault', { n: fmtWindow(ctx.defaultTokens) })}</span>
                    <span className="mi-check">{ctx.selected === 'default' ? '✓' : ''}</span>
                  </button>
                  {ctx.altTokens && (
                    <button type="button" className={`menu-item${ctx.selected === 'alt' ? ' active' : ''}`} onClick={() => pickContext(ctx.altTokens!)}>
                      <span className="grow">{fmtWindow(ctx.altTokens)}</span>
                      <span className="mi-check">{ctx.selected === 'alt' ? '✓' : ''}</span>
                    </button>
                  )}
                  {ctx.maxTokens && (
                    <button type="button" className={`menu-item${ctx.selected === 'max' ? ' active' : ''}`} onClick={() => pickContext(ctx.maxTokens!)}>
                      <span className="grow">{t('pill.ctxMax', { n: fmtWindow(ctx.maxTokens) })}</span>
                      <span className="mi-check">{ctx.selected === 'max' ? '✓' : ''}</span>
                    </button>
                  )}
                  {ctx.maxTokens && <ContextCustomRow ctx={ctx} onPick={pickContext} />}
                  <div className="menu-section cm-foot">
                    {isUltra && modelsResponse?.ultraUncapped && ctx.selected === 'default' && ctx.maxTokens ? <div>{t('pill.ctxUltra', { n: fmtWindow(ctx.maxTokens) })}</div> : null}
                    {t('pill.ctxHint', { n: fmtWindow(ctx.defaultTokens) })}
                  </div>
                </>
              ) : (
                <>
                  {rawPaneGroups.reduce((n, g) => n + g.options.length, 0) >= 8 && <label className="model-picker-search" data-edge-pin><Search size={12} /><input aria-label={t('model.searchPlaceholder')} placeholder={t('model.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} /></label>}
                  {slot && (
                    <button type="button"
                      className={`menu-item${paneValue ? '' : ' active'}`}
                      onClick={() => selectDefault(slot, '')}
                    >
                      <span className="grow">{slotLabel(slot)}</span>
                      <span className="mi-check">{paneValue ? '' : '✓'}</span>
                    </button>
                  )}
                  {paneGroups.map((g, index) => (
                    <React.Fragment key={g.key || g.label}>
                      {g.source && paneGroups[index - 1]?.source !== g.source && <div className="menu-source">{t(g.source === 'forsion' ? 'model.group.forsion' : 'model.group.direct')}</div>}
                      {g.label && <div className="menu-section">{g.label}</div>}
                      {g.options.map((m) => {
                        const locked = isModelTierLocked(m, multiplierCap, trials, trialNow)
                        const trialAt = locked ? null : trialOf(m)
                        const name = displayName(m)
                        const description = trialAt != null ? trialTipText(m, trialAt) : phone ? pickerDescription(m, g.label) : m.description
                        return (
                          <React.Fragment key={m.id}>
                            <button type="button"
                              className={`menu-item model-menu-option${m.id === paneValue ? ' active' : ''}${locked ? ' is-locked' : ''}`}
                              title={description}
                              aria-disabled={locked || undefined}
                              aria-expanded={locked ? lockTip === m.id : undefined}
                              onClick={() => {
                                // 用不了的:不选中,在这一行下面说明(再点一次收起);键盘回车同一条路
                                if (locked) { setLockTip((prev) => prev === m.id ? null : m.id); return }
                                if (pane === 'model') { onSelect(m.id); setPillOpen(false) }
                                else if (slot) selectDefault(slot, m.id)
                              }}
                            >
                              {/* 名字是这一行的主信息:锁住的行把「升级后可用」放到名字下面,别把名字挤成「Claude…」 */}
                              {locked || trialAt != null ? (
                                <span className="grow model-lock-name">
                                  <ModelNameLabel text={name} detail={description} />
                                  {locked
                                    ? <span className="model-lock-note"><Lock size={11} aria-hidden="true" />{lockedNote(m)}</span>
                                    : <span className="model-lock-note model-trial-note"><span className="model-tag" data-color="amber">{t('pill.trialChip')}</span>{trialLine(trialAt!)}</span>}
                                </span>
                              ) : <ModelNameLabel className="grow" text={name} detail={description} />}
                              {m.source && <ModelMetadata model={{ source: m.source, tags: m.tags, multiplier: m.multiplier }} />}
                              <span className="mi-check">{m.id === paneValue ? '✓' : ''}</span>
                            </button>
                            {locked && lockTip === m.id && (
                              <div className="cm-lock-tip" role="note">
                                <div className="menu-section cm-foot">{lockTipText({ name, multiplier: m.multiplier })}</div>
                                {canUpgrade && (
                                  <button type="button" className="menu-item cm-lock-upgrade" onClick={openUpgrade}>
                                    <span className="grow">{t('pill.lockUpgrade')}</span>
                                    <ArrowUpRight size={12} aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            )}
                          </React.Fragment>
                        )
                      })}
                    </React.Fragment>
                  ))}
                  {!paneGroups.length && <div className="menu-section">{t('pill.noModels')}</div>}
                  {/* 模型与服务(11-26):从模型菜单直达设置里加 / 管模型 */}
                  {pane === 'model' && <button type="button" className="menu-item cm-manage-models" onClick={() => { setPillOpen(false); useApp.getState().openSettings('model/m-display') }}>
                    <Settings2 size={13} aria-hidden="true" /><span className="grow">{t('pill.manageModels')}</span>
                  </button>}
                </>
              )}
            </div>
          )}
        </ComposerMenuSurface>
      )}
    </span>
  )
}

/** 菜单行里的开关样子(整行才是按钮):动效主题是水滴时旋钮流过去,同设置里的 SettingsSwitch。 */
function MenuKnob({ on }: { on: boolean }): React.ReactElement {
  const ref = useRef<HTMLSpanElement>(null)
  useKnobFlow(on, ref)
  return <span ref={ref} className={`settings-switch${on ? ' active' : ''}`} aria-hidden="true"><span /></span>
}
