/**
 * 模型列表的一份画法(12-18 模型选择器统一,方案 A;从 ModelPill 的「模型」二级面板抽出):
 * 来源标题 → 分组标题 → 行(名字 / 倍率与标签 / 锁或限时开放 / 勾选)。药丸、ModelSelect、资料页都只是外壳,里面放它。
 * 不画 ID;云端模型不出悬停提示,直连的只写服务商(pickerDescription);名字被省略时 ModelNameLabel 自己提示完整名字。
 * 锁住的模型能看见、不能选:点它在这一行下面展开说明和升级按钮(lockTip 由外壳持有,原生菜单那条路也要从外面打开它)。
 */
import React from 'react'
import { ArrowUpRight, Lock } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { formatDateTime, formatMonthDay, formatTime } from '../format/time'
import { isModelTierLocked, trialEndsAt, useModelTierGate } from '../services/modelTierLock'
import { minTierForMultiplier, upgradeTierLabel, useUpgradeTiers } from '../services/upgradeTier'
import { ModelMetadata } from './ModelMetadata'
import { ModelNameLabel } from './ModelNameLabel'
import { pickerDescription } from './modelDisplayName'
import type { ModelInfo } from '../types'

// 锁 / 限时开放的文案 12-18 从 ModelPill 挪来(key 不改):ModelSelect 不 import 药丸也要有
registerMessages({
  // 模型倍率门槛(2026-11-13):当前会员档位用不了的云端模型照常列出,变淡 + 锁,点了就地说明
  'pill.locked': { zh: '升级后可用', en: 'Upgrade to use' },
  'pill.lockTip': { zh: '当前会员档位不能使用 {name}。升级会员或换一个模型。', en: "Your current plan can't use {name}. Upgrade your membership or pick another model." },
  'pill.lockUpgrade': { zh: '升级会员', en: 'Upgrade membership' },
  // 算得出最低够用的档位时(services/upgradeTier,按服务端公开方案的倍率上限算)代替上面两条;算不出回落上面两条
  'pill.lockedTier': { zh: '{tier} 起可用', en: 'Available from {tier}' },
  'pill.lockTipTier': { zh: '当前会员档位不能使用 {name}。升级到 {tier} 或以上即可，也可以换一个模型。', en: "Your current plan can't use {name}. Upgrade to {tier} or higher, or pick another model." },
  // 限时开放(2026-11-15):后台临时开给这一档的高倍率模型,名字下面一行「[限时] 至 11/30」,最后 24 小时「[限时] 今天 23:59」
  'pill.trialChip': { zh: '限时', en: 'Trial' },
  'pill.trialUntil': { zh: '至 {date}', en: 'to {date}' },
  'pill.trialToday': { zh: '今天 {time}', en: 'today {time}' },
  'pill.trialTip': { zh: '限时体验：{datetime} 结束，之后 {tier} 起可用', en: 'Free trial ends {datetime}. After that it needs {tier} or higher.' },
  'pill.trialTipBare': { zh: '限时体验：{datetime} 结束', en: 'Free trial ends {datetime}.' },
})

/** 列表的一组(药丸的 ModelPillGroup 同形)。 */
export interface ModelOptionGroup<O extends ModelOptionLike = ModelOptionLike> { key?: string; label: string; source?: ModelInfo['source']; options: O[] }
export type ModelOptionLike = Pick<ModelInfo, 'id' | 'name' | 'tags' | 'multiplier'> & { description?: string; provider?: string; source?: ModelInfo['source'] }
type TierModel = { id?: string; multiplier?: number | null; source?: string } | null | undefined

/** 倍率门槛 + 限时开放的判定与文案(药丸的网页面板、原生菜单、ModelSelect 共用一份)。 */
export function useModelLockText() {
  const { t, locale } = useI18n()
  // cap 读不到(没登录 / 老扩展 / 读失败)= null,一个都不锁。限时开放中的(trials)不锁,到点 now 往后跳、锁翻回来
  const { cap, trials, now } = useModelTierGate()
  // 锁住的模型要升到哪一档:有上限(可能有锁)才去拉方案;算不出回落「升级后可用」
  const upgradeTiers = useUpgradeTiers(cap != null)
  const minTier = (m: { multiplier?: number | null } | null | undefined): string | null => {
    const tier = minTierForMultiplier(upgradeTiers, m?.multiplier)
    return tier ? upgradeTierLabel(tier, locale) : null
  }
  return {
    cap, trials, now,
    isLocked: (m: TierModel): boolean => isModelTierLocked(m as Parameters<typeof isModelTierLocked>[0], cap, trials, now),
    /** 限时开放真解锁了这个模型 → 到期毫秒(列表第二行、原生菜单说明段、悬停提示用) */
    trialOf: (m: TierModel): number | null => trialEndsAt(m, cap, trials, now),
    trialLine: (at: number): string => (at - now < 86_400_000 && new Date(at).toDateString() === new Date(now).toDateString()
      ? t('pill.trialToday', { time: formatTime(at) })
      : t('pill.trialUntil', { date: formatMonthDay(at) })), // 那一列只有 ~88px:数字短日期,中英同形
    lockedNote: (m: { multiplier?: number | null } | null | undefined): string => {
      const tier = minTier(m)
      return tier ? t('pill.lockedTier', { tier }) : t('pill.locked')
    },
    lockTipText: (m: { name: string; multiplier?: number | null }): string => {
      const tier = minTier(m)
      return tier ? t('pill.lockTipTier', { name: m.name, tier }) : t('pill.lockTip', { name: m.name })
    },
    trialTipText: (m: { multiplier?: number | null }, at: number): string => {
      const tier = minTier(m), datetime = formatDateTime(at, { locale })
      return tier ? t('pill.trialTip', { datetime, tier }) : t('pill.trialTipBare', { datetime })
    },
  }
}
export type ModelLockText = ReturnType<typeof useModelLockText>

