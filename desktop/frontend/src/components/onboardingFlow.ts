/** 首次引导的步骤编排(纯逻辑;单测 onboardingFlow.test.ts)。界面在 OnboardingWizard.tsx 与 onboarding/ 下的各屏。
 */
import { cmpVersion } from '@amadeus-shared/ipc'

/** welcome 只在升级短引导里出现(「已更新到 X」那一屏);桌面完整版先播 intro。
 *  where / perms 是手机 App 的两屏(在哪运行、想让它做哪些事),步骤序在 onboarding/phoneGuide.ts 的 phoneGuidePlan 里定,不走这里的 stepOrder。 */
export type Step = 'intro' | 'plugins' | 'welcome' | 'start' | 'theme' | 'you' | 'team' | 'where' | 'perms'

/**
 * 完整引导的步骤,按宿主能力收缩。
 * - 桌面(本机引擎 + 配置接口):欢迎 → 开始 → 外观 → 关于你 → 可选插件 → 团队。
 * - 网页 / 设备页:只有外观。账号跟着主机走(没有「开始」);human/ 与卜算子的设置都不接受远程写(没有「关于你」「团队」)。
 * - 手机 App 另有自己的步骤序(phoneGuidePlan);没登记手机引导的宿主才落到这里。
 */
export function stepOrder(caps: { host: boolean; desktop?: boolean; market?: boolean }): Step[] {
  if (caps.host && caps.desktop) {
    return caps.market ? ['intro', 'start', 'theme', 'you', 'plugins', 'team'] : ['intro', 'start', 'theme', 'you', 'team']
  }
  return caps.host ? ['start', 'theme', 'you', 'team'] : ['theme']
}

/** 新引导随 2.13.8 发(11-05 用户定):上次看引导时记下的版本早于它(或没有记录)的老用户完整走一遍,之后才按更新内容。 */
export const FULL_GUIDE_BEFORE = '2.13.8'

/**
 * 哪一版起有这一步(老用户在升级短引导里看到它)。以后引导里再加新屏,在这里记上引入它的版本;不记 = 只有完整引导里有。
 * 「关于你」「团队」和新引导同一版出现:看过 2.13.8 及以后引导的人已经走过它们,早于的走完整版 —— 两边必须是同一个版本,
 * 否则在 2.13.8 走完整版的人升到下一版会把这两屏当新增再看一遍。
 */
export const STEP_SINCE: Partial<Record<Step, string>> = { you: FULL_GUIDE_BEFORE, team: FULL_GUIDE_BEFORE }
export const needsFullGuide = (seen: string | null): boolean => !seen || cmpVersion(seen, FULL_GUIDE_BEFORE) < 0

/**
 * 版本更新后的短引导:「更新了什么」一屏 + 上次看引导之后新增的步骤。没有新增就只有那一屏。
 * @param seen 上次走完 / 跳过引导时记下的版本;没有记录按「都没看过」(实际走不到这里:没记录的走完整引导)。
 * @param available 这一步在本机有没有内容可看。
 */
export function updateOrder(full: Step[], seen: string | null, available: (step: Step) => boolean = () => true): Step[] {
  return ['welcome', ...full.filter((step) => {
    const since = STEP_SINCE[step]
    return !!since && available(step) && (!seen || cmpVersion(seen, since) < 0)
  })]
}

/** 「主动程度」三档 → 引擎 INTRO_PROACTIVITY 的键(非常 = 1h、普通 = 2h 缺省、一般 = 3h;界面不显示时间)。 */
export const PROACTIVITY = ['high', 'normal', 'low'] as const
export type Proactivity = typeof PROACTIVITY[number]
export const INTRO_WHEN = ['anytime', 'daytime', 'open'] as const
export const INTRO_FOCUS = ['schedule', 'study', 'projects', 'inbox'] as const
export const FOCUS_TEXT_MAX = 60
