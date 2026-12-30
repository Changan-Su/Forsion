import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { Markdown } from '../components/Markdown'
import type { ModelInfo, ThinkingLevel } from '../../../../tangu-agent/src/contracts/clientTypes'
import { THINKING_LEVELS } from '../../../../tangu-agent/src/contracts/clientTypes'
import { DEFAULT_APPROVAL, DEFAULT_THINKING } from '../../../../tangu-agent/src/contracts/sessionDefaults'
import { thinkingLabel } from '../components/thinkingLabel'
import { APPROVAL_MODE_ORDER, MODE_KEY } from '../approvalReason'
import { useApp } from '../stores/appStore'
import { ModelSelect, useFocusCatalogStatus, type NameableModel } from '../components/ModelSelect'
import { zoomOf, reducedMotion } from '@lcl/engine'
import type { SelectOption as ProfileSelectOption } from '../components/SelectField'
import './agentProfileMessages'
import './profileControls.css'

/** 标签条(`.agent-section-nav`)选中底的滑动:选中底画在选中格自己的 ::before 上(标签按字数分宽),
 *  换选中时从上一格的矩形滑过来(FLIP,WAAPI 动伪元素)。第一次渲染、上一格已不在、减弱动效时直接切。返回值挂到 nav 的 ref 上。 */
export function useSectionNavSlide<T extends HTMLElement = HTMLElement>(selected: string) {
  const ref = useRef<T>(null)
  const prev = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const cur = ref.current?.querySelector<HTMLElement>(':scope > .selected') ?? null
    const old = prev.current
    prev.current = cur
    if (!cur || !old || old === cur || !old.isConnected || reducedMotion()) return
    // 矩形是视口 px(含界面缩放),动画写的是元素自己的 CSS px:按累计 zoom 换算,否则 120% 下会冲过头再一跳
    const z = zoomOf(cur), from = old.getBoundingClientRect(), to = cur.getBoundingClientRect()
    if (!to.width) return
    cur.animate([{ transform: `translate(${(from.left - to.left) / z}px, ${(from.top - to.top) / z}px)`, width: `${from.width / z}px`, height: `${from.height / z}px` },
      { transform: 'none', width: `${to.width / z}px`, height: `${to.height / z}px` }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)', pseudoElement: '::before' })
  }, [selected])
  return ref
}

/**
 * 资料页(Agent 概览 / 本会话 / Super Agent、团队临时成员、项目设置)的模型字段:12-18 起是 ModelSelect 的薄包装(模型选择器统一,方案 A)。
 * 列表和输入框药丸同一套规则 —— 不画 ID、遵守「模型选择」偏好、按来源和分组排、锁住的能看不能选;能填目录外的自定义 ID。
 * 触发器仍是 .profile-model-trigger(和思考档位 / 审批模式同一种字段外观),菜单贴着按钮弹出(不再就地展开)。
 * `followModelId`:留空时实际用的模型,写成「跟随默认 · 模型名」;缺省取决于场合(会话)时不传,只写「跟随默认设置」。
 * `defaultLabel`:留空那一项另有说法时用(团队临时成员 = 跟随会话模型,和群聊设置里的临时 Agent 同一句)。
 * 调用方都读焦点目录(appStore.modelsResp),目录状态从那里取;`namingCatalog` 见 ModelSelect(models 筛过时传筛之前的)。
 */
export function ProfileModelField({ models, value, onChange, label, disabled, field, followModelId, defaultLabel, namingCatalog, tagFor, autoOpen, onOpen }: {
  models: ModelInfo[]; value: string; onChange: (id: string) => void; label: string; disabled?: boolean; field?: string; followModelId?: string | null
  defaultLabel?: string; namingCatalog?: readonly NameableModel[]; tagFor?: (id: string) => ReactNode; autoOpen?: boolean; onOpen?: () => void
}) {
  const { t } = useI18n()
  const id = useId()
  const catalogStatus = useFocusCatalogStatus()
  return <div className="profile-model-field agent-field" data-profile-field={field}>
    <span id={`${id}-label`}>{label}</span>
    <ModelSelect models={models} value={value} onChange={onChange} disabled={disabled} labelId={`${id}-label`} allowCustomId
      buttonClassName="profile-model-trigger" cloudDefaultId={followModelId || undefined}
      defaultLabel={defaultLabel ?? (followModelId ? t('agentProfile.followDefault') : t('agentProfile.default'))} catalogStatus={catalogStatus} namingCatalog={namingCatalog}
      tagFor={tagFor} autoOpen={autoOpen} onOpen={onOpen}
      footer={{ label: t('msel.manage'), onClick: () => useApp.getState().openSettings('model/m-display') }} />
  </div>
}

