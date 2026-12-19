/**
 * 本机 Agent 健康检测(形状与隐私口径见 contracts/agentHealth.ts)。
 *
 * 只读:不调 listAgents / getAgent(它们首访会播种、续做迁移,都是写),直接读目录里的文件;
 * 符号链接一律不跟;读不了记 unknown,不当「没有」。头像只在本机比对出厂图,图片与指纹都不出去。
 * 头像的判法照 agentRegistry.readAgentAvatar(用户在界面上看到什么就报什么)。
 */
import { promises as fs } from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { parse } from 'smol-toml';
import { agentsDir, DEFAULT_AGENT_SLUG } from '../core/tanguHome.js';
import { engineVersion } from '../core/version.js';
import { isStandInSlugShape, RETIRED_BUILTIN_AGENT_SLUGS } from '../contracts/agentSyncRules.js';
import {
  AGENT_HEALTH_VERSION, BUILTIN_AGENT_SLUGS, PERSONA_SLUGS, PERSONAL_COPY_SHAPE_RE, publicAgentSlug,
  type AgentConfigState, type AgentHealthAgent, type AgentHealthReport, type AgentHealthRole, type AgentPortraitState,
  type AgentsMetaState, type DefaultAgentTarget, type PersonaJournalState, type PersonaMarkerState,
} from '../contracts/agentHealth.js';
import { BUILTIN_AVATAR_FILENAME, hasBuiltinAgentAvatar, isLegacyBuiltinAvatar, stockAvatarKind } from './builtinAvatars.js';
import { journalPath, pendingPlan } from './personaJournal.js';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 一次最多看这么多个 Agent 目录(Historian 的不算)。 */
const MAX_AGENT_DIRS = 500;
/** 比对头像时最多读这么大;再大的肯定不是出厂图。 */
const MAX_PORTRAIT_BYTES = 4 * 1024 * 1024;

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

async function readRegular(p: string, max = Infinity): Promise<Buffer | null> {
  const k = await kindOf(p);
  if (k === null) return null;
  if (k !== 'file') throw Object.assign(new Error('not a regular file'), { code: 'EUNKNOWN' });
  const st = await fs.stat(p);
  if (st.size > max) throw Object.assign(new Error('too large'), { code: 'EFBIG' });
  return fs.readFile(p);
}

function roleOf(slug: string, copies: Set<string>): AgentHealthRole {
  if ((BUILTIN_AGENT_SLUGS as readonly string[]).includes(slug)) return 'builtin';
  if (copies.has(slug) || PERSONAL_COPY_SHAPE_RE.test(slug)) return 'personal-copy';
  return 'custom';
}

async function readMeta(root: string): Promise<{ state: AgentsMetaState; defaultSlug?: unknown }> {
  let buf: Buffer | null;
  try { buf = await readRegular(path.join(root, '.meta.json')); } catch { return { state: 'unknown' }; }
  if (buf === null) return { state: 'absent' };
  let doc: unknown;
  try { doc = JSON.parse(buf.toString('utf8')); } catch { return { state: 'unparsable' }; }
  if (!isPlainObject(doc)) return { state: 'not-object' };
  return { state: 'ok', defaultSlug: doc.defaultSlug };
}

async function readMarker(root: string): Promise<{ state: PersonaMarkerState; items: Array<{ slug: string; id: string }> }> {
  let buf: Buffer | null;
  try { buf = await readRegular(path.join(root, '.persona-v2'), 64 * 1024); } catch { return { state: 'unknown', items: [] }; }
  if (buf === null) return { state: 'absent', items: [] };
  const text = buf.toString('utf8').trim();
  if (text === 'new') return { state: 'new', items: [] };
  try {
    const doc = JSON.parse(text);
    if (!isPlainObject(doc) || !Array.isArray(doc.items)) return { state: 'unparsable', items: [] };
    const items = doc.items
      .filter((i: unknown): i is { slug: string; id: string } => isPlainObject(i) && typeof i.slug === 'string' && typeof i.id === 'string')
      .filter((i: { slug: string; id: string }) => (PERSONA_SLUGS as readonly string[]).includes(i.slug) && SLUG_RE.test(i.id));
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
    return pending.file === journalPath(false, true) ? 'pending-v4' : pending.file === journalPath(true) ? 'pending-v3' : 'pending-v2';
  } catch (e) {
    if (errCode(e)) return 'unknown'; // 读文件出错:不知道
    return e instanceof Error && e.message === 'Conflicting persona updates' ? 'conflicting' : 'invalid';
  }
}

async function configOf(dir: string): Promise<{ state: AgentConfigState; doc?: Record<string, unknown> }> {
  let buf: Buffer | null;
  try { buf = await readRegular(path.join(dir, 'config.toml'), 1024 * 1024); } catch { return { state: 'unknown' }; }
  if (buf === null) return { state: 'missing' };
  try {
    const doc = parse(new TextDecoder('utf-8', { fatal: true }).decode(buf));
    return { state: 'ok', doc };
  } catch {
    return { state: 'unparsable' };
  }
}

