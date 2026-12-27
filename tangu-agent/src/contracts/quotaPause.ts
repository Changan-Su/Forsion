/** 后台额度停摆给界面看的样子(引擎 services/museQuota.ts 算,桌面只读,不另算)。 */

/** 欠着、补上或没补的一件事。lasting = 晚了也有用,不写它原定的时刻。 */
export interface QuotaItemView { name: string; dueAt: number; lasting: boolean }

export interface QuotaPauseView {
  id: string;
  /** stopped = 停着;resuming = 可以跑了,还没跑成;done = 已经恢复。 */
  phase: 'stopped' | 'resuming' | 'done';
  /** 只有自动化停着(卜算子关着,或者没受影响):没有「试一次」,恢复后各自到点接着跑,没跑成的不补。 */
  automationOnly?: true;
  chatgpt: boolean;
  /** 额度用完的那个模型。 */
  modelId: string;
  startedAt: number;
  /** 上游报的恢复时刻;没报 = null(每小时试一次)。 */
  resetAt: number | null;
  /** 用户最近一次「试一次」没成的时刻。 */
  triedAt: number | null;
  owed: QuotaItemView[];
  result: { runId: string; sessionId: string; at: number; via: 'quota' | 'model' | 'fallback'; done: QuotaItemView[]; skipped: QuotaItemView[]; half: QuotaItemView[] } | null;
}

/** 「最近几轮」里和停摆有关的说明。 */
export interface RoundQuota {
  /** 这一轮因为额度没跑成。 */
  quota?: 'chatgpt' | 'other';
  /** 从这一轮停下,停到几点(还停着 = null)。 */
  stopped?: { until: number | null };
  /** 恢复后补跑的那一轮:补了什么、没补什么。 */
  caught?: { done: QuotaItemView[]; skipped: QuotaItemView[]; half: QuotaItemView[] };
}
