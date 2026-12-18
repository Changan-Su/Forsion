/**
 * 收件箱广播拉取调度器:定期从 Forsion 云端拉服务端广播,落进本地 inbox_messages(sender='forsion')。
 *
 * 只在本地形态(hostExec)且装配了 brain.inbox seam(httpBrain,即配置了 TANGU_CLOUD_URL+TOKEN)时启动;
 * 云端 worker / 微服务进程 no-op。
 *
 * 游标 = 本地 MAX(created_at) WHERE origin_broadcast_id IS NOT NULL(零额外状态;**含软删行**——
 * 用户删了广播不等于没拉过,软删行继续锚住游标与去重,防止下轮把它复活)。created_at 存服务端
 * to_char 微秒原文,原样回传 since,服务端自己跟自己严格 `>` 比较,零时区换算、零重发。
 */
import { v4 as uuidv4 } from 'uuid';
import { deps } from '../seams/runtime.js';
import { query } from '../core/db.js';
import { forwardInboxToChannels } from '../channels/forward.js';
import { broadcastKind } from './inboxCategory.js';

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

const POLL_MS = 5 * 60_000;

function isLocal(): boolean {
  try { return !!deps().profile.capabilities.hostExec; } catch { return false; }
}
function seam() {
  try { return deps().brain.inbox; } catch { return undefined; }
}
/** ponytail: 与 muse.museUserId 同款取法;config.json 自定义 userId 且未设 env 时会落错行(muse 同病,一起修)。 */
function pullUserId(): string {
  return process.env.TANGU_USER_ID || 'local';
}

/** 服务端定向投递的审批提醒(unit-hub POST /units/:id/attention → thread {kind:'approval', …})。脏 JSON 按不是。 */
function isApprovalThread(thread: string | null): boolean {
  if (!thread) return false;
  try { return JSON.parse(thread)?.kind === 'approval'; } catch { return false; }
}

