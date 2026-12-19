/** 聊天日程卡交给日历插件的打开目标(纯函数,宿主侧;chatCardHost 用它,单测直接引)。 */
/** Same cap as OPEN_TARGET_MAX in plugins/openTargets.ts (not imported: that module pulls in the LCL engine). */
const OPEN_TARGET_MAX = 512

/** The Forsion Calendar plugin: the event card opens its Space with an open target in its name. */
export const CALENDAR_PLUGIN_ID = 'forsion-calendar'
/**
 * Open target the event card hands the calendar plugin (`ctx.app.onOpenTarget`): JSON
 * `{ "v": 1, "kind": "event", "day"?: "YYYY-MM-DD", "db"?: <database path>, "row"?: <row id> }`.
 * The calendar jumps to `day` and highlights `db::row` once its data is there; a part it cannot use is skipped.
 * Too long for an open target → `db` / `row` are dropped (the day still lands).
 */
export function calendarOpenTarget(day: string | null, db?: string, row?: string): string {
  const base: Record<string, unknown> = { v: 1, kind: 'event' }
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) base.day = day
  const full = JSON.stringify({ ...base, ...(db && row ? { db, row } : {}) })
  return full.length <= OPEN_TARGET_MAX ? full : JSON.stringify(base)
}
