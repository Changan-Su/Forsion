/**
 * Agent 私聊收尾的两道闸(私聊聊天化第二步,12-19 用户定;docs/ToBeImproved/私聊聊天化方案_2026-12-18/instrument/任务书-第二步剩余.md):
 *
 * 1. 插话后接着做:私聊自己这一轮在干活时用户插了一句,引擎把还没开始的动作标成「Not run: new user input arrived…」、本轮进度改看插话那句。
 *    真模型常常答完插话就收尾(12-19 live:说「我这就继续」后停 / 说写好了其实没写)。收尾时若被跳过的动作没重做(或插话后一个工具都没调),
 *    催一次;用户的插话本来就是叫停 / 改了活的,模型照提示什么都不写,按没催过收尾(agentLoop 的 nudgeRestore)。
 * 2. 文件卡兜底:私聊这一轮写了文件(write_file 成功)、却一张文件卡都没交 → 收尾时替它对这些文件调一次 display_file
 *    (同一个工具、同一套读路径检查,凭据文件照样拒)。子会话回报那一轮:回报里做完的子会话写过的文件也算。
 *    只挑像成品的文件(脚本 / 日志 / 临时文件不挂),同一路径只挂一次,最多 MAX_FALLBACK_CARDS 张(取最后写的)。
 *
 * 这里只放纯函数(判定与文字),装配在 agentLoop。
 */
import path from 'node:path';
import type { ToolCall } from '../core/types.js';
import { NOT_STARTED } from '../tools/registry.js';
import { NUDGE_NOTICE_RULES } from './finishNudge.js';

export const MAX_FALLBACK_CARDS = 3;
/** 不当成品的:脚本、日志、临时 / 锁文件。 */
const NOT_DELIVERABLE = /\.(py|pyc|m?js|cjs|ts|tsx|jsx|sh|bash|zsh|ps1|bat|log|tmp|temp|lock|swp)$/i;

type Result = { tool_call_id?: string; name?: string; content?: unknown; isError?: boolean; parked?: boolean };

