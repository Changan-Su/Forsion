/**
 * 通道还欠哪些任务一句回话。通道对 run 的跟踪只在内存里,引擎一重启就没了;续跑出来的是另一个 run,没有人订阅它。
 * 所以每条通道任务建 run 时在 `tangu_channel_replies` 记一行,话说出去(或确定不该说)才结清;重启后由
 * ChannelService.settleOwed 照这张表接回还在跑的、补发已经跑完的。
 *
 * 收件人判定的不变量(发错人比不发严重,任何一条不成立或读不出来都不发):
 *  1. 收件人只取自这张表的行:驱动交来入站消息、绑定校验通过之后由通道写入,任何接口都改不到。run.input、会话当前连着谁、
 *     「最近的绑定」都不作数。没有行的 run(升级前建的、桌面里发的)永远不发。
 *  2. 行里记着当时那条绑定的 id。重新接入一律新建绑定、断开只把行置为无效、没有路径把旧行改回有效,peer_id 认主后不再改,
 *     所以「这条绑定仍有效,且用户 / 通道 / 账号 / 联系人逐项相等」= 还是同一次接入的同一个人(recipientStillBound)。
 *     不成立就永久作废,哪怕同一个账号后来又接了回来。
 *  3. 内容只取自这一行的 run,或顺着 resumed_by ↔ resumeOf 双向对得上、且同会话同用户的续跑 run(resolveOwed)。
 *  4. 发出前先认领(claimReply 的 CAS:owed → sending),两个引擎共用一个库也只有一个发得出。进程死在认领之后 = 当作已发:
 *     宁可漏一条,不重复。只有没发、或驱动明说没送达(ok:false)才放回去再试,最多 MAX_ATTEMPTS 次。
 *  5. 补发结果之前、接回来的 run 收到新的审批 / 提问时,都重新核对 2,并要求通道开着、没锁、该账号此刻连着。
 *     核对与发送之间另一个进程改了绑定,这一瞬间拦不住。
 *  6. 联系人按过停止、通道被停用或断开的,行作废,认领中的也作废,不会再被放回去。
 */
import { getOlderThanSql, query } from '../core/db.js';
import { accountChanged } from '../services/cloudAccount.js';
import { SELF_OWNER } from '../services/runOwner.js';
import { MAX_AUTO_RESUMES, runInput } from '../services/runResume.js';
import type { ChannelKind } from './types.js';
import { isGroupPeer } from './groupPeer.js';

/** 一行欠账。run_id 是入站消息建的那个 run,不是续跑出来的。 */
export interface OwedReply {
  run_id: string;
  user_id: string;
  channel: string;
  account_id: string;
  peer_id: string;
  binding_id: string;
  attempts: number;
}

/** 一条回复最多试发几次。 */
export const MAX_ATTEMPTS = 8;
/** 过了这么久就不补发了,行一并清掉。 */
const KEEP_MINUTES = 7 * 24 * 60;

export async function recordOwed(o: Omit<OwedReply, 'attempts'>): Promise<void> {
  await query(
    `INSERT INTO tangu_channel_replies (run_id, user_id, channel, account_id, peer_id, binding_id, state, attempts, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'owed', 0, CURRENT_TIMESTAMP) ON CONFLICT (run_id) DO NOTHING`,
    [o.run_id, o.user_id, o.channel, o.account_id, o.peer_id, o.binding_id],
  );
}

export async function listOwed(channel: ChannelKind): Promise<OwedReply[]> {
  await query(`DELETE FROM tangu_channel_replies WHERE channel = ? AND ${getOlderThanSql('created_at', KEEP_MINUTES)}`, [channel]);
  return query<any[]>(`SELECT * FROM tangu_channel_replies WHERE channel = ? AND state = 'owed' ORDER BY created_at, run_id`, [channel]);
}

type OwedState = 'owed' | 'sending' | 'sent' | 'dropped';
/** 换状态的 CAS,返回是不是由这次换成的。本机 SQLite 的 query 在调用时就执行完,不等返回也已落库。 */
async function move(runId: string, from: OwedState[], to: OwedState): Promise<boolean> {
  const rows = await query<any[]>(`UPDATE tangu_channel_replies SET state = ? WHERE run_id = ? AND state IN (${from.map(() => '?').join(', ')}) RETURNING run_id`, [to, runId, ...from]);
  return Array.isArray(rows) && rows.length > 0;
}
/** 补发前认领。 */
export const claimReply = (runId: string): Promise<boolean> => move(runId, ['owed'], 'sending');
/** 说过了:补发送达,或没重启、由正常的回复说的。 */
export const settleReply = (runId: string): Promise<boolean> => move(runId, ['owed', 'sending'], 'sent');
export const dropReply = (runId: string): Promise<boolean> => move(runId, ['owed', 'sending'], 'dropped');
/** 认领之后没被作废(联系人这时按了停止、通道停用)。 */
export async function stillClaimed(runId: string): Promise<boolean> {
  return (await query<any[]>(`SELECT run_id FROM tangu_channel_replies WHERE run_id = ? AND state = 'sending'`, [runId])).length === 1;
}

