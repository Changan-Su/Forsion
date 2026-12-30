/**
 * Muse 发进私聊、要用户点的卡(2026-10-30,方案 Muse与Agent升级):插件 / 功能推荐等。
 *
 * 状态住引擎(muse_cards,和 pending_approvals 同一种做法),不放渲染层的 localStorage:手机上的 Muse 私聊走隧道,
 * 而 POST /agent/special/config 与 /muse/feedback 都拒远端 —— 效果要是客户端自己去调,手机点一下就 403。
 * 所以卡片只有一条写口 decideMuseCard:客户端传 action,效果在这里按 kind 白名单执行;payload 只有工具入口校验过才写得进来。
 * 私聊消息 origin=proactive:card(只有引擎写得出这一列),正文带 ```forsion-muse-card {"id"} 围栏,流里按 id 读卡;
 * 别处(模型写的正文)的同名围栏客户端不认。
 */
import { automationSenderError } from './automationMessage.js';
import { v4 as uuidv4 } from 'uuid';
import { query } from '../core/db.js';
import { configConfirmation, configVisible } from './museConfigProposal.js';
import { confirmedRoutinePatch } from './museRoutineProposal.js';
import { confirmedCloudPatch, ProposalChanged } from './museCloudProposal.js';
import { deps } from '../seams/runtime.js';
import { runWithAgentSlug } from '../seams/runContext.js';
import { MUSE_AGENT_SLUG } from '../agents/agentRegistry.js';
import { postMuseDm } from './museDm.js';
import { ObservationEnableRefused, loadTriggers, updateObservation, upsertTrigger, validateTriggerInput, type MuseTrigger, type TriggerInput } from './museTriggers.js';
import { amadeusVaultPath } from '../tools/builtin/amadeus.js';
import { MUSE_DISMISS_REASONS, type MuseCardInfo, type MuseCardKind, type MuseDismissReason } from '../contracts/clientTypes.js';
import { assertUnmanaged, MuseControlled, withoutManaged } from './museControl.js';
import { loadSpecialAgentsConfig, memoryUse, updateMuseConfig, type MuseConfig } from './specialAgentsConfig.js';
import { MUSE_ONBOARDING_MS, ensureMuseOnboarding, patchMuseOnboarding } from './museState.js';
import { normalizeMemoryFact } from './memoryRepository.js';
import { AUTO_READ_CATEGORIES, NEEDS_USER, NOT_PAIRING_LETTER, inboxCategory, unclaimedAttachment, type InboxCategory } from './inboxCategory.js';
import { inboxListings, listedBefore } from './inboxListed.js';
import { ledger, isCardKind, isGaugeField, isLedgerField } from './telemetryLedger.js';
import { offeredBefore } from './storeOffers.js';
import { musePicks } from './storePicks.js';
import { storeSuggestionsOn } from './storeSettings.js';
import { noteMuseIntroAnswered, noteMuseProduced } from './museTelemetry.js';

export type { MuseCardInfo, MuseCardKind };

/** 功能卡能指向的设置页(都是 SETTINGS_TABS 里的一级页;客户端再核一遍才 openSettings)。 */
export const MUSE_FEATURES = ['computer-history', 'computer-use', 'browser', 'channels', 'sync', 'notes', 'mcp'] as const;

/** 推荐一周最多一张(插件卡 + 功能卡合计)。 */
const RECOMMEND_WINDOW_MS = 7 * 86_400_000;
/** 收件箱清单一天最多一张;清单挂了这么久还没处理,才建议连通道。 */
const INBOX_LIST_WINDOW_MS = 86_400_000;
const CHANNEL_AFTER_MS = 2 * 86_400_000;
const MAX_LIST_ITEMS = 8;
/** Muse 建的规则观察满这么久,发一张结果卡。 */
const OBSERVE_REPORT_AFTER_MS = 7 * 86_400_000;

/** 反馈写进 Muse 的 LOG(英文:下周期 read_log 喂给模型)。绝不抛。 */
export async function appendMuseFeedback(userId: string, line: string): Promise<void> {
  try {
    await runWithAgentSlug(MUSE_AGENT_SLUG, () => deps().brain.memory.appendLogEntry(userId, line));
  } catch { /* 反馈写失败不阻断主流程 */ }
}

/** 写进 Muse 自己的长期记忆(英文)。Muse 每个周期都是新会话,拒过的东西只有落到这里下个周期才还记得。绝不抛。
 *  设置 › 记忆「让 Agent 记住你」关着时不写(小结 / 引导答案 / 不感兴趣都走这里;不再推荐靠 target_key 那道闸,不靠记忆)。 */
export async function rememberForMuse(userId: string, fact: string): Promise<void> {
  if (!memoryUse().remember) return;
  try {
    await runWithAgentSlug(MUSE_AGENT_SLUG, () => deps().brain.memory.appendMemoryEntry(userId, fact, { dedup: true }));
  } catch { /* 记忆写失败不阻断;target_key 那道闸仍挡得住重复推荐 */ }
}

function toInfo(r: any): MuseCardInfo {
  let payload: Record<string, any> = {};
  try { payload = JSON.parse(String(r.payload)) || {}; } catch { /* 脏行按空 */ }
  return {
    id: r.id, kind: r.kind, key: r.target_key ?? null, payload, status: r.status, result: r.result ?? null,
    created_at: Number(r.created_at) || 0, decided_at: r.decided_at == null ? null : Number(r.decided_at),
  };
}

export async function listMuseCards(userId: string, status?: string, remote = false): Promise<MuseCardInfo[]> {
  const cards: MuseCardInfo[] = [];
  const params = status ? [userId, status] : [userId];
  // Limit the visible result, not the first page shared with prior accounts.
  for (let offset = 0; cards.length < 100; offset += 100) {
    const rows = await query<any[]>(
      `SELECT * FROM muse_cards WHERE user_id = ?${status ? ' AND status = ?' : ''} ORDER BY created_at ASC, id ASC LIMIT 100 OFFSET ?`,
      [...params, offset],
    );
    for (const row of rows || []) {
      const card = toInfo(row);
      if (!card.payload.configProposal || (!remote && configVisible(card.payload))) cards.push(card);
      if (cards.length === 100) break;
    }
    if (!rows || rows.length < 100) break;
  }
  return cards.filter(c => !c.payload.configProposal || configVisible(c.payload));
}