/** 能不能弹会员中心的升级页(手机壳 / 老扩展没有)。 */
export const canOpenUpgrade = (): boolean => typeof window !== 'undefined' && !!window.tangu?.openPayCenter

export function ModelOptionList<O extends ModelOptionLike>({ groups, value, nameOf, lock, lockTip, onLockTip, onPick, onUpgrade, tagFor, checkMark = '✓' }: {
  /** 已按偏好分组、已按搜索词筛过的组。 */
  groups: ModelOptionGroup<O>[]
  value: string
  /** 起名函数(modelNamer):编号按筛选前的目录算,所以从外壳传进来。 */
  nameOf: (m: O) => string
  lock: ModelLockText
  /** 哪一行下面展开着锁的说明。 */
  lockTip: string | null
  onLockTip: (id: string | null) => void
  onPick: (id: string) => void
  /** 说明下面的「升级会员」;不给就不画按钮。 */
  onUpgrade?: () => void
  /** 名字后面的小标签(ModelSelect 的 tagFor:后台额度计入的那个模型)。 */
  tagFor?: (id: string) => React.ReactNode
  checkMark?: React.ReactNode
}): React.ReactElement {
  const { t } = useI18n()
  return <>
    {groups.map((g, index) => (
      <React.Fragment key={g.key || g.label}>
        {g.source && groups[index - 1]?.source !== g.source && <div className="menu-source">{t(g.source === 'forsion' ? 'model.group.forsion' : 'model.group.direct')}</div>}
        {g.label && <div className="menu-section">{g.label}</div>}
        {g.options.map((m) => {
          const locked = lock.isLocked(m)
          const trialAt = locked ? null : lock.trialOf(m)
          const name = nameOf(m)
          const description = trialAt != null ? lock.trialTipText(m, trialAt) : pickerDescription(m, g.label)
          return (
            <React.Fragment key={m.id}>
              <button type="button"
                className={`menu-item model-menu-option${m.id === value ? ' active' : ''}${locked ? ' is-locked' : ''}`}
                title={description}
                aria-current={m.id === value ? 'true' : undefined}
                aria-disabled={locked || undefined}
                aria-expanded={locked ? lockTip === m.id : undefined}
                onClick={() => {
                  // 用不了的:不选中,在这一行下面说明(再点一次收起);键盘回车同一条路
                  if (locked) { onLockTip(lockTip === m.id ? null : m.id); return }
                  onPick(m.id)
                }}
              >
                {/* 名字是这一行的主信息:锁住的行把「升级后可用」放到名字下面,别把名字挤成「Claude…」 */}
                {locked || trialAt != null ? (
                  <span className="grow model-lock-name">
                    <ModelNameLabel text={name} detail={description} />
                    {locked
                      ? <span className="model-lock-note"><Lock size={11} aria-hidden="true" />{lock.lockedNote(m)}</span>
                      : <span className="model-lock-note model-trial-note"><span className="model-tag" data-color="amber">{t('pill.trialChip')}</span>{lock.trialLine(trialAt!)}</span>}
                  </span>
                ) : <ModelNameLabel className="grow" text={name} detail={description} />}
                {m.source && <ModelMetadata model={{ source: m.source, tags: m.tags, multiplier: m.multiplier }} />}
                {tagFor?.(m.id)}
                <span className="mi-check">{m.id === value ? checkMark : ''}</span>
              </button>
              {locked && lockTip === m.id && (
                <div className="cm-lock-tip" role="note">
                  <div className="menu-section cm-foot">{lock.lockTipText({ name, multiplier: m.multiplier })}</div>
                  {onUpgrade && (
                    <button type="button" className="menu-item cm-lock-upgrade" onClick={onUpgrade}>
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
  </>
}
