/**
 * 思考档位的**显示名**单源(评审 U-28a):模型药丸、Agent 档案、团队成员调档、项目设置、
 * 设置页 Agent 编辑、群聊临时成员 —— 所有下拉与摘要都走这里,不再有渲染原始值 `medium` 的下拉,
 * 也不再有 'Max' 这类只在一处的特例。词条在 i18n.generated.ts 的 `input.thinkingShort.*`(七档齐全)。
 */
import { useSyncExternalStore } from 'react'
import { THINKING_LEVELS, type ThinkingLevel, type ModelInfo } from '../types'

/** 档位的短名键(Off / Minimal / Light / Medium / High / X-high / Max —— 中文界面也写英文,09-27 用户拍板;
 *  存值 `low` 显示成 Light 是 12-18 定的,存值不变、不迁移)。 */
export const thinkingShortKey = (lv: ThinkingLevel): string => `input.thinkingShort.${lv}`

/** 键盘敲的档位写法 → 存值:低档显示名是 Light(12-18),`/think light` 认成 `low`,其余原样(小写)。存值永远不会是 light。 */
export const thinkingFromTyped = (typed: string): string => {
  const s = typed.trim().toLowerCase()
  return s === 'light' ? 'low' : s
}

/** 档位的短名(已翻译)。 */
export function thinkingLabel(lv: ThinkingLevel, t: (key: string) => string): string {
  return t(thinkingShortKey(lv))
}

type Capability = Pick<ModelInfo, 'thinkingLevels' | 'thinkingAliases' | 'thinkingControl'>

/** Keep the saved preference intact. Match the engine's clamp order before collapsing
 * aliases (e.g. an unavailable Minimal must never fall down to Off). */
export function thinkingChoices(model: Capability | undefined, requested: ThinkingLevel, expanded = false) {
  const supported = THINKING_LEVELS.filter(l => model?.thinkingLevels?.includes(l))
  const known = supported.length > 0
  const available = known ? supported : THINKING_LEVELS
  const on = available.filter(l => l !== 'off')
  const i = THINKING_LEVELS.indexOf(requested)
  const raw = available.includes(requested) ? requested
    : on.filter(l => THINKING_LEVELS.indexOf(l) < i).at(-1) ?? on[0] ?? 'off'
  const canonical = (l: ThinkingLevel) => {
    const target = model?.thinkingAliases?.[l]
    return target && available.includes(target) ? target : l
  }
  const level = canonical(raw)
  const all = available.filter(l => canonical(l) === l)
  const fixed = model?.thinkingControl === 'fixed' || all.length === 1
  const toggle = !fixed && model?.thinkingControl === 'toggle'
  const common = all.filter(l => l !== 'off' && l !== 'minimal')
  const extras: ThinkingLevel[] = fixed || toggle || !common.length ? [] : all.filter(l => l === 'off' || l === 'minimal')
  // Preserve an active hidden selection until the user leaves it.
  const visible = all.filter(l => expanded || !extras.includes(l) || l === level)
  return { known, fixed, toggle, all, level, extras, visible, adjusted: level !== requested && !toggle && !fixed }
}

const event = 'forsion:effort-visibility'
function subscribe(notify: () => void) {
  window.addEventListener(event, notify)
  window.addEventListener('storage', notify)
  return () => {
    window.removeEventListener(event, notify)
    window.removeEventListener('storage', notify)
  }
}

/** One local flag per catalog id. No session or agent writes for a display change. */
export function useExtraLevels(id?: string): [boolean, (value: boolean) => void] {
  const key = 'forsion_effort_extras:' + (id || '')
  const expanded = useSyncExternalStore(subscribe, () => {
    try { return localStorage.getItem(key) === '1' } catch { return false }
  }, () => false)
  return [expanded, value => {
    try { localStorage.setItem(key, value ? '1' : '0') } catch { return }
    window.dispatchEvent(new Event(event))
  }]
}
