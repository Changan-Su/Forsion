/** 「跳过这个版本」的记录与按它定的显示条件。单独一个叶子模块:WhatsNewDialog → UpdateFooter → UpdateActions 都要读,放哪个组件里都会绕成环。 */
import type { UpdaterStatusInfo } from '../types'

export const SKIP_KEY = 'forsion_update_skipped_version'

/**
 * 已下好、等重启时卡片上要不要提示「有更新的版本」(主进程给的 newerManual = 只提示、不自动换的那一版):
 * 正在准备安装(mac 取包验签)时不提示;用户跳过了这一版不提示;读不出跳过记录也不提示(读失败 ≠ 没跳过)。
 * 返回要提示的版本号,不提示 = null。
 */
export function newerOfferFor(st: UpdaterStatusInfo): string | null {
  const version = st.phase === 'downloaded' && !st.preparing && st.newerManual && st.newerManual !== st.version ? st.newerManual : null
  if (!version) return null
  try { return localStorage.getItem(SKIP_KEY) === version ? null : version } catch { return null }
}