export async function getMuseCard(userId: string, id: string): Promise<MuseCardInfo | null> {
  const rows = await query<any[]>(`SELECT * FROM muse_cards WHERE id = ? AND user_id = ? LIMIT 1`, [id, userId]);
  return rows?.[0] ? toInfo(rows[0]) : null;
}

const fence = (id: string): string => '```forsion-muse-card\n' + JSON.stringify({ id }) + '\n```';

/** 建卡 + 发私聊。私聊发不出去就撤掉这一行:卡片堆里不留一张说不清来路的卡。 */
export async function postMuseCard(
  userId: string,
  card: { kind: MuseCardKind; key?: string; payload: Record<string, unknown>; text: string; uncapped?: boolean },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const id = uuidv4();
  await query(
    `INSERT INTO muse_cards (id, user_id, kind, target_key, payload, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    [id, userId, card.kind, card.key ?? null, JSON.stringify(card.payload), Date.now()],
  );
  const dm = await postMuseDm(userId, `${card.text.trim()}\n\n${fence(id)}`, card.uncapped ? 'proactive:notice' : 'proactive:card');
  if (dm.ok) {
    if (isCardKind(card.kind)) ledger.inc('daily_muse_card', 'created', { dim: card.kind });
    noteMuseProduced('producedCards');
    return { ok: true, id };
  }
  await query(`DELETE FROM muse_cards WHERE id = ?`, [id]).catch(() => {});
  return { ok: false, error: dm.error };
}

/** 插件 / 功能推荐的闸:同一样东西只提一次(拒过的当然也算),一周最多一张。返回拒绝理由(英文,回给模型);null = 放行。 */
export async function recommendBlocked(userId: string, key: string, now = Date.now()): Promise<string | null> {
  const rows = await query<any[]>(`SELECT target_key, created_at FROM muse_cards WHERE user_id = ? AND kind IN ('plugin', 'feature')`, [userId]);
  if ((rows || []).some((r) => r.target_key === key)) return 'Error: you already recommended this one; do not bring it up again.';
  if (key.startsWith('plugin:') && !storeSuggestionsOn()) return 'Error: the user turned plugin suggestions off. Do not bring up plugins.';
  if (key.startsWith('plugin:') && await offeredBefore(userId, key.slice(7))) return 'Error: they were already offered this one in a conversation; do not bring it up again.';
  if ((rows || []).some((r) => now - Number(r.created_at) < RECOMMEND_WINDOW_MS)) return 'Error: you already recommended something in the last 7 days. Save this for later.';
  return null;
}

/** 周期简报里的一段:这周还能推荐才出现(只写在 ephemeralHint,不进落库前缀)。失败 → 空串。 */
export async function recommendHint(userId: string, now = Date.now()): Promise<string> {
  try {
    const rows = await query<any[]>(`SELECT target_key, created_at FROM muse_cards WHERE user_id = ? AND kind IN ('plugin', 'feature')`, [userId]);
    if ((rows || []).some((r) => now - Number(r.created_at) < RECOMMEND_WINDOW_MS)) return '';
    const seen = (rows || []).map((r) => String(r.target_key || '')).filter(Boolean);
    const plugins = storeSuggestionsOn(), picks = plugins ? await musePicks(userId).catch(() => '') : '';
    // One way to a plugin at a time: told both to search first and to choose from the list, the model kept weighing the two and sent nothing.
    const pluginWay = !plugins ? 'Do not suggest plugins: the user turned that off.'
      : picks ? 'For a plugin, take its id from the store shortlist below and send message_user with card {type:"plugin", plugin_id}. Those entries are already checked against the store, so do not search or inspect them first.'
      : 'For a plugin, search_marketplace first (the user does not see those results), then send message_user with card {type:"plugin", plugin_id}.';
    return '\n\n[Recommendation] You may recommend one thing this week, only if their usage clearly calls for it: a chore they keep doing by hand, a built-in feature they would use and have not turned on. ' +
      `${pluginWay} For a built-in feature, card {type:"feature", feature, title}. The message text says why, in one sentence, from what you actually saw. Nothing clear? Skip it.` +
      (seen.length ? ` Already recommended, do not repeat: ${seen.slice(-20).join(', ')}.` : '') +
      picks;
  } catch {
    return '';
  }
}

/** 同一类收件箱问题只问一次;点过的类别不再问。返回拒绝理由;null = 放行。 */
export async function inboxAskBlocked(userId: string, category: string, cfg: MuseConfig): Promise<string | null> {
  if (!(AUTO_READ_CATEGORIES as readonly string[]).includes(category)) return `Error: you can only ask about ${AUTO_READ_CATEGORIES.join(', ')} mail.`;
  if (cfg.inboxAutoRead.includes(category) || cfg.inboxIgnored.includes(category)) return 'Error: the user already answered for this category.';
  const rows = await query<any[]>(`SELECT 1 FROM muse_cards WHERE user_id = ? AND target_key = ? LIMIT 1`, [userId, `inbox-ask:${category}`]);
  return rows?.length ? 'Error: you already asked once; do not ask again.' : null;
}

/** 收件箱清单的条目:只收真的要用户动手、且没进过清单的未读信(见 inboxListed.ts),摘要来自模型(一句),其余全从库里读。
 *  listed = 这次点名的信里,因为提过而被拿掉的条数(拿来写拒绝理由)。 */
export async function inboxListItems(userId: string, items: Array<{ id?: unknown; note?: unknown }>, now = Date.now()): Promise<Array<Record<string, unknown>> & { listed?: number }> {
  const ids = items.map((i) => String(i?.id || '')).filter(Boolean).slice(0, MAX_LIST_ITEMS);
  if (!ids.length) return [];
  const rows = await query<any[]>(
    `SELECT id, title, body, sender_kind, sender_id, thread, attachments, expires_at, broadcast_kind, origin_broadcast_id FROM inbox_messages WHERE user_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`,
    [userId, ...ids],
  );
  const listings = await inboxListings(userId);
  const waiting = (rows || []).filter((r) => NEEDS_USER.has(inboxCategory(r)));
  const fresh = waiting.filter((r) => !listedBefore(r, listings, now));
  const out: Array<Record<string, unknown>> & { listed?: number } = fresh.map((r) => {
    const note = String(items.find((i) => String(i?.id) === r.id)?.note || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    // broadcastId:Extend 接管收件箱时,界面上显示的是云端那份(cloud:<它>),「打开」/「知道了」要按它找
    return { id: r.id, title: String(r.title || '').slice(0, 200), category: inboxCategory(r), ...(note ? { note } : {}), ...(unclaimedAttachment(r) ? { claimable: true } : {}), ...(r.expires_at ? { expires: String(r.expires_at).slice(0, 10) } : {}), ...(r.origin_broadcast_id ? { broadcastId: String(r.origin_broadcast_id) } : {}) };
  });
  out.listed = waiting.length - fresh.length;
  return out;
}

/** 清单一天一张(和日报能合就合,别成第二个刷屏源)。 */
export async function inboxListBlocked(userId: string, now = Date.now()): Promise<string | null> {
  const rows = await query<any[]>(`SELECT 1 FROM muse_cards WHERE user_id = ? AND kind = 'inbox-list' AND created_at >= ? LIMIT 1`, [userId, now - INBOX_LIST_WINDOW_MS]);
  return rows?.length ? 'Error: you already sent an inbox list in the last 24 hours.' : null;
}

/** 周期简报里的收件箱一段。没有未读 → 空串;规矩只在用得上时才写(不进落库前缀)。失败 → 空串。 */
export async function inboxHint(userId: string, cfg: MuseConfig, now = Date.now()): Promise<string> {
  try {
    const nowUtc = new Date(now).toISOString().slice(0, 19).replace('T', ' ');
    const rows = await query<any[]>(
      `SELECT id, body, sender_kind, sender_id, thread, attachments, expires_at, broadcast_kind FROM inbox_messages WHERE user_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND read_at IS NULL AND (deliver_at IS NULL OR deliver_at <= ?) AND ${NOT_PAIRING_LETTER} LIMIT 300`,
      [userId, nowUtc],
    );
    // 进过清单的信不再计数:简报里看不到,模型就没有由头再提(卡和纯文字私聊一起管住)。不看现在的类别 ——
    // 升级前进过清单的退款信现在算 official,照样算提过(Codex 12-06)。
    const listings = await inboxListings(userId);
    const counts = new Map<InboxCategory, number>();
    for (const r of rows || []) {
      const c = inboxCategory(r);
      if (c === 'quota-pause' || cfg.inboxIgnored.includes(c)) continue;
      if (listedBefore(r, listings, now)) continue;
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    const asked = await query<any[]>(`SELECT target_key, kind, status, created_at FROM muse_cards WHERE user_id = ? AND kind IN ('inbox-ask', 'inbox-list', 'channel')`, [userId]);
    // 「上一张清单两天没人理」只看最近那张:更早一张还挂着、最近一张已经处理过,不算没人理
    const lastList = (asked || []).filter((a) => a.kind === 'inbox-list').sort((a, b) => Number(b.created_at) - Number(a.created_at))[0];
    const stale = !!lastList && lastList.status === 'pending' && now - Number(lastList.created_at) >= CHANNEL_AFTER_MS;
    const suggestChannel = stale && !(asked || []).some((a) => a.kind === 'channel');
    if (!counts.size && !suggestChannel) return '';
    const parts = counts.size ? [`[Inbox] Unread: ${[...counts].map(([c, n]) => `${c} ${n}`).join(', ')}. Use inbox_read for titles and ids.`] : ['[Inbox]'];
    const has = (c: InboxCategory): boolean => (counts.get(c) || 0) > 0;
    if ([...NEEDS_USER].some(has)) {
      parts.push(await inboxListBlocked(userId, now)
        ? 'You already sent an inbox list in the last 24 hours: leave what is waiting for the next one, and do not bring it up in a plain message.'
        : 'If a reward, feedback reply or approval is waiting, send one message_user with card {type:"inbox_list", items:[{id, note}]}: note is one short line in the user\'s language saying what they need to do. Bring waiting mail up only with this card, not in a plain message. Never claim a reward yourself.');
    }
    for (const c of AUTO_READ_CATEGORIES) {
      if (!has(c)) continue;
      if (cfg.inboxAutoRead.includes(c)) parts.push(`The user agreed: mark ${c} mail as read with inbox_mark; no message needed.`);
      else if (!cfg.inboxIgnored.includes(c) && !(asked || []).some((a) => a.target_key === `inbox-ask:${c}`)) parts.push(`If they keep leaving ${c} mail unopened, you may ask once: message_user with card {type:"inbox_ask", category:"${c}"}, the text being the question.`);
    }
    if (suggestChannel) parts.push('Your last inbox list has sat untouched for two days. If they rarely open Forsion, suggest once connecting a channel so reminders reach them: message_user with card {type:"channel"}.');
    return `\n\n${parts.join(' ')}`;
  } catch {
    return '';
  }
}

/** 原作息卡能碰的字段。云端卡另有名单:权限档、文件夹、预算不在里面,模型写什么、payload 里有什么都到不了配置。 */
const SETTINGS_FIELDS = ['heartbeatMinutes', 'activeHours', 'notify', 'maxDmPerDay'] as const;
type SettingsField = typeof SETTINGS_FIELDS[number];

/** 按名单挑出真的有变化的字段(纯函数)。 */
export function pickMuseSettings(cur: MuseConfig, wanted: Record<string, unknown>): { patch: Partial<MuseConfig>; changes: Array<{ field: SettingsField; from: unknown; to: unknown }> } {
  const patch: Record<string, unknown> = {};
  const changes: Array<{ field: SettingsField; from: unknown; to: unknown }> = [];
  for (const field of SETTINGS_FIELDS) {
    if (!(field in wanted)) continue;
    const to = wanted[field];
    if (JSON.stringify(to) === JSON.stringify(cur[field])) continue;
    patch[field] = to;
    changes.push({ field, from: cur[field], to });
  }
  return { patch: patch as Partial<MuseConfig>, changes };
}

/** 第一次见面的三问:选项 → 设置 / 记忆。能对应到设置的改设置,其余记进 Muse 自己的记忆(下个周期是新会话,只读得到这些)。 */
export const INTRO_WHEN = ['anytime', 'daytime', 'open'] as const;
export const INTRO_PACE = ['as-needed', 'daily', 'free'] as const;
export const INTRO_FOCUS = ['schedule', 'study', 'projects', 'inbox'] as const;
type IntroAnswers = { when?: string; pace?: string; focus?: string[] };
/** 答案只认选项里有的值:这张卡对远端放行,不能经它往 LOG 写任意文本。 */
function introAnswers(a: IntroAnswers = {}): Required<IntroAnswers> {
  const one = (list: readonly string[], v?: string): string => (v && list.includes(v) ? v : '');
  return { when: one(INTRO_WHEN, a.when), pace: one(INTRO_PACE, a.pace), focus: (a.focus || []).filter((f) => (INTRO_FOCUS as readonly string[]).includes(f)) };
}
async function applyIntro(userId: string, a: Required<IntroAnswers>): Promise<void> {
  const patch: Partial<MuseConfig> = {};
  if (a.when === 'anytime') patch.activeHours = null;
  if (a.when === 'daytime') patch.activeHours = { start: 9, end: 21 };
  if (a.pace === 'daily') patch.maxDmPerDay = 1;
  if (a.pace === 'free') patch.maxDmPerDay = 0;
  // 答案里还有别的内容,后台受控的那几项跳过,其余照写
  const own = withoutManaged(patch);
  if (Object.keys(own).length) updateMuseConfig(() => own);
  if (a.when === 'open') await rememberForMuse(userId, 'Only reach out to the user while they have Forsion open.');
  if (a.pace === 'as-needed') await rememberForMuse(userId, 'The user wants you to speak up only when something matters.');
  if (a.focus.length) await rememberForMuse(userId, `The user most wants you to keep an eye on: ${a.focus.join(', ')}.`);
}

/** 首启引导「认识你的 Agents 团队」:主动程度 → 醒来间隔(越主动越勤;普通 = 缺省 120,11-05 用户定)。界面上不显示时间。 */
export const INTRO_PROACTIVITY = { high: 60, normal: 120, low: 180 } as const;
export type IntroProactivity = keyof typeof INTRO_PROACTIVITY;
/** 自己写的那条关注:单行、最多 60 字。 */
export const INTRO_FOCUS_TEXT_MAX = 60;
export const cleanFocusText = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, INTRO_FOCUS_TEXT_MAX) : '');

/**
 * 引导里答的「第一次见面」:和私聊卡同一套映射(applyIntro),外加主动程度与自己写的关注;写 introAt,之后私聊不再发那张卡。
 * 只给本机用(路由 deny-remote):自由文本只从这里进 Muse 记忆,私聊卡那条对远端放行的路仍只认选项。
 * Muse 还没跑过时 onboarding 记录不存在 —— 先建(当新用户),不然 introAt 落不下、第一次醒来又会发卡。
 */
export async function applyOnboardingIntro(userId: string, a: { when?: string; proactivity?: string; focus?: string[]; focusText?: unknown }, now = Date.now()): Promise<void> {
  const answers = introAnswers({ when: a.when, focus: a.focus });
  await applyIntro(userId, answers);
  noteMuseIntroAnswered(answers, !!cleanFocusText(a.focusText));
  const minutes = (INTRO_PROACTIVITY as Record<string, number>)[String(a.proactivity || '')];
  const pace = minutes ? withoutManaged({ heartbeatMinutes: minutes }) : {};
  if (Object.keys(pace).length) updateMuseConfig(() => pace);
  const text = cleanFocusText(a.focusText);
  if (text) await rememberForMuse(userId, `The user also asked you to keep an eye on: ${text}`);
  await ensureMuseOnboarding(false, now);
  await patchMuseOnboarding({ introAt: now });
}

/** 小结里的一条对应一条 Muse 记忆:改 / 删跟着动记忆。按归一后的内容找(写入时的去重也是这个口径,可能并进了写法不同的旧条目);
 *  找不到就只改卡,改写的内容补记一条。写失败往外抛:卡不能显示改了、记忆却没动。 */
async function editMuseMemory(userId: string, oldText: string, newText: string | null): Promise<void> {
  await runWithAgentSlug(MUSE_AGENT_SLUG, async () => {
    const m = deps().brain.memory;
    const entry = (await m.getMemorySnapshot?.(userId))?.entries.find((e) => normalizeMemoryFact(e.content) === normalizeMemoryFact(oldText));
    if (entry && m.mutateMemory) await m.mutateMemory(userId, newText ? { action: 'update', id: entry.id, fact: newText } : { action: 'forget', id: entry.id });
    else if (newText && memoryUse().remember) await m.appendMemoryEntry(userId, newText, { dedup: true }); // 记住你关着:只改卡
  });
}

const dismissedFact = (card: MuseCardInfo): string => {
  const what = card.kind === 'plugin' ? `the plugin "${card.payload?.item?.name || card.key}"` : `the Forsion feature "${card.payload?.feature || card.key}"`;
  return `The user is not interested in ${what}. Do not recommend it again.`;
};

/** 客户端传来的拒绝理由:只认表里的四个,别的(含非字符串)当没给。 */
export function museDismissReason(x: unknown): MuseDismissReason | undefined {
  return typeof x === 'string' && (MUSE_DISMISS_REASONS as readonly string[]).includes(x) ? (x as MuseDismissReason) : undefined;
}
/** 理由 → 账本字段(daily_muse_card,按 cardKind)。 */
const DISMISS_REASON_FIELD = { irrelevant: 'dismissIrrelevant', timing: 'dismissTiming', frequent: 'dismissFrequent', known: 'dismissKnown' } as const satisfies Record<MuseDismissReason, string>;
/** 理由写进 Muse 的 [feedback] 行时的说法(英文:下周期 read_log 喂给模型)。 */
const DISMISS_REASON_TEXT: Record<MuseDismissReason, string> = {
  irrelevant: 'not relevant to them',
  timing: 'bad timing',
  frequent: 'too many suggestions like this',
  known: 'they already knew about it',
};
const reasonSuffix = (reason?: MuseDismissReason): string => (reason ? ` (reason: ${DISMISS_REASON_TEXT[reason]})` : '');

/** 这一段观察命中了几次。账本的 user_id 是自动化自己的口径,规则 id 本机唯一,不按用户筛。 */
export async function countObservedHits(triggerId: string, since: string | undefined): Promise<number> {
  const from = new Date(since || 0).toISOString().slice(0, 19).replace('T', ' ');
  const rows = await query<any[]>(`SELECT COUNT(*) AS n FROM automation_executions WHERE trigger_id = ? AND status = 'observed' AND created_at >= ?`, [triggerId, from]);
  return Number(rows?.[0]?.n) || 0;
}

/** Muse 建的规则观察满 7 天、至少命中 1 次:引擎发结果卡,不花 token、不占额度。一段观察只发一张,没命中就接着看。 */
export async function postObservedRuleCards(userId: string, now = Date.now()): Promise<void> {
  const due = (await loadTriggers()).filter((t) => t.enabled && t.observe && t.observeBy === 'muse' && !t.observeReportedAt
    && now - Date.parse(t.observeSince || '') >= OBSERVE_REPORT_AFTER_MS);
  for (const t of due) {
    const hits = await countObservedHits(t.id, t.observeSince);
    if (!hits) continue;
    const key = `rule-observed:${t.id}:${t.observeSince}`;
    const seen = await query<any[]>(`SELECT 1 FROM muse_cards WHERE user_id = ? AND target_key = ? LIMIT 1`, [userId, key]);
    const days = Math.floor((now - Date.parse(t.observeSince!)) / 86_400_000);
    const posted = seen?.length ? true : (await postMuseCard(userId, { kind: 'rule-observed', key, payload: { triggerId: t.id, desc: t.desc, hits, days }, text: '', uncapped: true })).ok;
    if (posted) await updateObservation(t.id, 'reported');
  }
}

/** 规则到点会无人值守地跑 agent 或工具。这种规则不从手机启用:规则起的 run 是全放行,不带远程污点。 */
const runsUnattended = (t: MuseTrigger): boolean =>
  (!!t.agentSlug && t.agentSlug !== MUSE_AGENT_SLUG) || !!t.actions?.some((a) => a.type === 'agent_run' || a.type === 'tool_call' || a.type === 'send_message');

/** 第一次见面:引擎自己发,不等模型、不花 token。可跳过。 */
export async function postIntroCard(userId: string): Promise<boolean> {
  const r = await postMuseCard(userId, { kind: 'intro', key: 'intro', payload: {}, text: '', uncapped: true });
  if (r.ok) await patchMuseOnboarding({ introAt: Date.now() });
  return r.ok;
}

/** 问升档的门槛:样本要够(1/1 不算数),采纳率要高;方案页的例子 11 提 8 采正好过线。 */
const UPGRADE_MIN_PROPOSED = 5;
const UPGRADE_MIN_RATE = 0.7;

/** 最近两周 Muse 提了多少、用户采纳了多少。提议 = 待办 + 规则卡,没理的算提了、不算采纳;待办批准 / 注入 / 标完成算采纳,规则卡建成了算采纳(按 status 不按 result,先观察、改一下都在内)。
 *  读状态列不解析 [feedback] 行:那些行只记用户动过的,数不出没理的。没提过 → null。只有 ask 档才问升档;引擎从不替用户升。 */
export async function proposalStats(userId: string, mode: string, now = Date.now()): Promise<{ proposed: number; adopted: number; askUpgrade: boolean } | null> {
  const since = now - MUSE_ONBOARDING_MS;
  // 两列格式不同:muse_todos 是 CURRENT_TIMESTAMP 文本,muse_cards 是毫秒
  const todos = await query<any[]>(`SELECT status FROM muse_todos WHERE user_id = ? AND created_at >= ?`, [userId, new Date(since).toISOString().slice(0, 19).replace('T', ' ')]);
  const rules = await query<any[]>(`SELECT status FROM muse_cards WHERE user_id = ? AND kind = 'rule' AND created_at >= ?`, [userId, since]);
  const proposed = todos.length + rules.length;
  if (!proposed) return null;
  const adopted = todos.filter((t) => t.status === 'injected' || t.status === 'done').length + rules.filter((r) => r.status === 'done').length;
  return { proposed, adopted, askUpgrade: mode === 'ask' && proposed >= UPGRADE_MIN_PROPOSED && adopted / proposed >= UPGRADE_MIN_RATE };
}

/** 第 14 天小结:模型写内容,一条对应一条记忆;只发一次。采纳数引擎自己数,数不出来只是少这一行,小结照发。 */
export async function postSummaryCard(userId: string, text: string, lines: unknown[]): Promise<string> {
  const items = lines.map((x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 300)).filter(Boolean).slice(0, 5);
  if (!items.length) return 'Error: a summary needs items, 3 to 5 short lines.';
  const seen = await query<any[]>(`SELECT 1 FROM muse_cards WHERE user_id = ? AND kind = 'summary' LIMIT 1`, [userId]);
  if (seen?.length) return 'Error: you already sent the summary.';
  for (const i of items) await rememberForMuse(userId, i);
  const proposals = await proposalStats(userId, loadSpecialAgentsConfig().muse.mode).catch(() => null);
  const r = await postMuseCard(userId, { kind: 'summary', key: 'summary', payload: { items, lead: text, ...(proposals ? { proposals } : {}) }, text, uncapped: true });
  if (!r.ok) return r.error;
  ledger.inc('daily_muse', 'summarySent');
  if (proposals) {
    ledger.inc('daily_muse', 'summaryProposed', { n: proposals.proposed });
    ledger.inc('daily_muse', 'summaryAdopted', { n: proposals.adopted });
    if (proposals.askUpgrade) ledger.inc('daily_muse', 'summaryAskUpgrade');
  }
  await patchMuseOnboarding({ summaryAt: Date.now() });
  return memoryUse().remember
    ? 'Sent. Each line is now in your memory; the user can correct or delete them, and your memory follows.'
    : 'Sent. The user turned memory off in settings, so these lines were not saved to your memory.';
}

/** 主动消息下面的「有用 / 少来点这种」:一条 [feedback] 进 Muse 的 LOG,下个周期 read_log 读得到。只认这个用户的主动消息,行文引擎自己拼。 */
export async function recordMessageFeedback(userId: string, messageId: string, verdict: 'up' | 'down'): Promise<boolean> {
  const rows = await query<any[]>(
    `SELECT m.content FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id WHERE m.id = ? AND s.user_id = ? AND m.origin LIKE 'proactive%' LIMIT 1`,
    [messageId, userId],
  );
  if (!rows?.[0]) return false;
  const excerpt = String(rows[0].content || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  ledger.inc('daily_muse', verdict === 'up' ? 'feedbackUp' : 'feedbackDown');
  await appendMuseFeedback(userId, verdict === 'up'
    ? `[feedback] the user found your message useful: "${excerpt}"`
    : `[feedback] the user tapped "less of this" on your message: "${excerpt}". Take it as feedback on that kind of message (reminder, suggestion, finished result or recommendation), not just this one.`);
  return true;
}

export type DecideResult = { ok: true; card: MuseCardInfo; trigger?: { id: string } } | { ok: false; status: number; error: string; detail: string };

/** 状态 CAS:pending → 终态。别的设备已处理 → 409,调用方按真状态重拉。 */
async function settle(userId: string, id: string, status: 'done' | 'dismissed', result: string): Promise<boolean> {
  const rows = await query<any[]>(
    `UPDATE muse_cards SET status = ?, result = ?, decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending' RETURNING id`,
    [status, result, Date.now(), id, userId],
  );
  return !!rows?.length;
}