const argsOf = (c: ToolCall): Record<string, unknown> => {
  try { const v = JSON.parse(c.function.arguments || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
};
const text = (r: Result | undefined): string => (typeof r?.content === 'string' ? r.content : '');
// 挂起的调用(parked:等批准时先回一个占位)不算做成了
const succeeded = (r: Result | undefined): boolean => !!r && !r.isError && !r.parked && !/^(Error|Not run)\b/.test(text(r).trim());

export interface SkippedCall { name: string; target?: string }

/** 插话那一刻被跳过的动作(结果正是 NOT_STARTED.steered 的那些调用)。 */
export function steeredSkips(calls: ToolCall[], results: Result[]): SkippedCall[] {
  const byId = new Map(results.map((r) => [r?.tool_call_id, r]));
  return calls.filter((c) => text(byId.get(c.id)).trim() === NOT_STARTED.steered).map((c) => {
    const target = targetOf(c);
    return { name: c.function.name, ...(target ? { target } : {}) };
  });
}

const targetOf = (c: ToolCall): string | undefined => {
  const a = argsOf(c);
  // 派任务认标题:插话本身又派了一件时,不能拿那一件去抵没派成的这一件
  if (c.function.name === 'start_session') return typeof a.title === 'string' ? a.title : undefined;
  return typeof a.path === 'string' ? a.path : typeof a.command === 'string' ? a.command.slice(0, 80) : undefined;
};

/** 插话之后做成的一批调用:从还欠着的里划掉一对一对上的(同工具名;被跳过时有目标的还要同目标)。返回还欠着的。 */
export function settleSkipped(left: SkippedCall[], calls: ToolCall[], results: Result[]): SkippedCall[] {
  const byId = new Map(results.map((r) => [r?.tool_call_id, r]));
  const rest = [...left];
  for (const c of calls) {
    if (!succeeded(byId.get(c.id))) continue;
    const t = targetOf(c);
    const i = rest.findIndex((s) => s.name === c.function.name && (!s.target || s.target === t));
    if (i >= 0) rest.splice(i, 1);
  }
  return rest;
}

/** 收尾时还该催吗。state = 插话以来的账:还欠着的动作、当时有没有被跳过的、插话后调过几个工具。
 *  欠着的非空 → 返回它们;插话时没有被跳过的、插话后一个工具都没调 → 空数组(也催);否则 null(不催)。 */
export function steerLeftovers(state: { left: SkippedCall[]; hadSkips: boolean; callsSince: number }): SkippedCall[] | null {
  if (state.left.length) return state.left;
  return !state.hadSkips && state.callsSince === 0 ? [] : null;
}

/** 收尾补催的话(英文:模型读的)。viaTasks = 主对话只派活:补的是没派出去的那一下,不是在这一轮里把活做完。 */
export function dmSteerResumeNotice(left: SkippedCall[], viaTasks = false): string {
  const list = left.map((s) => `- ${s.name}${s.target ? ` (${s.target})` : ''}`).join('\n');
  return '<steer_resume_check>\nYou are about to end your turn. The user wrote while you were working on their earlier request in this chat, and you answered them' +
    (left.length
      ? ', but these actions were skipped because they wrote and have not been done since:\n' + list + '\n'
      : ', but you have not done anything more on that request since.\n') +
    (viaTasks
      ? 'If their message did not cancel or replace that request, and you have not covered it since with another call, do the skipped actions now (for a job, that means starting its background task), then say so in a sentence. '
      : 'If their message did not cancel or replace that request and it is not finished, continue it now in this turn and finish it; then say the result in a sentence. ') +
    'Never say something is done unless you actually did it. If the request is finished, or their message cancelled or replaced it, end your turn with an empty reply.\n' +
    NUDGE_NOTICE_RULES + '\n</steer_resume_check>';
}

/** 这一批里成功的 write_file 写到了哪(原样的 path 参数,相对 = 相对这一轮的工作目录)。
 *  edits = 连改动已有文件的也算:后台任务照用户的意见改完一版,多半是 edit_file,那一版也要递出去。 */
export function fileWritesOf(calls: ToolCall[], results: Result[], edits = false): string[] {
  const byId = new Map(results.map((r) => [r?.tool_call_id, r]));
  const out: string[] = [];
  for (const c of calls) {
    const name = c.function.name;
    if (!(name === 'write_file' || (edits && /^(edit_file|multi_edit|apply_patch)$/.test(name))) || !byId.has(c.id) || !succeeded(byId.get(c.id))) continue;
    if (name === 'apply_patch') {
      // 改了名的(Update File 紧跟 Move to)算新路径,旧路径已经不在了
      for (const m of String(argsOf(c).patch ?? '').matchAll(/^\*\*\* (?:Add|Update) File: (.+)$(?:\r?\n\*\*\* Move to: (.+)$)?/gm)) out.push((m[2] ?? m[1]).trim());
      continue;
    }
    const p = argsOf(c).path;
    if (typeof p === 'string' && p.trim()) out.push(p.trim());
  }
  return out;
}

/** 兜底挂卡挑哪几份:像成品的、同一路径只算最后一次、最多 max 份(最后写的优先,出卡顺序按写的先后)。路径先按 cwd 解析成绝对路径再比。 */
export function fallbackCardPaths(written: Array<{ path: string; cwd?: string }>, max = MAX_FALLBACK_CARDS): string[] {
  const abs = written.map((w) => (path.isAbsolute(w.path) || !w.cwd ? w.path : path.resolve(w.cwd, w.path))).filter((p) => !NOT_DELIVERABLE.test(p));
  const seen = new Set<string>();
  const lastFirst: string[] = [];
  for (let i = abs.length - 1; i >= 0; i--) if (!seen.has(abs[i])) { seen.add(abs[i]); lastFirst.push(abs[i]); }
  return lastFirst.slice(0, max).reverse();
}

/** 子会话回报里做完的那几个子会话的 id(`<child id="…" … status="finished">`)。 */
export function finishedChildIds(report: string): string[] {
  return [...String(report || '').matchAll(/<child id="([^"]+)"[^>]*\bstatus="finished"/g)].map((m) => m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&'));
}
