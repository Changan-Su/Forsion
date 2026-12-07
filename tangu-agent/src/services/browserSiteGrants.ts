/**
 * 按网站放行(12-07 用户定)。
 *
 * Tangu 在用户**自己的**标签上点击 / 输入 / 按键 / 后退时要批(approvals.ts 的 userBrowser);审批卡上多一个
 * 「允许 <网站>」,点了就记在本机,之后这个网站上的这几样动作不再问。设置 › 浏览器控制 里列出,可逐个撤销。
 * - 按 origin(协议 + 主机 + 端口)记:mail.example.com 不含 docs.example.com,http 与 https 分开。
 * - 页内执行 JS(browser_console)不在内:用户定照旧每次问(见 browserTools.SITE_GRANT_ACTIONS)。
 * - 一直有效,直到用户在设置里撤掉(用户定)。
 * - 读失败 ≠ 空:文件在、但读不了或格式不对 → 当「不知道」:一律不放行(白名单读失败按拒绝),也不写回覆盖
 *   (CLAUDE.md「读写用户数据」)。
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { tanguHome } from '../core/tanguHome.js';

const FILE = 'browser-sites.json';

export interface SiteGrant { origin: string; grantedAt: string }
interface Store { version: 1; sites: SiteGrant[] }

const filePath = (): string => path.join(tanguHome(), FILE);

/** 网址 → 放行用的网站键(origin)。只认 http / https、不带账号密码;别的(chrome://、file:、读不出来)→ null。 */
export function siteOf(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null;
  try {
    const u = new URL(url);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null;
    return u.origin;
  } catch { return null; }
}

type Read = { ok: true; store: Store } | { ok: false; error: string };

async function readStore(): Promise<Read> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath(), 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return { ok: true, store: { version: 1, sites: [] } };
    return { ok: false, error: `cannot read ${FILE}: ${e?.code || e?.message || e}` };
  }
  try {
    const j = JSON.parse(raw);
    const valid = j && j.version === 1 && Array.isArray(j.sites)
      && j.sites.every((s: any) => s && typeof s.origin === 'string' && siteOf(s.origin) === s.origin && typeof s.grantedAt === 'string');
    if (!valid) return { ok: false, error: `${FILE} is not in the expected format` };
    return { ok: true, store: { version: 1, sites: j.sites.map((s: any) => ({ origin: s.origin, grantedAt: s.grantedAt })) } };
  } catch {
    return { ok: false, error: `${FILE} is not valid JSON` };
  }
}

/** 同一进程里的写一个接一个(读改写不交错)。 */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

async function writeStore(store: Store): Promise<void> {
  const file = filePath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  try { await fs.rename(tmp, file); } catch (e) { await fs.rm(tmp, { force: true }); throw e; }
}

/** 这个网站放行过没有。读不了 → false(问用户)。 */
export async function isSiteGranted(origin: string): Promise<boolean> {
  const r = await readStore();
  if (!r.ok) { console.warn(`[browser-sites] ${r.error}; treating no site as allowed`); return false; }
  return r.store.sites.some((s) => s.origin === origin);
}

export async function listSiteGrants(): Promise<{ ok: true; sites: SiteGrant[] } | { ok: false; error: string }> {
  const r = await readStore();
  return r.ok ? { ok: true, sites: r.store.sites } : r;
}

/** 记下放行。文件读不了时不写(不能拿空列表盖掉它),抛错由调用方记日志 —— 这一次的批准照样有效。 */
export function grantSite(origin: string, now: Date = new Date()): Promise<void> {
  return serial(async () => {
    if (siteOf(origin) !== origin) throw new Error(`not a site origin: ${origin}`);
    const r = await readStore();
    if (!r.ok) throw new Error(r.error);
    if (r.store.sites.some((s) => s.origin === origin)) return;
    await writeStore({ version: 1, sites: [...r.store.sites, { origin, grantedAt: now.toISOString() }] });
  });
}

/** 撤销。返回撤掉了没有(本来就不在 → false)。文件读不了 → 抛错。 */
export function revokeSite(origin: string): Promise<boolean> {
  return serial(async () => {
    const r = await readStore();
    if (!r.ok) throw new Error(r.error);
    const rest = r.store.sites.filter((s) => s.origin !== origin);
    if (rest.length === r.store.sites.length) return false;
    await writeStore({ version: 1, sites: rest });
    return true;
  });
}