/** 先 CAS 收卡再做效果(并发时只有一边能生效);效果失败把卡放回待处理,用户能再点一次。 */
async function settleThen(userId: string, id: string, status: 'done' | 'dismissed', result: string, effect: () => void | Promise<void>): Promise<boolean> {
  if (!(await settle(userId, id, status, result))) return false;
  try {
    await effect();
  } catch (e) {
    await query(`UPDATE muse_cards SET status = 'pending', result = NULL, decided_at = NULL WHERE id = ? AND user_id = ?`, [id, userId]);
    throw e;
  }
  return true;
}

/** 规则卡四个按钮:好 = 建好开着;先观察 = 建好只记录;改一下 = 建成暂停的,客户端打开画布;不用 = 不建,写进反馈让 Muse 别再提。
 *  入参在工具入口校验过,这里按当前环境再校验一次(卡可能放了几天)。建失败(比如到 50 条上限)把卡退回待处理,别让用户以为建上了。 */
async function decideRuleCard(userId: string, card: MuseCardInfo, action: string, gone: DecideResult, bad: DecideResult, reason?: MuseDismissReason): Promise<DecideResult> {
  if (action === 'dismiss') {
    if (!(await settle(userId, card.id, 'dismissed', 'dismissed'))) return gone;
    await appendMuseFeedback(userId, `[feedback] proposed automation "${card.payload?.rule?.desc}" declined by user${reasonSuffix(reason)}`);
    return { ok: true, card: (await getMuseCard(userId, card.id)) ?? card };
  }
  if (action !== 'accept' && action !== 'edit' && action !== 'observe') return bad;
  const observing = action === 'observe';
  const v = validateTriggerInput({ ...(card.payload?.input as TriggerInput), enabled: action !== 'edit', observe: observing || undefined }, { cwd: card.payload?.cwd, vaultPath: amadeusVaultPath() ?? undefined });
  if (!v.ok) return { ok: false, status: 400, error: 'bad_rule', detail: v.error };
  for (const action of v.value.actions ?? []) {
    if (action.type !== 'send_message') continue;
    const error = await automationSenderError(action);
    if (error) return { ok: false, status: 400, error: 'bad_rule', detail: error };
  }
  if (!(await settle(userId, card.id, 'done', action === 'edit' ? 'editing' : observing ? 'observing' : 'accepted'))) return gone;
  const r = await upsertTrigger(v.value, undefined, { actor: 'user', ...(observing ? { observeBy: 'muse' as const } : {}) }).catch((e) => ({ ok: false as const, error: String(e?.message || e) }));
  if (!r.ok) {
    await query(`UPDATE muse_cards SET status = 'pending', result = NULL, decided_at = NULL WHERE id = ?`, [card.id]);
    return { ok: false, status: 409, error: 'rule_not_created', detail: r.error };
  }
  if (r.created) ledger.inc('daily_muse', 'ruleCreatedMuse'); // Muse 提的、用户点了才建成:算 Muse 带来的规则
  await appendMuseFeedback(userId, `[feedback] proposed automation "${v.value.desc}" ${action === 'edit' ? 'taken to the canvas' : observing ? 'accepted to observe first' : 'accepted'} by user`);
  return { ok: true, card: (await getMuseCard(userId, card.id)) ?? card, trigger: { id: r.trigger.id } };
}