async function portraitOf(slug: string, dir: string, doc: Record<string, unknown>): Promise<AgentPortraitState> {
  const avatar = typeof doc.avatar === 'string' ? doc.avatar.trim() : '';
  if (!avatar) {
    const removed = await kindOf(path.join(dir, '.avatar-removed'));
    if (removed === 'unknown') return 'unknown';
    if (removed) return 'removed';
    // 同 agentRegistry 读系统 Muse:没写头像时显示出厂形象。
    return slug === 'muse' && doc.created_by === 'system' ? 'builtin-new' : 'none';
  }
  const rel = avatar.includes('/') ? avatar : path.join('Library', avatar);
  const file = path.resolve(dir, rel);
  const inside = path.relative(dir, file);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return 'unreadable';
  let bytes: Buffer | null;
  try { bytes = await readRegular(file, MAX_PORTRAIT_BYTES); } catch (e) { return errCode(e) === 'EFBIG' ? 'custom' : 'unreadable'; }
  if (bytes === null) {
    // 老的虚拟出厂引用没有文件,界面照样显示出厂形象。
    const stockReference = avatar === BUILTIN_AVATAR_FILENAME || avatar === 'avatar.jpg';
    return stockReference && hasBuiltinAgentAvatar(slug) ? 'builtin-new' : 'file-missing';
  }
  const stock = stockAvatarKind(bytes);
  if (stock === 'current') return 'builtin-new';
  if (stock === 'legacy') return avatar === 'avatar.jpg' && isLegacyBuiltinAvatar(slug, bytes) ? 'builtin-new' : 'legacy-stock';
  return 'custom';
}

async function defaultTarget(root: string, slug: string): Promise<DefaultAgentTarget> {
  if (RETIRED_BUILTIN_AGENT_SLUGS.includes(slug)) return 'retired';
  if (isStandInSlugShape(slug)) return 'stand-in';
  const k = await kindOf(path.join(root, slug));
  if (k === 'unknown') return 'unknown';
  return k === 'dir' ? 'exists' : 'dir-missing';
}

export async function collectAgentHealth(now = new Date()): Promise<AgentHealthReport> {
  const root = agentsDir();
  const report: AgentHealthReport = {
    v: AGENT_HEALTH_VERSION, checkedAt: now.toISOString(), engine: engineVersion(),
    dir: 'ok', meta: 'unknown',
    defaultAgent: { slug: null, role: 'unknown', target: 'unknown', explicit: false },
    migration: { marker: 'unknown', choices: [], journal: 'unknown', backups: null },
    agents: [], custom: { total: 0, configBad: 0, portraitBad: 0 },
  };
  let entries: Dirent[];
  try {
    if ((await kindOf(root)) === 'unknown') throw Object.assign(new Error('linked agents folder'), { code: 'ELINK' });
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (e) {
    if (isMissing(e)) entries = []; // 还没建过 Agent 目录(首次启动前):各项照常算,都是空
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
    const explicit = raw !== undefined && raw !== null;
    report.defaultAgent.explicit = explicit;
    if (explicit && (typeof raw !== 'string' || !SLUG_RE.test(raw))) {
      report.defaultAgent.target = 'invalid';
    } else {
      const slug = explicit ? (raw as string) : DEFAULT_AGENT_SLUG;
      const role = roleOf(slug, copies);
      report.defaultAgent.role = role;
      report.defaultAgent.slug = role === 'custom' ? null : publicAgentSlug(slug);
      report.defaultAgent.target = await defaultTarget(root, slug);
    }
  }

  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && SLUG_RE.test(e.name) && !e.name.startsWith('historian-') && !isStandInSlugShape(e.name))
    .map((e) => e.name)
    .sort();
  if (dirs.length > MAX_AGENT_DIRS) report.truncated = true;
  const rows: AgentHealthAgent[] = [];
  for (const slug of dirs.slice(0, MAX_AGENT_DIRS)) {
    const dir = path.join(root, slug);
    const config = await configOf(dir);
    const portrait: AgentPortraitState = config.doc ? await portraitOf(slug, dir, config.doc).catch(() => 'unknown' as const) : 'unknown';
    const role = roleOf(slug, copies);
    if (role === 'custom') {
      report.custom.total++;
      if (config.state === 'missing' || config.state === 'unparsable') report.custom.configBad++;
      if (portrait === 'file-missing' || portrait === 'unreadable') report.custom.portraitBad++;
      continue;
    }
    rows.push({ slug: publicAgentSlug(slug), role, config: config.state, portrait });
  }
  report.agents = rows;
  return report;
}
