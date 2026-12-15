/**
 * 改 Agent 的 slug(= 文件夹名 = 主键)。只对本地、用户自建的 agent 开放,三类拒绝:
 *   内置(xyra/aria/recita/coding/muse)—— 常量与播种按 slug 认,改了下次启动就长回来;
 *   云同步过的 —— 云端还留着旧 slug 的 config(cloud_sync=true),agentFileSync 的发现逻辑会把旧文件夹再拉回来;
 *   插件播种的(.bundle-origin)—— seedBundleAgents 只看目录存不存在,改了就再播一份。
 * 顺序:所有校验(含在飞 run)先做完,fs.rename 是第一个写动作;之后各处引用尽力改、失败收进 warnings ——
 * 改到一半失败只是旧消息 / 旧会话按「已删 agent」渲染,不会毁文件、也不会留下半个文件夹。
 */
import { promises as fs, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'smol-toml';
import { atomicWriteText } from './builtinBaseline.js';
import { agentsDir, teamsDir } from '../core/tanguHome.js';
import { query } from '../core/db.js';
import { getAgent, libDirOf, listStandIns, isValidSlug, builtinAgentDef, readAgentsMeta, writeAgentsMeta, type NormalAgentDef } from './agentRegistry.js';
import { listTeams, saveTeam } from './teamRegistry.js';
import { loadTriggers, saveTriggers, triggersFile, type MuseTrigger } from '../services/museTriggers.js';
import { getRawSection, updateSection } from '../core/config.js';
import { personaCloudHolds } from './personaCloud.js';
import { BUNDLE_ORIGIN_FILE } from '../plugins/bundles.js';
import { sessionHasActiveRun } from '../services/agentLoop.js';
import { withKeyLock } from '../core/keyLock.js';
import { isStandInSlugShape } from '../contracts/agentSyncRules.js';

export type AgentRenameCode = 'invalid_slug' | 'unchanged' | 'builtin' | 'not_found' | 'exists' | 'cloud_synced' | 'plugin_seeded' | 'busy' | 'unreadable' | 'has_stand_ins' | 'stand_in';

export class AgentRenameError extends Error {
  constructor(public code: AgentRenameCode, public status: number) {
    super(`rename agent failed: ${code}`);
  }
}

/** 纯函数:把会话 agent_config 里指向 old 的引用改成 next;没引用返回 null。 */
export function renameInAgentConfig(cfg: unknown, old: string, next: string): Record<string, unknown> | null {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
  const out: Record<string, unknown> = { ...(cfg as Record<string, unknown>) };
  if (out.soloAgentSlug === old && out.cwd === libDirOf(old)) out.cwd = libDirOf(next);
  let hit = false;
  for (const k of ['agentSlug', 'soloAgentSlug', 'delegateAgentSlug', 'delegatedBy'] as const) if (out[k] === old) { out[k] = next; hit = true; }
  if (Array.isArray(out.groupAgents) && out.groupAgents.includes(old)) { out.groupAgents = out.groupAgents.map((s) => (s === old ? next : s)); hit = true; }
  return hit ? out : null;
}

export async function renameAgent(oldSlug: string, newSlug: string): Promise<{ agent: NormalAgentDef; warnings: string[] }> {
  if (!isValidSlug(oldSlug) || !isValidSlug(newSlug)) throw new AgentRenameError('invalid_slug', 400);
  if (oldSlug === newSlug) throw new AgentRenameError('unchanged', 400);
  if (builtinAgentDef(oldSlug) || builtinAgentDef(newSlug)) throw new AgentRenameError('builtin', 400);
  const cur = await getAgent(oldSlug);
  if (!cur) throw new AgentRenameError('not_found', 404);
  const from = path.join(agentsDir(), oldSlug);
  const to = path.join(agentsDir(), newSlug);
  if (existsSync(to)) throw new AgentRenameError('exists', 409);
  const entries = readdirSync(from);
  // `.cloudsync-<scope>.json` 是跑过一次同步才落的 prev-state;只开过开关没同步过的不算(云端没有它)。
  const held = await personaCloudHolds();
  if (held.has(oldSlug) || held.has(newSlug) || cur.cloudSync || entries.some((f) => /^\.cloudsync-.+\.json$/.test(f) && f !== '.cloudsync-accounts.json')) throw new AgentRenameError('cloud_synced', 409);
  if (entries.includes(BUNDLE_ORIGIN_FILE)) throw new AgentRenameError('plugin_seeded', 409);
  // 分身(agents/standIn.ts)的 slug 由本体 slug 推出、stand_in_of 也指着它:改本体名会让分身全变孤儿(通道里换上全新的空分身)。
  // 第一期不跟着搬,先拒;分身自己也不能改名(改了解析器就找不到它)。
  if (cur.standInOf) throw new AgentRenameError('stand_in', 409);
  if (isStandInSlugShape(newSlug)) throw new AgentRenameError('invalid_slug', 400); // -standin- 的形状留给分身(Codex 评审 #10)
  if ((await listStandIns(oldSlug)).length) throw new AgentRenameError('has_stand_ins', 409);

  const apply = await prepareReferenceMove(oldSlug, newSlug);
  await fs.rename(from, to);
  const warnings = await apply();
  const agent = await getAgent(newSlug);
  if (!agent) throw new AgentRenameError('unreadable', 500);
  return { agent, warnings };
}

export interface ReferenceScope {
  sessions: string[];
  chat_messages: string[];
  pending_approvals: string[];
  inbox_messages: string[];
  teams: string[];
  triggers: string[];
  channels: string[];
  defaultAgent: boolean;
  ordered: boolean;
}

async function strictTriggers(): Promise<MuseTrigger[]> {
  const raw = await fs.readFile(triggersFile(),'utf8').catch(e => {
    if (e.code === 'ENOENT') return '[]';
    throw e;
  });
  const data = JSON.parse(raw);
  if (!Array.isArray(data) || data.some(t => !t || typeof t.id !== 'string' || !t.cond?.type))
    throw new AgentRenameError('unreadable',409);
  return data;
}

async function strictTeam(slug: string) {
  if (!isValidSlug(slug)) throw new AgentRenameError('invalid_slug',409);
  const file = path.join(teamsDir(),slug,'config.toml');
  const data = parse(await fs.readFile(file,'utf8')) as Record<string,any>;
  if (!Array.isArray(data.members) || data.members.some((m:any) => typeof m?.slug !== 'string'))
    throw new AgentRenameError('unreadable',409);
  return {file,data};
}

// Include disabled and uninstalled plugin channels as well as built-in IM.
// Compare again under the config write lock. Never capture channel secrets.
function boundChannels(slug: string): string[] {
  return Object.entries(getRawSection('channels') ?? {})
    .filter(([,value]) => typeof (value as any)?.agentSlug === 'string' && (value as any).agentSlug.trim() === slug)
    .map(([kind]) => kind);
}
const references = {
  chat_messages: ['agent_slug','agent_slug = ?'],
  pending_approvals: ['agent_slug','agent_slug = ?'],
  inbox_messages: ['sender_id', "sender_kind = 'agent' AND sender_id = ?"],
} as const;
type RefTable = keyof typeof references;

// Freeze identifiers before publishing the new built-in. Retrying an interrupted
// migration must not capture later conversations or teams using its old ID.
export async function captureReferences(old: string, next: string): Promise<ReferenceScope> {
  const ids = async (table: RefTable) => (await query<Array<{id:string}>>(
    `SELECT id FROM ${table} WHERE ${references[table][1]}`,[old])).map(r => r.id);
  const teams: string[] = [];
  const entries = await fs.readdir(teamsDir(),{withFileTypes:true}).catch(e => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidSlug(entry.name)) continue;
    const {data} = await strictTeam(entry.name);
    if (data.members.some((m:any) => m.slug === old)) teams.push(entry.name);
  }
  const triggers = (await strictTriggers()).filter(t => t.agentSlug === old ||
    t.actions?.some(a => (a.type === 'agent_run' || a.type === 'send_message') && a.agentSlug === old)).map(t=>t.id);
  const meta = readAgentsMeta();
  return {
    sessions: await affectedSessions(old,next), teams, triggers,
    channels: boundChannels(old),
    chat_messages: await ids('chat_messages'), pending_approvals: await ids('pending_approvals'),
    inbox_messages: await ids('inbox_messages'), defaultAgent: meta.defaultSlug === old, ordered: meta.order.includes(old),
  };
}

