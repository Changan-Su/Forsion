/**
 * 字段形状的模型选择器:一行显示当前值,点开 = 贴着按钮弹出的菜单(followAnchor:先往下、放不下往上)。
 * 菜单里的模型列表就是 ModelOptionList(12-18 模型选择器统一,方案 A):和输入框药丸同一套名字 / 倍率 / 锁 / 限时开放 / 偏好分组。
 *
 * 适用形状:「一个槽 + 可留空跟随默认」—— 辅助 LLM / 图像识别 / 生图模型、Agent 资料页的模型(ProfileModelField 包它)都是这个形状。
 * 之前它们各自把全部模型平铺成一排按钮,模型一多整页就被撑爆(2026-08-03 用户反馈)。
 * 不画 ID:云端模型的 ID 是 `pr-` 哈希;ID 只在用户自己填的自定义 ID(allowCustomId)里原样显示,带「自定义 ID」小签。
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronRight, Search } from 'lucide-react'
import { followAnchor, zoomOf } from '@lcl/engine'
import { isPickerModelVisible, useModelPickerPreferences } from '../modelPickerPreferences'
import { groupModelsByProvider } from './ModelGroupList'
import { canOpenUpgrade, ModelOptionList, useModelLockText, type ModelOptionGroup } from './ModelOptionList'
import { isOpaqueModelId, modelNameById, modelNamer } from './modelDisplayName'
import { registerMessages, useI18n } from '../i18n'
import { isCoarsePointer } from '../touch'
import type { ModelInfo } from '../types'
import '../views/agentProfileMessages' // 自定义 ID 那几条文案(searchModels / useModelId / customModelId)沿用资料页的 key

registerMessages({
  'msel.follow': { zh: '跟随云端默认', en: 'Follow cloud default' },
  'msel.none': { zh: '未选择', en: 'Not selected' },
  'msel.manage': { zh: '在模型库管理…', en: 'Manage in model library…' },
})

/** 选项多到这个数才给搜索框(少量选项时搜索框只是噪音);能填自定义 ID 的字段始终有。 */
const SEARCH_THRESHOLD = 12
const MENU_MIN = 320 // 菜单最窄(px);比控件窄时按这个,名字和「后台额度」这类标签放得下

