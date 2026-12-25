/**
 * 本机 Agent 健康检测(形状与隐私口径见 contracts/agentHealth.ts)。
 *
 * 只读:不调 listAgents / getAgent(它们首访会播种、续做迁移,都是写),直接读目录里的文件;
 * 符号链接一律不跟;读不了记 unknown,不当「没有」。头像只在本机比对出厂图,图片与指纹都不出去。
 * 头像的判法照 agentRegistry.readAgentAvatar(用户在界面上看到什么就报什么)。
 */
import { promises as fs, constants as fsc } from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { parse } from 'smol-toml';
import { agentsDir, DEFAULT_AGENT_SLUG } from '../core/tanguHome.js';
import { engineVersion } from '../core/version.js';
import { isStandInSlugShape, RETIRED_BUILTIN_AGENT_SLUGS } from '../contracts/agentSyncRules.js';
import {
  AGENT_HEALTH_VERSION, BUILTIN_AGENT_SLUGS, PERSONA_SLUGS, publicAgentSlug,
  type AgentConfigState, type AgentHealthAgent, type AgentHealthReport, type AgentHealthRole, type AgentPortraitState,
  type AgentsMetaState, type DefaultAgentTarget, type PersonaJournalState, type PersonaMarkerState,
} from '../contracts/agentHealth.js';
import { BUILTIN_AVATAR_FILENAME, hasBuiltinAgentAvatar, isLegacyBuiltinAvatar, stockAvatarKind } from './builtinAvatars.js';
import { builtinAgentDef, parseAgentConfig } from './agentRegistry.js';
import { hasCurrentPersona } from './personaIdentity.js';
import { journalPath, pendingPlan } from './personaJournal.js';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 一次最多看这么多个 Agent 目录(Historian 的不算)。 */
const MAX_AGENT_DIRS = 500;
/** 比对头像时最多读这么大;再大的肯定不是出厂图。 */
const MAX_PORTRAIT_BYTES = 4 * 1024 * 1024;
/** 不跟链接打开(Windows 没有这个标志,那边靠打开后的 fstat 判);非阻塞打开,FIFO 不会卡住。 */
const OPEN_FLAGS = fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0);

const errCode = (e: unknown): string | undefined => {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]{1,20}$/.test(code) ? code : undefined;
};
const isMissing = (e: unknown): boolean => errCode(e) === 'ENOENT' || errCode(e) === 'ENOTDIR';
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 存在且不是符号链接 → 'file' / 'dir';不存在 → null;读不了 / 是链接 → 'unknown'。 */
async function kindOf(p: string): Promise<'file' | 'dir' | null | 'unknown'> {
  try {
    const st = await fs.lstat(p);
    if (st.isSymbolicLink()) return 'unknown';
    return st.isDirectory() ? 'dir' : 'file';
  } catch (e) {
    return isMissing(e) ? null : 'unknown';
  }
}

