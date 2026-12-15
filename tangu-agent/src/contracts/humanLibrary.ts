/**
 * 「我的资料」(human/)已交给新同步的 Human 库(卡三 §6.7,12-09):human/.human-library.json。只在本机,不上云(不在同步白名单里)。
 * 交接(引擎 POST /agent/sync/human-handover;external 引擎模式下由桌面宿主直接写)先写它、再翻 owner 位。
 * 有它,引擎的旧位置镜像(agents/humanFolder.mirrorLegacyHuman)对默认笔记库的 Calendar.db 换一套规矩:
 * 不从旧库补种 human/CALENDAR.db;从旧库进 human/ 的那一向只在有可验证的共同版本时合并,没有就把旧库那份留成原稿(.legacy-held/)。
 * owner 位分不出「旧的账号级内容同步」和 Human 库,所以另记这一份。只写不撤:写过就一直按 Human 库的规矩(更保守)。
 */
export const HUMAN_LIBRARY_MARKER = '.human-library.json';
/** 镜像留下的旧库原稿(本机、不上云):human/.legacy-held/<名>-<内容哈希前 16 位>.<扩展名>,同一份内容只存一次。新同步的找回区按目录收。 */
export const HUMAN_LEGACY_HELD_DIR = '.legacy-held';

export function serializeHumanLibraryMarker(since: number): string {
  return JSON.stringify({ version: 1, since });
}
/** null = 文件不在;'library' = 在、读得懂;'unreadable' = 在但读不懂(调用方按「在」处理:更保守的那套规矩)。 */
export function parseHumanLibraryMarker(bytes: Uint8Array | null): null | 'library' | 'unreadable' {
  if (bytes === null) return null;
  try {
    const v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return v && typeof v === 'object' && !Array.isArray(v) && v.version === 1 && Number.isSafeInteger(v.since) ? 'library' : 'unreadable';
  } catch { return 'unreadable'; }
}

/**
 * 小组件数据的删除意图(卡三 §3 / §10.2,12-09):human/.widget-purge-intents.json,本机、不上云。
 * 引擎在用户级小组件回收站 30 天清理(widgetStore.purgeExpiredWidgets)删掉 human/WidgetData/<id>/ 之前记一笔;
 * 新同步的 Human 库只凭它传播小组件数据的删除:本机没了且有意图 → 删云端;没意图 → 进删除确认卡。
 * id = 'WidgetData/<id>'(相对 human/)。同一个 id 只留最后一次;最多留最近 WIDGET_PURGE_INTENT_CAP 条。
 */
export const WIDGET_PURGE_INTENTS = '.widget-purge-intents.json';
export const WIDGET_PURGE_INTENT_CAP = 1000;
export interface WidgetPurgeIntent { id: string; at: number }
const INTENT_ID = /^WidgetData\/[a-z0-9][a-z0-9_-]{0,63}$/;
const validIntentTime = (at: number): boolean => Number.isSafeInteger(at) && at >= 0;
/** bytes = null:文件不在 = []。读不懂 = null(调用方别当成空:引擎不清、宿主抛)。 */
export function parseWidgetPurgeIntents(bytes: Uint8Array | null): WidgetPurgeIntent[] | null {
  if (bytes === null) return [];
  try {
    const v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!v || typeof v !== 'object' || v.version !== 1 || !Array.isArray(v.intents)) return null;
    const ok = v.intents.every((x: unknown) => !!x && typeof x === 'object' && typeof (x as WidgetPurgeIntent).id === 'string'
      && INTENT_ID.test((x as WidgetPurgeIntent).id) && validIntentTime((x as WidgetPurgeIntent).at));
    return ok ? (v.intents as WidgetPurgeIntent[]).map(({ id, at }) => ({ id, at })) : null;
  } catch { return null; }
}
export function withWidgetPurgeIntent(list: WidgetPurgeIntent[], id: string, at: number): WidgetPurgeIntent[] {
  if (!INTENT_ID.test(id) || !validIntentTime(at)) throw new Error('invalid widget purge intent');
  // 满了挤掉最旧的几条,但这一条永远留着(时钟往回拨过时它可能排在最前,Codex 评审)
  return [...list.filter((x) => x.id !== id).sort((a, b) => a.at - b.at).slice(-(WIDGET_PURGE_INTENT_CAP - 1)), { id, at }];
}
export function serializeWidgetPurgeIntents(list: WidgetPurgeIntent[]): string {
  return JSON.stringify({ version: 1, intents: list });
}