export async function dropChannelReplies(channel: ChannelKind): Promise<void> {
  await query(`UPDATE tangu_channel_replies SET state = 'dropped' WHERE channel = ? AND state IN ('owed', 'sending')`, [channel]);
}

/** 认领后没发出去:放回去。tried = 驱动真的发过一次(算一次尝试),否则只是此刻发不了。 */
export async function releaseReply(o: OwedReply, tried: boolean): Promise<void> {
  const attempts = o.attempts + (tried ? 1 : 0);
  await query(`UPDATE tangu_channel_replies SET state = ?, attempts = ? WHERE run_id = ? AND state = 'sending'`, [attempts >= MAX_ATTEMPTS ? 'dropped' : 'owed', attempts, o.run_id]);
}

/** 不变量 2。查询出错时抛出,调用方当「不知道」处理:这次不发,行留着。 */
export async function recipientStillBound(o: OwedReply, multiPeer: boolean): Promise<boolean> {
  if (!multiPeer && isGroupPeer(o.channel, o.peer_id)) return false;
  const rows = await query<any[]>(
    `SELECT id FROM tangu_wechat_bindings
     WHERE id = ? AND user_id = ? AND channel = ? AND account_id = ? AND peer_id = ? AND is_active = TRUE`,
    [o.binding_id, o.user_id, o.channel, o.account_id, o.peer_id],
  );
  return rows.length === 1;
}

export type OwedOutcome =
  /** 还没结局:等启动恢复处理,或在别的引擎进程里跑。 */
  | { state: 'waiting'; runId: string }
  /** 在本进程里排队 / 在跑。 */
  | { state: 'live'; runId: string; agentSlug?: string }
  | { state: 'done'; runId: string; content: string }
  | { state: 'failed'; runId: string; error: string }
  | { state: 'aborted'; runId: string }
  /** 被停下、没有自动续。 */
  | { state: 'not_resumed'; runId: string }
  /** 没有可以发给这个联系人的东西(run 没了、续跑链对不上、换了云端账号)。 */
  | { state: 'gone' };

const readRun = async (id: string): Promise<any> => (await query<any[]>(`SELECT * FROM agent_runs WHERE id = ?`, [id]))[0] ?? null;

/** 不变量 3:这一行的任务现在到哪一步了。 */
export async function resolveOwed(o: OwedReply): Promise<OwedOutcome> {
  let run = await readRun(o.run_id);
  if (!run || run.user_id !== o.user_id || accountChanged(runInput(run))) return { state: 'gone' };
  for (let hop = 0; run.status === 'interrupted' && run.resumed_by && run.resumed_by !== '-'; hop++) {
    const next = await readRun(String(run.resumed_by));
    if (!next) return { state: 'waiting', runId: run.id }; // 认领了、续跑 run 还没建成:启动恢复会补齐
    if (hop >= MAX_AUTO_RESUMES || next.user_id !== o.user_id || next.session_id !== run.session_id || runInput(next).resumeOf !== run.id) return { state: 'gone' };
    run = next;
  }
  const runId = String(run.id);
  switch (run.status) {
    case 'done': return { state: 'done', runId, content: String(runInput({ input: run.result }).content || '') };
    case 'failed': return { state: 'failed', runId, error: String(run.error || '') };
    case 'aborted': return { state: 'aborted', runId };
    case 'interrupted': return run.resumed_by === '-' ? { state: 'not_resumed', runId } : { state: 'waiting', runId };
    default: {
      // 不记持有者的库(非 SQLite)只支持单实例,按本进程的算
      if (run.owner && run.owner !== SELF_OWNER) return { state: 'waiting', runId };
      const slug = runInput(run).agentConfig?.agentSlug;
      return { state: 'live', runId, ...(typeof slug === 'string' ? { agentSlug: slug } : {}) };
    }
  }
}

/** 联系人在续跑接上之前就按了停止:把取消记在 run 上,启动恢复据此收尾、不续。返回是否由这次记下。 */
export async function cancelBeforeResume(runId: string): Promise<boolean> {
  const rows = await query<any[]>(
    `UPDATE agent_runs SET cancel_requested = 'user' WHERE id = ? AND cancel_requested IS NULL AND resumed_by IS NULL AND status IN ('queued', 'running', 'interrupted') RETURNING id`,
    [runId],
  );
  return Array.isArray(rows) && rows.length > 0;
}