/** 读一个普通文件:不存在 = null;是链接 / 不是普通文件 / 太大 = 抛(带 code)。先检查再打开、打开后再按句柄核一遍(中间被换掉也读不到别处)。 */
async function readRegular(p: string, max = 1024 * 1024): Promise<Buffer | null> {
  const k = await kindOf(p);
  if (k === null) return null;
  if (k !== 'file') throw Object.assign(new Error('not a regular file'), { code: 'EUNKNOWN' });
  const fh = await fs.open(p, OPEN_FLAGS);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'EUNKNOWN' });
    if (st.size > max) throw Object.assign(new Error('too large'), { code: 'EFBIG' });
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await fh.read(buf, 0, st.size, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

function roleOf(slug: string, copies: Set<string>): AgentHealthRole {
  if ((BUILTIN_AGENT_SLUGS as readonly string[]).includes(slug)) return 'builtin';
  if (copies.has(slug)) return 'personal-copy';
  return 'custom';
}

async function readMeta(root: string): Promise<{ state: AgentsMetaState; defaultSlug?: unknown }> {
  let buf: Buffer | null;
  try { buf = await readRegular(path.join(root, '.meta.json'), 256 * 1024); } catch { return { state: 'unknown' }; }
  if (buf === null) return { state: 'absent' };
  let doc: unknown;
  try { doc = JSON.parse(buf.toString('utf8')); } catch { return { state: 'unparsable' }; }
  if (!isPlainObject(doc)) return { state: 'not-object' };
  return { state: 'ok', defaultSlug: Object.hasOwn(doc, 'defaultSlug') ? doc.defaultSlug : undefined };
}

async function readMarker(root: string): Promise<{ state: PersonaMarkerState; items: Array<{ slug: string; id: string }> }> {
  let buf: Buffer | null;
  try { buf = await readRegular(path.join(root, '.persona-v2'), 64 * 1024); } catch { return { state: 'unknown', items: [] }; }
  if (buf === null) return { state: 'absent', items: [] };
  const text = buf.toString('utf8').trim();
  if (text === 'new') return { state: 'new', items: [] };
  try {
    const doc = JSON.parse(text);
    if (!isPlainObject(doc) || doc.version !== 2 || !Array.isArray(doc.items)) return { state: 'unparsable', items: [] };
    const items: Array<{ slug: string; id: string }> = [];
    for (const i of doc.items) {
      // 形状不对的一条就算整份不认(不当「做完了」报):引擎写的只会是这个形状
      if (!isPlainObject(i) || typeof i.slug !== 'string' || typeof i.id !== 'string' || !(PERSONA_SLUGS as readonly string[]).includes(i.slug) || !SLUG_RE.test(i.id)) return { state: 'unparsable', items: [] };
      if (items.some((x) => x.slug === i.slug || x.id === i.id)) return { state: 'unparsable', items: [] };
      items.push({ slug: i.slug, id: i.id });
    }
    return { state: 'done', items };
  } catch {
    return { state: 'unparsable', items: [] };
  }
}

async function readJournal(root: string): Promise<PersonaJournalState> {
  try {
    const pending = await pendingPlan();
    if (!pending) return 'none';
    const dir = await kindOf(path.join(root, pending.dir));
    if (dir === 'unknown') return 'unknown';
    if (dir !== 'dir') return 'backup-missing';
    if (pending.file === journalPath(false, true) || pending.file === journalPath(false, 'jpeg')) return 'pending-v4';
    return pending.file === journalPath(true) ? 'pending-v3' : 'pending-v2';
  } catch (e) {
    if (errCode(e)) return 'unknown'; // 读文件出错:不知道
    return e instanceof Error && e.message === 'Conflicting persona updates' ? 'conflicting' : 'invalid';
  }
}

async function configOf(dir: string): Promise<{ state: AgentConfigState; config?: { raw: string; doc: Record<string, unknown> } }> {
  let buf: Buffer | null;
  try { buf = await readRegular(path.join(dir, 'config.toml'), 1024 * 1024); } catch { return { state: 'unknown' }; }
  if (buf === null) return { state: 'missing' };
  try {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { state: 'ok', config: { raw, doc: parse(raw) } };
  } catch {
    return { state: 'unparsable' };
  }
}

async function portraitOf(slug: string, dir: string, { raw, doc }: { raw: string; doc: Record<string, unknown> }): Promise<AgentPortraitState> {
  const current = async () => {
    const stock = builtinAgentDef(slug);
    if (!stock) return false;
    const soul = await readRegular(path.join(dir, 'SOUL.md'));
    return !!soul && hasCurrentPersona(parseAgentConfig(slug, raw, soul.toString('utf8')), stock);
  };
  const avatar = typeof doc.avatar === 'string' ? doc.avatar : ''; // 不 trim:注册表按原值取文件
  if (!avatar) {
    const removed = await kindOf(path.join(dir, '.avatar-removed'));
    if (removed === 'unknown') return 'unknown';
    if (removed) return 'removed';
    return slug === 'muse' && doc.created_by === 'system' && await current() ? 'builtin-new' : 'none';
  }
  const rel = avatar.includes('/') ? avatar : path.join('Library', avatar);
  const file = path.resolve(dir, rel);
  const inside = path.relative(dir, file);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return 'unreadable';
  // 中间的目录(Library …)也不许是链接:链出去的文件不读
  const parts = inside.split(path.sep).slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const k = await kindOf(path.join(dir, ...parts.slice(0, i)));
    if (k === 'unknown' || k === 'file') return 'unreadable';
    if (k === null) break; // 中间目录不在:下面按文件不在判
  }
  let bytes: Buffer | null;
  try { bytes = await readRegular(file, MAX_PORTRAIT_BYTES); } catch (e) { return errCode(e) === 'EFBIG' ? 'custom' : 'unreadable'; }
  if (bytes === null) {
    // 老的虚拟出厂引用没有文件,界面照样显示出厂形象。
    if (!hasBuiltinAgentAvatar(slug)) return 'file-missing';
    if (avatar === BUILTIN_AVATAR_FILENAME) return 'builtin-new';
    if (avatar !== 'avatar.jpg') return 'file-missing';
    if (await current()) return 'builtin-new';
    return slug === 'muse' ? 'file-missing' : 'legacy-stock';
  }
  const stock = stockAvatarKind(bytes);
  if (stock === 'current') return 'builtin-new';
  if (stock === 'legacy') return avatar === 'avatar.jpg' && isLegacyBuiltinAvatar(slug, bytes) && await current() ? 'builtin-new' : 'legacy-stock';
  return 'custom';
}