type DecideOpts = { messageId?: string; answers?: IntroAnswers; index?: number; expected?: string; text?: string; remote?: boolean; /** 只跟 dismiss 一起收;先过 museDismissReason */ reason?: MuseDismissReason };

/** 用户点卡。action 按 kind 白名单,认不得 → 400;效果在 CAS 成功之后才做(同一张卡点两次只生效一次)。 */
export async function decideMuseCard(userId: string, id: string, action: string, opts: DecideOpts = {}): Promise<DecideResult> {
  const r = await decideCard(userId, id, action, opts);
  if (r.ok) noteCardDecision(r.card, action, opts);
  return r;
}

/** 点卡成功后记账(遥测账本,按 cardKind):动作名 +1(卡已经对不上而被收掉的记 gone)、收卡的决定耗时、手机上点的。
 *  kind 来自库、action 来自客户端:两样都过白名单才进账本。 */
function noteCardDecision(card: MuseCardInfo, action: string, opts: DecideOpts): void {
  if (!isCardKind(card.kind)) return;
  const dim = card.kind;
  const field = card.result === 'gone' ? 'gone' : (action === 'apply_cloud' || action === 'apply_routine' || action === 'apply_config') ? 'apply' : action;
  if (isLedgerField('daily_muse_card', field) && field !== 'created' && !isGaugeField(field) && field !== 'decideSecTotal' && field !== 'decidedRemote') {
    ledger.inc('daily_muse_card', field as 'accept', { dim });
  }
  if (card.status !== 'pending' && card.decided_at && card.created_at) {
    ledger.inc('daily_muse_card', 'decideSecTotal', { dim, n: Math.max(0, Math.round((card.decided_at - card.created_at) / 1000)) });
  }
  if (opts.remote) ledger.inc('daily_muse_card', 'decidedRemote', { dim });
  // 拒绝理由:只算真由这一下拒掉的(卡已对不上被收成 gone 的不算);理由过表才映射成字段,客户端的字符串不当字段名用
  const reason = museDismissReason(opts.reason);
  if (action === 'dismiss' && reason && card.status === 'dismissed' && card.result !== 'gone') ledger.inc('daily_muse_card', DISMISS_REASON_FIELD[reason], { dim });
  if (card.kind === 'intro' && action === 'answer') noteMuseIntroAnswered(introAnswers(opts.answers));
  if (card.kind === 'intro' && action === 'skip') ledger.inc('daily_muse', 'introSkipped');
}