/** 菜单里的方向键 / Home / End(落在搜索框里时 Home / End 留给输入框,↓ 从搜索框进到第一项)。 */
function moveMenuFocus(e: KeyboardEvent<HTMLDivElement>): void {
  if (e.nativeEvent.isComposing || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  const inInput = e.target instanceof HTMLInputElement
  if (inInput && (e.key === 'Home' || e.key === 'End')) return
  e.preventDefault(); e.stopPropagation()
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button.menu-item:not(:disabled)'))
  if (!items.length) return
  const current = inInput ? -1 : items.indexOf(e.target as HTMLButtonElement)
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
    : current < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1)
    : (current + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
  items[next]?.focus()
}

export function ModelSelect({ models, value, onChange, icon, cloudDefaultId, disabled, defaultLabel, off, ariaLabel, labelId, chip, footer, tagFor, extra, allowCustomId, buttonClassName = 'model-select-btn' }: {
  models: ModelInfo[]
  /** 空串 = 未选择(跟随默认槽)。 */
  value: string
  onChange: (id: string) => void
  icon?: React.ReactNode
  /** 空选实际落到的模型(admin 的 app 级默认槽、资料页「跟随默认」的那一个);有值时空选显示成「跟随… · 某模型」。 */
  cloudDefaultId?: string | null
  disabled?: boolean
  defaultLabel?: string
  /** A separate explicit off state when the empty ID means inherit. */
  off?: { active: boolean; label: string; select: () => void }
  ariaLabel?: string
  /** 外面已有一个可见标签(资料页的字段名):按钮的可访问名 = 标签 + 当前值。 */
  labelId?: string
  /** 按钮里名字后面的小标签(设置 → 默认模型用它标来源:云端 / 自带 key / 订阅 / 本机)。 */
  chip?: React.ReactNode
  /** 菜单最底下一行(如「在模型库管理…」),点了先收菜单再调。 */
  footer?: { label: string; onClick: () => void }
  /** 菜单里某一项名字后面的小标签(如后台额度计入的那个模型);id '' = 最上面「跟随 / 不选」那一项,由调用方判它实际落到哪个模型。
   *  只进菜单,不进按钮(按钮里会把模型名挤成省略号)。 */
  tagFor?: (id: string) => React.ReactNode
  /** 模型之外的一节(如插件登记的翻译服务,2026-11-24):排在模型后面、footer 前面;选它照样走 onChange(id)。 */
  extra?: { title: string; items: Array<{ id: string; name: string }> }
  /** 能填目录外的模型 ID(资料页、团队临时成员、项目):搜索框常驻,搜不到时底部「使用模型 ID：xxx」,当前值是自定义 ID 时按钮带小签。 */
  allowCustomId?: boolean
  /** 按钮的外观类(资料页用和思考档位 / 审批模式同一种字段触发器 .profile-model-trigger)。 */
  buttonClassName?: string
}) {
  const { t } = useI18n()
  const prefs = useModelPickerPreferences()
  const lock = useModelLockText()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [lockTip, setLockTip] = useState<string | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const valueId = useId()
  /** 键盘(↑ / ↓)打开的:焦点直接进菜单,触屏接实体键盘时搜索框不自动聚焦也能接着 ↑↓(Codex 评审) */
  const byKey = useRef(false)

  // 菜单 portal 到 body、贴着按钮由 followAnchor 落位:先往下开,下方放不下翻到上方,两侧都放不下就封顶在空间大的一侧滚
  // (设置页正文 .settings-body 是滚动容器,absolute 的菜单会被它裁掉半截)。量的是菜单真实高度,
  // 搜索筛选后变矮 / 窗口缩放 / 端级 zoom / 滚动都重落。portal 是因为 fixed 留在原处会被带 backdrop-filter / transform
  // 的祖先(玻璃主题的面板)当成包含块,坐标整体错位;点外面关的判定因此同时认按钮这边和菜单。
  useLayoutEffect(() => {
    const menu = menuRef.current, wrap = wrapRef.current
    if (!open || !menu || !btnRef.current || !wrap) return
    // 至少 MENU_MIN 宽(控件窄时模型名折行,标签更挤),不超过窗口;落位交给 followAnchor(放不下会往左收)
    const z = zoomOf(menu)
    menu.style.width = `${Math.min(Math.max(wrap.getBoundingClientRect().width / z, MENU_MIN), window.innerWidth / z - 16)}px`
    return followAnchor(menu, btnRef.current, { gap: 6 })
  }, [open])

  useEffect(() => {
    if (!open) { setQuery(''); setLockTip(null); byKey.current = false; return }
    // 没有搜索框、或键盘打开而搜索框没自动聚焦(触屏)时:焦点落到当前项,接着能 ↑↓
    const menu = menuRef.current
    const input = menu?.querySelector('input')
    if (menu && (!input || (byKey.current && document.activeElement !== input))) (menu.querySelector<HTMLButtonElement>('.menu-item[aria-current="true"]') ?? menu.querySelector<HTMLButtonElement>('.menu-item'))?.focus()
    const onDown = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node) && !menuRef.current?.contains(e.target as Node)) setOpen(false) }
    // Esc 收起时焦点还给按钮:菜单(含搜索框)一卸掉焦点就落到 body,首启引导里这时按回车会直接「开始使用」(Codex 评审)。
    // 只管焦点在这个菜单 / 按钮上的 Esc(焦点已经去了别的控件就不抢);输入法组字时的 Esc 留给输入法
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      const at = document.activeElement
      if (at && at !== document.body && at !== btnRef.current && !menuRef.current?.contains(at)) return // 点了菜单里的标题焦点会落到 body,也算这个菜单的
      e.stopPropagation(); setOpen(false); btnRef.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    // 捕获阶段 + 拦下:Esc 只收这个菜单,不连带关掉外面的面板 / 设置窗(资料页旧选择器同样拦着)
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open])
  useEffect(() => { if (disabled) { if (menuRef.current?.contains(document.activeElement)) btnRef.current?.focus(); setOpen(false) } }, [disabled])

  const nameOfModel = modelNamer(models, t)
  const nameOf = (id: string): string => extra?.items.find((x) => x.id === id && !models.some((m) => m.id === id))?.name || modelNameById(id, models, t, nameOfModel)
  const known = value ? models.find((m) => m.id === value) : undefined
  const isExtra = !!value && !known && !!extra?.items.some((x) => x.id === value)
  // 目录外的当前值(目录读到了才判,没到时别误标):pr- 哈希 = 已下架,其他 = 自定义 ID
  const missing = !!value && !known && !isExtra && models.length > 0
  const retired = missing && isOpaqueModelId(value)
  const custom = missing && !retired
  const followName = cloudDefaultId ? nameOf(cloudDefaultId) : ''
  const followLabel = cloudDefaultId ? `${defaultLabel || t('msel.follow')} · ${followName}` : defaultLabel || t('msel.none')
  const valueText = off?.active ? off.label : value ? nameOf(value) : followLabel
  // 按钮里的跟随态:灰字前缀 + 实际调到的模型名(菜单里那一项仍写全「跟随… · X」)
  const label = off?.active ? off.label : value ? valueText : cloudDefaultId
    ? <><span className="model-select-follow">{defaultLabel || t('msel.follow')} ·</span> {followName}</>
    : <span className="model-select-follow">{followLabel}</span>

  const q = query.trim().toLowerCase()
  const visible = models.filter((m) => isPickerModelVisible(m, prefs))
  const matches = (m: ModelInfo): boolean => !q || `${nameOfModel(m)} ${m.name} ${m.id} ${m.provider} ${m.groupName || ''} ${m.tags?.map((tag) => tag.text).join(' ') || ''}`.toLowerCase().includes(q)
  const groups: ModelOptionGroup<ModelInfo>[] = groupModelsByProvider(models.filter(matches), prefs)
    .map((g) => ({ key: g.key, label: g.provider, source: g.source, options: g.models }))
  // 当前值被「模型选择」偏好隐藏了:按钮照常显示它,菜单最上面补一行,免得选中项不见了。
  // 粘贴了某个隐藏模型的完整 ID 也补出来(能搜 ID 的约定),这样锁照样生效,不会走「使用模型 ID」绕过去(Codex 评审)
  const exact = q ? models.find((m) => m.id.toLowerCase() === q) : undefined
  const pinnedHidden = [known, exact].filter((m, i, a): m is ModelInfo => !!m && a.indexOf(m) === i && !isPickerModelVisible(m, prefs) && (m === exact || matches(m)))
  const showSearch = allowCustomId || visible.length >= SEARCH_THRESHOLD
  const extraItems = extra?.items.filter((x) => !q || x.name.toLowerCase().includes(q)) ?? []
  const nothing = !groups.length && !pinnedHidden.length && !extraItems.length
  // 「使用模型 ID」:目录里已经没有的 pr- 哈希不让重新写进去(那是下架的模型,写了马上又报下架)
  const offerCustom = !!allowCustomId && !!q && nothing && !(models.length > 0 && isOpaqueModelId(query))
  const pick = (id: string): void => { onChange(id); setOpen(false); btnRef.current?.focus() }
  const upgrade = canOpenUpgrade() ? () => { setOpen(false); void window.tangu?.openPayCenter?.({ entry: 'other' }) } : undefined

  return (
    <div ref={wrapRef} className="model-select" data-cmenu>
      <button ref={btnRef} type="button" className={`${buttonClassName}${open ? ' is-open' : ''}${retired ? ' is-retired' : ''}`} title={typeof valueText === 'string' ? valueText : undefined}
        aria-label={labelId ? undefined : ariaLabel} aria-labelledby={labelId ? `${labelId} ${valueId}` : undefined}
        aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); byKey.current = true; setOpen(true) } }}>
        {icon}
        <span className="grow" id={valueId}>{label}{custom && allowCustomId && <small className="profile-model-custom">{t('agentProfile.customModelId')}</small>}</span>
        {chip}
        <ChevronDown size={12} />
      </button>
      {open && createPortal(
        <div ref={menuRef} className="composer-menu composer-menu--anchored model-select-menu" data-cmenu onKeyDown={moveMenuFocus}
          onBlur={(e) => { const to = e.relatedTarget as Node | null; if (to && !menuRef.current?.contains(to) && !wrapRef.current?.contains(to)) setOpen(false) }}>
          {showSearch && (
            <label className="model-picker-search">
              <Search size={12} />
              {/* 触屏不自动聚焦:软键盘会把浮层挤走,点条目那一下就落空(见 ../touch.ts)。 */}
              <input autoFocus={!isCoarsePointer()} value={query}
                placeholder={allowCustomId ? t('agentProfile.searchModels') : t('model.searchPlaceholder')}
                aria-label={allowCustomId ? t('agentProfile.searchModels') : t('model.searchPlaceholder')}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && offerCustom) { e.preventDefault(); pick(query.trim()) } }} />
            </label>
          )}
          {retired && <div className="menu-section cm-foot model-select-retired" role="note">{t('model.retiredHint')}</div>}
          {/* 当前值区(菜单最上面):自定义 ID 原样补一行打勾(就是用户自己写的);被偏好隐藏的当前项 / 按完整 ID 搜到的隐藏模型也补在这里 */}
          {custom && allowCustomId && <button type="button" className="menu-item active" aria-current="true" onClick={() => pick(value)}>
            <span className="grow">{value}</span>
            <small className="profile-model-custom">{t('agentProfile.customModelId')}</small>
            <span className="mi-check"><Check size={12} /></span>
          </button>}
          {pinnedHidden.length > 0 && <ModelOptionList groups={[{ key: 'pinned', label: '', options: pinnedHidden }]} value={value} nameOf={nameOfModel}
            lock={lock} lockTip={lockTip} onLockTip={setLockTip} onPick={pick} onUpgrade={upgrade} tagFor={tagFor} checkMark={<Check size={12} />} />}
          {/* 留空 = 回到跟随默认;没有这一项就只能选、不能撤销。 */}
          <button type="button" className={`menu-item${value || off?.active ? '' : ' active'}`} aria-current={value || off?.active ? undefined : 'true'} onClick={() => pick('')}>
            <span className="grow">{followLabel}</span>
            {tagFor?.('')}
            <span className="mi-check">{value || off?.active ? '' : <Check size={12} />}</span>
          </button>
          {off && <button type="button" className={`menu-item${off.active ? ' active' : ''}`} aria-current={off.active || undefined}
            onClick={() => { off.select(); setOpen(false); btnRef.current?.focus() }}>
            <span className="grow">{off.label}</span>
            <span className="mi-check">{off.active && <Check size={12} />}</span>
          </button>}
          <ModelOptionList groups={groups} value={value} nameOf={nameOfModel} lock={lock} lockTip={lockTip} onLockTip={setLockTip}
            onPick={pick} onUpgrade={upgrade} tagFor={tagFor} checkMark={<Check size={12} />} />
          {nothing && <div className="menu-section">{q ? t('agentProfile.noResults') : t('model.empty')}</div>}
          {offerCustom && (
            <button type="button" className="menu-item" onClick={() => pick(query.trim())}><span className="grow">{t('agentProfile.useModelId', { id: query.trim() })}</span></button>
          )}
          {extraItems.length > 0 && (
            <div>
              <div className="menu-source">{extra!.title}</div>
              {extraItems.map((x) => (
                <button type="button" key={`extra-${x.id}`} className={`menu-item${x.id === value ? ' active' : ''}`} aria-current={x.id === value ? 'true' : undefined} onClick={() => pick(x.id)}>
                  <span className="grow">{x.name}</span>
                  <span className="mi-check">{x.id === value ? <Check size={12} /> : ''}</span>
                </button>
              ))}
            </div>
          )}
          {footer && <div className="model-select-footer">
            <button type="button" className="menu-item" onClick={() => { setOpen(false); footer.onClick() }}><span className="grow">{footer.label}</span><ChevronRight size={12} /></button>
          </div>}
        </div>,
        // 从弹窗里开(群聊设置这类自带遮罩的,遮罩层级高过 --z-menu):挂进那个弹窗标的 [data-menu-host],「从谁里面开就盖在谁上」(base.css 层级表);
        // 挂点自己不能带 transform / backdrop-filter,否则 fixed 的菜单坐标会错位
        wrapRef.current?.closest<HTMLElement>('[data-menu-host]') ?? document.body,
      )}
    </div>
  )
}