async function defaultTarget(root: string, slug: string): Promise<DefaultAgentTarget> {
  if (RETIRED_BUILTIN_AGENT_SLUGS.includes(slug)) return 'retired';
  if (isStandInSlugShape(slug)) return 'stand-in';
  const k = await kindOf(path.join(root, slug));
  if (k === 'unknown') return 'unknown';
  return k === 'dir' ? 'exists' : 'dir-missing';
}

async function agentState(root: string, slug: string): Promise<{ config: AgentConfigState; portrait: AgentPortraitState }> {
  const dir = path.join(root, slug);
  const k = await kindOf(dir);
  if (k !== 'dir') return { config: 'unknown', portrait: 'unknown' };
  const { state, config } = await configOf(dir);
  const portrait: AgentPortraitState = config ? await portraitOf(slug, dir, config).catch(() => 'unknown' as const) : 'unknown';
  return { config: state, portrait };
}

export async function collectAgentHealth(now = new Date()): Promise<AgentHealthReport> {
  const root = agentsDir();
  const report: AgentHealthReport = {
    v: AGENT_HEALTH_VERSION, checkedAt: now.toISOString(), engine: engineVersion(),
    dir: 'ok', meta: 'unknown',
    defaultAgent: { slug: null, role: 'unknown', target: 'unknown', explicit: false, config: 'unknown', portrait: 'unknown' },
    migration: { marker: 'unknown', choices: [], journal: 'unknown', backups: null },
    agents: [], custom: { total: 0, configBad: 0, portraitBad: 0, unknown: 0 },
  };
  let entries: Dirent[];
  try {
    if ((await kindOf(root)) === 'unknown') throw Object.assign(new Error('linked agents folder'), { code: 'ELINK' });
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (e) {
    if (errCode(e) === 'ENOENT') entries = []; // 还没建过 Agent 目录(首次启动前):各项照常算,都是空
    else {
      report.dir = 'unreadable';
      const code = errCode(e);
      if (code) report.dirError = code;
      return report;
    }
  }

  const marker = await readMarker(root);
  const copies = new Set(marker.items.filter((i) => i.id !== i.slug).map((i) => i.id));
  report.migration.marker = marker.state;
  report.migration.choices = marker.items.map((i) => ({
    slug: i.slug, mode: i.id === i.slug ? 'direct' as const : 'personal' as const, id: i.id === i.slug ? i.slug : publicAgentSlug(i.id),
  }));
  report.migration.journal = await readJournal(root);
  report.migration.backups = entries.filter((e) => e.isDirectory() && /^\.persona-backup-/.test(e.name)).length;

  const meta = await readMeta(root);
  report.meta = meta.state;
  if (meta.state === 'ok' || meta.state === 'absent') {
    const raw = meta.state === 'ok' ? meta.defaultSlug : undefined;
    const explicit = raw !== undefined; // 写了 null 也算写过(非法),不当没选过
    report.defaultAgent.explicit = explicit;
    if (explicit && (typeof raw !== 'string' || !SLUG_RE.test(raw))) {
      report.defaultAgent.target = 'invalid';
    } else {
      const slug = explicit ? (raw as string) : DEFAULT_AGENT_SLUG;
      const role = roleOf(slug, copies);
      report.defaultAgent.role = role;
      report.defaultAgent.slug = role === 'custom' ? null : publicAgentSlug(slug);
      report.defaultAgent.target = await defaultTarget(root, slug);
      if (report.defaultAgent.target === 'exists') Object.assign(report.defaultAgent, await agentState(root, slug));
    }
  }

  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && SLUG_RE.test(e.name) && !e.name.startsWith('historian-') && !isStandInSlugShape(e.name))
    .map((e) => e.name)
    .sort();
  // 内置与副本先看完(它们是这份报告要盯的),上限只截自建的
  const known = dirs.filter((s) => roleOf(s, copies) !== 'custom');
  const custom = dirs.filter((s) => roleOf(s, copies) === 'custom');
  if (custom.length > MAX_AGENT_DIRS) report.truncated = true;
  const rows: AgentHealthAgent[] = [];
  for (const slug of [...known, ...custom.slice(0, MAX_AGENT_DIRS)]) {
    const { config, portrait } = await agentState(root, slug);
    const role = roleOf(slug, copies);
    if (role === 'custom') {
      report.custom.total++;
      if (config === 'missing' || config === 'unparsable') report.custom.configBad++;
      if (portrait === 'file-missing' || portrait === 'unreadable') report.custom.portraitBad++;
      if (config === 'unknown' || (config === 'ok' && portrait === 'unknown')) report.custom.unknown++;
      continue;
    }
    rows.push({ slug: publicAgentSlug(slug), role, config, portrait });
  }
  report.agents = rows;
  return report;
}