export async function busyPersonaSlugs(): Promise<Set<string>> {
  const active = new Set<string>();
  const rows = await query<Array<{ id: string; agent_config: any }>>('SELECT id, agent_config FROM chat_sessions WHERE agent_config IS NOT NULL');
  for (const row of rows) {
    if (!sessionHasActiveRun(row.id)) continue;
    const cfg = typeof row.agent_config === 'string' ? JSON.parse(row.agent_config) : row.agent_config;
    for (const slug of [cfg?.agentSlug,cfg?.soloAgentSlug,cfg?.delegateAgentSlug,cfg?.delegatedBy,...(cfg?.groupAgents ?? [])])
      if (typeof slug === 'string') active.add(slug);
  }
  return active;
}

async function affectedSessions(oldSlug: string, newSlug: string) {
  const rows = await query<Array<{ id: string; agent_config: unknown }>>('SELECT id, agent_config FROM chat_sessions WHERE agent_config IS NOT NULL');
  const sessions: string[] = [];
  for (const r of rows || []) {
    let cfg: unknown;
    try { cfg = typeof r.agent_config === 'string' ? JSON.parse(r.agent_config) : r.agent_config; } catch { throw new AgentRenameError('unreadable', 409); }
    const next = renameInAgentConfig(cfg, oldSlug, newSlug);
    if (next) sessions.push(r.id);
  }
  return sessions;
}

