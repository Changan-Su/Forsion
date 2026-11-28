/**
 * 输入框 `/` 技能选择器的清单:全局清单再叠上当前项目的技能(11-28)。
 *
 * 引擎 GET /agent/skills?sessionId= | ?projectPath= 回「全局 + 那个项目的 .claude/skills / .agents/skills / .tangu/skills」,
 * 与 run 里看到的同一份(目录只认本人会话行上的,见 tangu-agent services/projectSkillScope.ts)。
 *
 * ⚠️这份清单**单独存、按「目标 key + 会话 / 项目」认**,不写回 appStore.skillsList、不 rememberCatalog:
 *   skillsList 是焦点目标的全局目录,ProfileCard 拿它存 Agent 的技能白名单 —— 项目技能混进去会被存进别的 Agent,
 *   换项目时也会经缓存串到别的项目。晚到的响应只落在发出它的那个 key 上,换了会话就丢掉。
 * 还没拉到(或拉失败)时用全局清单兜底,所以最坏情况就是今天的样子。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SkillInfo } from '../../types'
import { listSkills, type SkillListScope } from '../../services/backendService'
import type { EngineTarget } from '../../services/engine/targets'

/** null = 这里没有项目可叠(云端 / 不在项目中 / 还没选项目),直接用全局清单。 */
export function scopedSkillsKey(target: Pick<EngineTarget, 'key'> | null, scope: SkillListScope | null): string | null {
  if (!target || !scope) return null
  // 会话搬家 / 重新指向后 id 不变、目录变了:目录也进 key,才会重拉(请求里只发 sessionId,目录由引擎从会话行取)
  if (scope.sessionId) return `${target.key}|s:${scope.sessionId}${scope.projectPath ? `|p:${scope.projectPath}` : ''}`
  if (scope.projectPath) return `${target.key}|p:${scope.projectPath}`
  return null
}

/** 拿到的那份只给发出它的 key 用;别的 key(换了会话 / 项目 / 目标)一律回全局清单。 */
export function pickScopedSkills(got: { key: string; skills: SkillInfo[] } | null, key: string | null, fallback: SkillInfo[] | null): SkillInfo[] | null {
  return key && got && got.key === key ? got.skills : fallback
}

/** 钉选芯片的项目作用域 = 项目目录。null = 没有项目(云端 / 不选项目)。
 *  不带引擎目标:启动时焦点会先是本机、再恢复成远端那台,带上它会在这一瞬把芯片误清(同一路径在两台机器上是两个项目的情况少见,不为它冒误删的险)。 */
export function skillPinScope(projectPath: string | null | undefined): string | null {
  return projectPath || null
}

/** 钉选时:项目技能记下当时的作用域;全局技能原样(不带 pinScope,换项目也不动)。 */
export function pinWithScope(skill: SkillInfo, scope: string | null | undefined): SkillInfo {
  const { pinScope: _old, ...rest } = skill
  return skill.project && scope ? { ...rest, pinScope: scope } : rest
}

/** 作用域变了:清掉钉在别的项目上的芯片(否则发出去后,新项目里没有同 id 技能时这次点名会被引擎悄悄丢掉)。
 *  scope === undefined = 还不知道(会话没加载出来)→ 一枚都不动;只看芯片自己记的作用域,不看清单,清单没拉回 / 拉失败不会误删。
 *  没东西可清时原样返回同一个数组(调用方据此不写草稿)。 */
export function prunePinsForScope(pins: SkillInfo[], scope: string | null | undefined): SkillInfo[] {
  if (scope === undefined) return pins
  const kept = pins.filter((p) => !p.pinScope || p.pinScope === scope)
  return kept.length === pins.length ? pins : kept
}

/** 只为了不在刚打开 `/` 时连发:同一个 key 两次拉取至少隔这么久(切会话 / 全局清单变了不受限)。 */
const REFRESH_GAP_MS = 2_000

export function useScopedSkills(target: EngineTarget | null, scope: SkillListScope | null, fallback: SkillInfo[] | null): { skills: SkillInfo[] | null; refresh: () => void } {
  const key = scopedSkillsKey(target, scope)
  const [got, setGot] = useState<{ key: string; skills: SkillInfo[] } | null>(null)
  const live = useRef({ key, target, scope, lastAt: 0, lastKey: null as string | null, seq: 0 })
  live.current.key = key
  live.current.target = target
  live.current.scope = scope

  const load = useCallback((force: boolean) => {
    const { key: k, target: t, scope: sc } = live.current
    if (!k || !t || !sc) return
    const now = Date.now()
    if (!force && live.current.lastKey === k && now - live.current.lastAt < REFRESH_GAP_MS) return
    live.current.lastKey = k
    live.current.lastAt = now
    const seq = ++live.current.seq
    void listSkills(t, undefined, sc)
      // 只认最后发出的那次:A → B → A 时第一次 A 的慢响应不能盖掉第二次的
      .then((skills) => { if (live.current.seq === seq && live.current.key === k) setGot({ key: k, skills }) })
      .catch(() => { /* 拉不到就用全局清单 */ })
  }, [])

  // 换会话 / 换项目 / 全局清单刷新了(装了新技能、市场关闭…)→ 重拉
  useEffect(() => { load(true) }, [key, fallback, load])
  // 回到窗口时重拉:在编辑器里新建 / 改了 SKILL.md 再切回来,不用重开会话
  useEffect(() => {
    if (!key) return
    const onFocus = () => load(false)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [key, load])

  return { skills: pickScopedSkills(got, key, fallback), refresh: useCallback(() => load(false), [load]) }
}