/** 拉一轮广播(手动 POST /agent/inbox/pull 复用)。返回本轮新落库条数(不含当场软删的审批提醒)。 */
export async function pullBroadcastsOnce(userId: string): Promise<{ added: number }> {
  const s = seam();
  if (!s) return { added: 0 };
  let added = 0;
  // 整轮性质在首页判定一次:首拉基准(游标为空)的**全部分页**都不转发通道——
  // 游标在页间推进,若逐页判会把第 2 页起的历史广播误判成增量而转发轰炸。
  let baselinePull: boolean | null = null;
  // 翻页护栏:单轮最多 5×200 条;积压更多留给下个 tick,防病态同游标死循环。
  for (let page = 0; page < 5; page++) {
    const curRows = await query<any[]>(
      `SELECT MAX(created_at) AS cursor FROM inbox_messages WHERE user_id = ? AND origin_broadcast_id IS NOT NULL`,
      [userId],
    );
    const rawCursor = curRows?.[0]?.cursor;
    // PG host 回 Date、SQLite 回字符串;服务端契约要「原文」,Date 已失真但仅在云端形态出现(此处恒本地 SQLite)。
    const since = rawCursor == null ? undefined : String(rawCursor);
    if (baselinePull === null) baselinePull = since === undefined;
    const rows = await s.listBroadcasts(since);
    if (!rows.length) break;
    for (const b of rows) {
      if (!b?.id || !b?.created_at) continue; // 脏行防御
      const dup = await query<any[]>(
        `SELECT 1 AS x FROM inbox_messages WHERE user_id = ? AND origin_broadcast_id = ? LIMIT 1`,
        [userId, b.id],
      );
      if (dup?.length) continue;
      // 附件物品:服务端 JSON 原文包一层 {items, claimed, requires?}(claimed 之后由 claim 路由本地翻真;
      // requires=领取条件,只给阅读面板展示,裁决在服务端);脏 JSON 按无附件 / 无条件。
      let attachments: string | null = null;
      if (b.attachments) {
        let requires: unknown;
        try { requires = b.claim_requirements ? JSON.parse(String(b.claim_requirements)) : undefined; } catch { /* 脏行:不展示 */ }
        try {
          attachments = JSON.stringify({
            items: JSON.parse(String(b.attachments)), claimed: !!b.claimed,
            ...(requires && typeof requires === 'object' && !Array.isArray(requires) ? { requires } : {}),
          });
        } catch { /* 脏行防御 */ }
      }
      // 无 conflict target 的 ON CONFLICT DO NOTHING:SQLite/PGlite/PG 同一写法合法,兜并发重复。
      const rowId = uuidv4();
      // thread 原文照抄(服务端已是 JSON 串;非串 / 脏值按无线程)——解析与信任裁决在读端 routes/inbox.ts。
      const thread = typeof b.thread === 'string' && b.thread ? b.thread : null;
      // 审批提醒(P1 · K3,thread.kind==='approval'):是执行设备自己投给手机的「这台电脑上有 Agent 在等你」,桌面收自己的提醒没有意义。
      // 照样落库但**当场软删**:软删行仍是去重锚与游标(不写就每 5 分钟重拉同几行);不计 added、不转通道。
      const hidden = isApprovalThread(thread);
      await query(
        `INSERT INTO inbox_messages (id, user_id, title, body, title_en, body_en, sender_kind, sender_id, origin_broadcast_id, broadcast_kind, attachments, expires_at, thread, created_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, 'server', 'forsion', ?, ?, ?, ?, ?, ?, ${hidden ? 'CURRENT_TIMESTAMP' : 'NULL'}) ON CONFLICT DO NOTHING`,
        [rowId, userId, String(b.title || '').slice(0, 500), String(b.body || ''), b.title_en ? String(b.title_en).slice(0, 500) : null, b.body_en ? String(b.body_en) : null, b.id, broadcastKind(b.kind), attachments, b.expires_at ? String(b.expires_at) : null, thread, String(b.created_at)],
      );
      // codex#12:定时 tick 与手动 pull 并发时两边都过了前置 dup 查——落库赢家才计数/转发,
      // 输家的 ON CONFLICT 静默吞掉,不能再 added++/二次推通道。
      const won = await query<any[]>(
        `SELECT 1 AS x FROM inbox_messages WHERE id = ? LIMIT 1`,
        [rowId],
      );
      if (!won?.length) continue;
      if (hidden) continue;
      added++;
      // 通道转发:首拉基准(整轮,含后续分页)不转发,防历史广播轰炸;之后的增量轮才推。
      if (!baselinePull) {
        forwardInboxToChannels({ userId, title: String(b.title || ''), body: String(b.body || ''), senderKind: 'server', senderId: 'forsion' });
      }
    }
    if (rows.length < 200) break; // 未满页=已到头
  }
  return { added };
}

/** 当前的轮询间隔:平时 POLL_MS;这份凭据被拒(401)时每轮翻倍,最长 MAX_BACKOFF_MS,拉成功一次就回到 POLL_MS。 */
let delay = POLL_MS;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;
/** 拒绝的是凭据本身(没有登录、或凭据的使用范围不含这条接口):下一轮照样会拒 */
const refused = (e: any): boolean => /\s401$/.test(String(e?.message ?? ''));

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await pullBroadcastsOnce(pullUserId());
    delay = POLL_MS;
  } catch (e: any) {
    // 静默策略:单行日志,不抛、不打扰用户。凭据被拒时拉长间隔,同一段连续被拒只记第一次 —— 不然每 5 分钟一行刷满日志
    const first = !refused(e) || delay === POLL_MS;
    if (refused(e)) delay = Math.min(delay * 2, MAX_BACKOFF_MS);
    if (first) try { deps().host.log(`[inbox] pull failed: ${e?.message || e}${refused(e) ? ' (backing off)' : ''}`); } catch { /* 日志失败也不抛 */ }
  } finally {
    running = false;
  }
}

function schedule(ms: number): void {
  timer = setTimeout(() => {
    void tick().finally(() => { if (timer) schedule(delay); });
  }, ms);
  (timer as any).unref?.();
}

/** 启动广播拉取(幂等)。开机 15s 后首拉,之后每轮按 delay(平时 5 分钟)。 */
export function startInboxPull(): void {
  if (timer) return;
  if (!isLocal()) return;
  if (!seam()) return;
  delay = POLL_MS;
  schedule(15_000);
}

export function stopInboxPull(): void {
  if (timer) { clearTimeout(timer); timer = null; }
}