async function decideCard(userId: string, id: string, action: string, opts: DecideOpts): Promise<DecideResult> {
  const card = await getMuseCard(userId, id);
  if (!card) return { ok: false, status: 404, error: 'card_not_found', detail: 'card not found' };
  const bad: DecideResult = { ok: false, status: 400, error: 'bad_action', detail: `${card.kind} card has no action ${action}` };
  const gone: DecideResult = { ok: false, status: 409, error: 'card_not_pending', detail: 'card is already handled' };
  if (card.status !== 'pending') return gone;
  switch (card.kind) {
    case 'rule-observed': {
      if (action !== 'enable' && action !== 'extend' && action !== 'pause') return bad;
      const triggerId = String(card.payload?.triggerId || '');
      const rule = (await loadTriggers()).find((t) => t.id === triggerId);
      // 卡放了几天:规则已经删了、暂停了,或者在面板改过状态。卡收掉,别让用户点一个对不上的东西。
      if (!rule?.observe || !rule.enabled) {
        if (!(await settle(userId, id, 'dismissed', 'gone'))) return gone;
        break;
      }
      try {
        const applied = settleThen(userId, id, 'done', action, async () => { await updateObservation(triggerId, action, opts.remote ? (t) => !runsUnattended(t) : undefined); });
        if (!(await applied)) return gone;
      } catch (e) {
        if (!(e instanceof ObservationEnableRefused)) throw e;
        return { ok: false, status: 403, error: 'local_only', detail: 'this rule runs unattended, so it can only be enabled on the computer' };
      }
      await appendMuseFeedback(userId, `[feedback] observed automation "${rule.desc}": ${action} chosen by user`);
      break;
    }
    case 'plugin':
    case 'feature': {
      if (action === 'dismiss') {
        if (!(await settle(userId, id, 'dismissed', 'dismissed'))) return gone;
        await rememberForMuse(userId, dismissedFact(card));
        const why = museDismissReason(opts.reason);
        await appendMuseFeedback(userId, `[feedback] recommendation ${card.key} dismissed by user: ${why ? DISMISS_REASON_TEXT[why] : 'not interested'}`);
      } else if (action === 'open' && card.kind === 'feature') {
        if (!(await settle(userId, id, 'done', 'opened'))) return gone;
        await appendMuseFeedback(userId, `[feedback] recommendation ${card.key} opened by user`);
      } else if (action === 'installed' && card.kind === 'plugin') {
        // 宿主在商店装成之后回写(不是用户点的按钮):卡收成 done / installed,能算「推荐 → 真装上」。装插件只在这台电脑上发生,远端不收这个动作。
        if (opts.remote) return { ok: false, status: 403, error: 'local_only', detail: 'installed is reported by this computer after the store install' };
        if (!(await settle(userId, id, 'done', 'installed'))) return gone;
        await appendMuseFeedback(userId, `[feedback] recommendation ${card.key} installed by user`);
      } else return bad;
      break;
    }
    case 'inbox-ask': {
      const category = String(card.payload?.category || '');
      if (action !== 'yes' && action !== 'later' && action !== 'ignore') return bad;
      const answered = await settleThen(userId, id, 'done', action, () => {
        if (action === 'yes') updateMuseConfig((m) => ({ inboxAutoRead: [...m.inboxAutoRead, category] }));
        if (action === 'ignore') updateMuseConfig((m) => ({ inboxIgnored: [...m.inboxIgnored, category] }));
      });
      if (!answered) return gone;
      await appendMuseFeedback(userId, `[feedback] inbox question about ${category} mail answered by user: ${action === 'yes' ? 'mark it as read from now on' : action === 'ignore' ? 'ignore this kind, neither remind nor mark' : 'not now'}`);
      break;
    }
    case 'inbox-list': {
      if (action === 'ack') {
        // 「知道了」= 看过了(12-06 用户定):卡上还没处理的信一并标已读,收件箱的红点跟着少。效果在 CAS 之后做、读收卡后的 payload
        // (逐条处理可能刚落);标不上就把卡放回待处理,别回成功又在日志里说标了(Codex 12-06)。
        // 用户自己标的(read_by 清空),Muse 的撤回动不了;只碰还未读的。没领的奖励不标:它还要靠到期前最后一天那次提醒。
        const marked = await settleThen(userId, id, 'done', 'ack', async () => {
          const now = await getMuseCard(userId, id);
          const open = (Array.isArray(now?.payload?.items) ? now!.payload.items : [])
            .filter((i: any) => !i?.handled && typeof i?.id === 'string' && i.id).map((i: any) => String(i.id));
          if (!open.length) return;
          const rows = await query<any[]>(`SELECT id, attachments FROM inbox_messages WHERE user_id = ? AND read_at IS NULL AND id IN (${open.map(() => '?').join(',')})`, [userId, ...open]);
          const ids = (rows || []).filter((r) => !unclaimedAttachment(r)).map((r) => String(r.id));
          if (!ids.length) return;
          await query(
            `UPDATE inbox_messages SET read_at = ?, read_by = NULL WHERE user_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`,
            [new Date().toISOString().slice(0, 19).replace('T', ' '), userId, ...ids],
          );
        });
        if (!marked) return gone;
        await appendMuseFeedback(userId, '[feedback] inbox list acknowledged by user; those mails are now read, do not bring them up again');
        break;
      }
      if (action !== 'item' || !opts.messageId) return bad;
      // 领了 / 打开了一条:条目记一笔,都处理完这张卡就收起
      const items = (Array.isArray(card.payload?.items) ? card.payload.items : []).map((i: any) => (i?.id === opts.messageId ? { ...i, handled: true } : i));
      if (items.every((i: any) => i?.handled)) {
        if (!(await settle(userId, id, 'done', 'handled'))) return gone;
      }
      await query(`UPDATE muse_cards SET payload = ? WHERE id = ? AND user_id = ?`, [JSON.stringify({ ...card.payload, items }), id, userId]);
      break;
    }
    case 'channel': {
      if (action === 'open') {
        if (!(await settle(userId, id, 'done', 'opened'))) return gone;
      } else if (action === 'dismiss') {
        if (!(await settle(userId, id, 'dismissed', 'dismissed'))) return gone;
        await rememberForMuse(userId, 'The user does not want to connect a chat channel for reminders. Do not suggest it again.');
        const why = museDismissReason(opts.reason);
        if (why) await appendMuseFeedback(userId, `[feedback] chat channel suggestion dismissed by user${reasonSuffix(why)}`);
      } else return bad;
      break;
    }
    case 'settings': {
      const changed = { ok: false, status: 409, error: 'muse_proposal_changed', detail: 'Account or preferences changed. Request a new card.' } as const;
      const managed = (e: MuseControlled) => ({ ok: false, status: 409, error: e.code, detail: e.message } as const);
      const routine = card.payload.routineProposal;
      const config = card.payload.configProposal;
      if (config && (opts.remote || !configVisible(card.payload)))
        return { ok: false, status: 403, error: 'local_only', detail: 'Review on the originating computer and account.' };
      if ((card.payload.cloudProposal || routine || config) && action !== 'dismiss') {
        if (action !== (config ? 'apply_config' : routine ? 'apply_routine' : 'apply_cloud')) return bad;
        if (opts.remote) return { ok: false, status: 403, error: 'local_only', detail: 'Confirm on this computer.' };
        try {
          // Never commit a success receipt before the preference write returns. A crash
          // after the file write leaves a pending card whose old snapshot cannot replay.
          const host = deps().host;
          if (!host.transactionSync) return { ok: false, status: 403, error: 'local_only', detail: 'Local transaction required.' };
          const writeConfig = config && await configConfirmation(card.payload, opts.expected);
          const applied = host.transactionSync(run => {
            const rows = run(
              `UPDATE muse_cards SET status = 'done', result = 'applied', decided_at = ?
               WHERE id = ? AND user_id = ? AND kind = 'settings' AND status = 'pending' AND payload = ? RETURNING id`,
              [Date.now(), id, userId, JSON.stringify(card.payload)],
            );
            if (!rows.length) return false;
            if (writeConfig) writeConfig();
            else {
              const confirm = routine ? confirmedRoutinePatch : confirmedCloudPatch;
              updateMuseConfig(cur => confirm(cur, card.payload));
            }
            return true;
          });
          if (!applied) return gone;
        } catch (e) {
          if (e instanceof MuseControlled) return managed(e);
          if (!(e instanceof ProposalChanged)) throw e;
          return changed;
        }
        const topic = config ? `Muse setting ${config.key}` : routine ? 'Muse routine' : 'Muse cloud preferences';
        await appendMuseFeedback(userId, `[feedback] user confirmed ${topic}.`);
      } else if (action === 'apply') {
        // 再过一遍名单:payload 是这张卡发出时存的,配置可能已经变了,也别信它里面只有这几个键
        const wanted = pickMuseSettings(loadSpecialAgentsConfig().muse, card.payload?.patch || {});
        try {
          if (!(await settleThen(userId, id, 'done', 'applied', () => {
            assertUnmanaged(card.payload?.patch || {}); // 卡上的值恰好等于用户原值也不算改成了
            if (wanted.changes.length || card.payload?.patch?.heartbeatMinutes !== undefined) updateMuseConfig(cur => {
              // An older fixed-interval card cannot silently opt out of cloud management.
              if (card.payload?.patch?.heartbeatMinutes !== undefined && cur.heartbeatMode === 'cloud') throw new ProposalChanged();
              return wanted.patch;
            });
          }))) return gone;
        } catch (e) {
          if (e instanceof MuseControlled) return managed(e);
          if (e instanceof ProposalChanged) return changed;
          throw e;
        }
        await appendMuseFeedback(userId, `[feedback] settings change applied by user: ${wanted.changes.map((c) => `${c.field} → ${JSON.stringify(c.to)}`).join(', ') || 'already in place'}`);
      } else if (action === 'dismiss') {
        if (!(await settle(userId, id, 'dismissed', 'dismissed'))) return gone;
        await appendMuseFeedback(userId, `[feedback] settings change turned down by user: keep things as they are${reasonSuffix(museDismissReason(opts.reason))}`);
      } else return bad;
      break;
    }
    case 'intro': {
      if (action !== 'answer' && action !== 'skip') return bad;
      const answers = introAnswers(opts.answers);
      if (!(await settleThen(userId, id, 'done', action, () => (action === 'answer' ? applyIntro(userId, answers) : undefined)))) return gone;
      await appendMuseFeedback(userId, action === 'answer' ? `[feedback] first-week questions answered: ${JSON.stringify(answers)}` : '[feedback] first-week questions skipped; use the defaults');
      break;
    }
    case 'summary': {
      const items: string[] = Array.isArray(card.payload?.items) ? card.payload.items : [];
      if (action === 'ok') {
        if (!(await settle(userId, id, 'done', 'ok'))) return gone;
        await appendMuseFeedback(userId, '[feedback] two-week summary confirmed by user');
        break;
      }
      const at = Number(opts.index);
      if ((action !== 'edit' && action !== 'remove') || !Number.isInteger(at) || at < 0 || at >= items.length) return bad;
      const text = action === 'edit' ? String(opts.text || '').replace(/\s+/g, ' ').trim().slice(0, 300) : '';
      if (action === 'edit' && !text) return bad;
      if (opts.expected !== items[at]) return gone; // 下标来自点的那一刻的卡面:别的设备改过了,按旧下标会改到另一条
      const next = action === 'edit' ? items.map((x, i) => (i === at ? text : x)) : items.filter((_, i) => i !== at);
      const before = JSON.stringify(card.payload);
      const after = JSON.stringify({ ...card.payload, items: next });
      const moved = await query<any[]>(`UPDATE muse_cards SET payload = ? WHERE id = ? AND user_id = ? AND status = 'pending' AND payload = ? RETURNING id`, [after, id, userId, before]);
      if (!moved?.length) return gone;
      try {
        await editMuseMemory(userId, items[at], text || null);
      } catch (e) {
        // ponytail: 只在卡面还是这一步的结果时退回,不盖别的设备刚成功的改动;那种情形下这一条的卡面与记忆会差一步,两台设备同时改、记忆又写失败才碰得到
        await query(`UPDATE muse_cards SET payload = ? WHERE id = ? AND user_id = ? AND payload = ?`, [before, id, userId, after]);
        throw e;
      }
      if (!next.length && !(await settle(userId, id, 'done', 'ok'))) return gone;
      await appendMuseFeedback(userId, `[feedback] user ${action === 'edit' ? 'corrected' : 'removed'} a line of your two-week summary: "${items[at].slice(0, 120)}"${text ? ` → "${text.slice(0, 120)}"` : ''}`);
      break;
    }
    case 'rule': return decideRuleCard(userId, card, action, gone, bad, museDismissReason(opts.reason));
    default: return bad;
  }
  return { ok: true, card: (await getMuseCard(userId, id)) ?? card };
}