// 普通下拉 10-26 起是公共组件(第七轮 7.21);这里留旧名给 Agent / 团队资料与测试。
export { SelectField as ProfileSelectField, type SelectOption as ProfileSelectOption } from '../components/SelectField'

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** 「跟随默认」那一项:知道现在的缺省是哪一档就写进括号(「跟随默认（Medium）」),不知道就只写「跟随默认设置」。 */
export const followDefaultLabel = (t: Translate, current?: string): string =>
  current ? t('agentProfile.defaultWith', { value: current }) : t('agentProfile.default')

/** 思考档位的选项。缺省档 = 引擎的会话缺省(sessionDefaults.DEFAULT_THINKING,agentLoop 同值)。
 *  `knownDefault: false`:缺省取决于所在的场合(团队临时成员跟着团队 / 会话的档),括号不写,只写「跟随默认设置」。 */
export function thinkingOptions(t: Translate, opts: { knownDefault?: boolean } = {}): ProfileSelectOption[] {
  return [{ value: '', label: followDefaultLabel(t, opts.knownDefault === false ? undefined : thinkingLabel(DEFAULT_THINKING as ThinkingLevel, t)) },
    ...THINKING_LEVELS.map((lv) => ({ value: lv, label: thinkingLabel(lv, t) }))]
}

/** 审批模式的选项:名字用输入框模式菜单那一套(approvalReason.MODE_KEY 单源)。缺省档 = 本机会话的起步档
 *  (sessionDefaults.DEFAULT_APPROVAL「替我批准」;Agent 定义只作用于本机会话,云沙箱会话不读这一项)。 */
export function approvalOptions(t: Translate, opts: { knownDefault?: boolean } = {}): ProfileSelectOption[] {
  return [{ value: '', label: followDefaultLabel(t, opts.knownDefault === false ? undefined : t(MODE_KEY[DEFAULT_APPROVAL])) },
    ...APPROVAL_MODE_ORDER.map((mode) => ({ value: mode, label: t(MODE_KEY[mode]) }))]
}

export function ProfileTextEditor({ label, value, onChange, rows = 8, maxLength, hint, placeholder, readOnly, required }: {
  label: string; value: string; onChange: (value: string) => void; readOnly?: boolean; rows?: number; maxLength?: number; hint?: string; placeholder?: string
  /** 标题旁写「必填」(创建页的工作指令);不进 label 文字,按 label 找字段的照旧 */
  required?: boolean
}) {
  const { t } = useI18n()
  const [preview, setPreview] = useState(false)
  const id = useId()
  return <div className="profile-text-editor">
    <div className="profile-editor-heading"><span className="profile-editor-label"><label htmlFor={id}>{label}</label>{required && <small className="profile-editor-required">{t('agentProfile.required')}</small>}</span><button type="button" className="profile-text-action" aria-pressed={preview} onClick={() => setPreview(!preview)}>{t(preview ? 'agentProfile.edit' : 'agentProfile.preview')}</button></div>
    {preview ? <div className="md-body profile-text-preview" role="region" aria-label={label}>{value ? <Markdown content={value} /> : <p className="agent-profile-muted">{t('agentProfile.emptyText')}</p>}</div> : <textarea readOnly={readOnly} id={id} value={value} onChange={(e) => onChange(e.target.value)} rows={rows} maxLength={maxLength} placeholder={placeholder} required={required} aria-required={required || undefined} />}
    <small className="profile-editor-hint">{hint}<span>{t('agentProfile.characters', { count: value.length })}</span></small>
  </div>
}

export function ProfileGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <section className="profile-config-group"><h2>{title}</h2>{hint && <p className="agent-profile-muted">{hint}</p>}<div className="agent-config-fields">{children}</div></section>
}