export async function prepareReferenceMove(oldSlug: string, newSlug: string, scope?: ReferenceScope) {
  const sessions = scope?.sessions ?? await affectedSessions(oldSlug,newSlug);
  // ponytail: 只挡「会话里选了它」的在飞 run(run 的 ALS 钉着旧 slug,remember 会写回旧路径);
  // delegate 子 run 不在任何会话配置里,漏网的代价是那一次记忆落回旧文件夹。
  if (sessions.some(id => sessionHasActiveRun(id))) throw new AgentRenameError('busy', 409);

  return async () => {
    const warnings: string[] = [];
    const step = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
      try { await fn(); } catch (e: any) { warnings.push(`${label}: ${e?.message || e}`); }
    };
    const meta = readAgentsMeta();
    // 无条件写:除了改顺序 / 默认,也顺手作废 agentRegistry 的列表缓存。
    if (!scope || scope.ordered || scope.defaultAgent) await step('agents-meta', () => writeAgentsMeta({
      order: meta.order.map(s => s === oldSlug && (!scope || scope.ordered) ? newSlug : s),
      defaultSlug: meta.defaultSlug === oldSlug && (!scope || scope.defaultAgent) ? newSlug : meta.defaultSlug,
    }));
    // 写的是**现读**的存值改名后的结果,不是上面的快照:快照到这里隔着 fs.rename / 写 meta 几次真 I/O,期间会话配置可能被改过
    // (输入区切档、远端改项目路径盖上的 remoteOrigin 标记 —— 盖回快照 = 悄悄抹掉标记 / 放宽审批档)。与路由的配置写同一把锁。
    for (const id of sessions) {
      await step(`session ${id}`, () => withKeyLock(`session:config:${id}`, async () => {
        const [row] = await query<Array<{ agent_config: unknown }>>('SELECT agent_config FROM chat_sessions WHERE id = ?', [id]);
        let fresh: unknown;
        try { fresh = typeof row?.agent_config === 'string' ? JSON.parse(row.agent_config) : row?.agent_config; } catch { throw new AgentRenameError('unreadable',409); }
        const next = renameInAgentConfig(fresh, oldSlug, newSlug);
        if (next) await query('UPDATE chat_sessions SET agent_config = ? WHERE id = ?', [JSON.stringify(next), id]);
      }));
    }
    for (const table of Object.keys(references) as RefTable[]) {
      const [column,condition] = references[table];
      const sql = `UPDATE ${table} SET ${column} = ? WHERE ${condition}`;
      await step(table, async () => {
        if (!scope) return query(sql,[newSlug,oldSlug]);
        const ids = scope[table];
        for (let i=0; i<ids.length; i+=400) {
          const part = ids.slice(i,i+400);
          await query(sql+' AND id IN ('+part.map(()=>'?').join(',')+')',[newSlug,oldSlug,...part]);
        }
      });
    }
    // agent_runs.input 是历史 run 的入参快照,只读证据,不改。
    await step('teams', async () => {
      if (scope) {
        for (const slug of scope.teams) {
          const {file,data} = await strictTeam(slug);
          if (!data.members.some((m:any) => m.slug === oldSlug)) continue;
          for (const m of data.members) if (m.slug === oldSlug) m.slug = newSlug;
          if (data.lead === oldSlug) data.lead = newSlug;
          await atomicWriteText(file,stringify(data));
        }
        return;
      }
      for (const team of await listTeams()) {
        if (!team.members.some((m) => m.slug === oldSlug)) continue;
        const members = team.members.map((m) => (m.slug === oldSlug ? { ...m, slug: newSlug } : m));
        await saveTeam({ slug: team.slug, name: team.name, members, lead: team.lead === oldSlug ? newSlug : team.lead });
      }
    });
    await step('automation', async () => {
      const triggers = scope ? await strictTriggers() : await loadTriggers();
      let touched = false;
      for (const t of triggers) {
        if (scope && !scope.triggers.includes(t.id)) continue;
        if (t.agentSlug === oldSlug) { t.agentSlug = newSlug; touched = true; }
        for (const a of t.actions || []) if ((a.type === 'agent_run' || a.type === 'send_message') && a.agentSlug === oldSlug) { a.agentSlug = newSlug; touched = true; }
      }
      if (touched) await saveTriggers(triggers);
    });
    await step('channels', async () => {
      const kinds = scope?.channels ?? boundChannels(oldSlug);
      if (kinds.length) updateSection('channels', (current: any) => {
        const next = {...current};
        let changed = false;
        for (const kind of kinds) {
          if (!Object.hasOwn(next,kind) || typeof next[kind]?.agentSlug !== 'string' || next[kind].agentSlug.trim() !== oldSlug) continue;
          next[kind] = {...next[kind], agentSlug:newSlug};
          changed = true;
        }
        return changed ? next : undefined;
      });
    });
    return warnings;
  };
}
