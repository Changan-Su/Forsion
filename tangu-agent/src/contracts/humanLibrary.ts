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
