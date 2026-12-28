/**
 * What the engine needs from its host to give an account a remote sandbox: someone who may start one, keep it alive and
 * remove it, and who keeps the saved files. The engine never holds the service's key, a device credential or a sign-in.
 *
 * Every call names the account; the host decides whether it is allowed one. `seq` goes up each time the sandbox is opened,
 * and everything that changes state carries it, so an engine that was replaced cannot save over its successor.
 */
export interface Machine { sandboxId: string; domain: string; accessToken: string; trafficToken: string; sandboxUrl?: string }
export interface Budget { reached: 'daily' | 'monthly' | 'stopped' | null; dayLeftSec: number; monthLeftSec: number; dailyMinutes: number }
export type HostStatus = { enrolled: false } | { enrolled: true; enrollment: number; open: boolean; latestRevision: number; savedAt: string | null; budget: Budget };
export interface Opened {
  seq: number; enrollment: number; reattached: boolean;
  /** Which revision this sandbox was filled from; null = never completely filled, so nothing in it may be saved. */
  restoredRevision: number | null;
  latestRevision: number; savedAt: string | null; openedAt: string; expiresAt: string; machine: Machine; budget: Budget;
}
export interface SaveRequest { saveId: string; base: number; manifest: string; entries: number; digest: string; reason: string; report: unknown }

export interface AccountSandboxHost {
  status(user: string): Promise<HostStatus>;
  open(user: string): Promise<Opened>;
  restored(user: string, seq: number, revision: number): Promise<void>;
  extend(user: string, seq: number, purpose: 'use' | 'save'): Promise<{ expiresAt: string; stopAt: string | null; budget: Budget }>;
  manifest(user: string, revision?: number): Promise<{ revision: number; entries: number; digest: string; manifest: string }>;
  downloads(user: string, keys: string[]): Promise<Array<{ key: string; url: string }>>;
  beginSave(user: string, seq: number, save: SaveRequest): Promise<{ missing: string[]; revision?: number }>;
  uploads(user: string, seq: number, saveId: string, keys: string[]): Promise<Array<{ key: string; url: string; headers: Record<string, string> }>>;
  /** `remaining` = not everything has been checked yet; ask again. The same id always answers with the same revision. */
  commit(user: string, seq: number, saveId: string): Promise<{ revision: number; savedAt: string; removed: number } | { remaining: number }>;
  close(user: string, seq: number, revision: number): Promise<void>;
}

/** `code` is the host's own; 'UNREACHABLE' = no answer, so what happened there is unknown. */
export class HostError extends Error {
  constructor(readonly code: string, message: string, readonly status = 0, readonly extra: Record<string, unknown> = {}) { super(message); this.name = 'HostError'; }
}

export const HOST_URL_ENV = 'TANGU_ACCOUNT_SANDBOX_URL';
export const HOST_TOKEN_ENV = 'TANGU_ACCOUNT_SANDBOX_TOKEN';
export const URL_BATCH = 500;

/** Reads the two variables and removes them, so no child process and no later code finds the credential in the environment. */
export function hostFromEnv(env: NodeJS.ProcessEnv = process.env): AccountSandboxHost | null {
  const url = env[HOST_URL_ENV], token = env[HOST_TOKEN_ENV];
  delete env[HOST_URL_ENV]; delete env[HOST_TOKEN_ENV];
  if (!url && !token) return null;
  if (!url || !token || token.length < 16 || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Error(`${HOST_URL_ENV} and ${HOST_TOKEN_ENV} must name a relay on this machine and its credential`);
  return createHttpHost(url, token);
}

export function createHttpHost(base: string, token: string): AccountSandboxHost {
  async function call<T>(path: string, body: object, timeoutMs = 40_000): Promise<T> {
    const abort = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    // The limit covers the whole answer: a signal handed to fetch may stop working once the headers are in.
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new HostError('UNREACHABLE', 'The host did not answer in time')); }, timeoutMs); });
    const work = (async () => {
      const res = await fetch(`${base}/${path}`, { method: 'POST', redirect: 'error', signal: abort.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      const text = await res.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch { /* below */ }
      if (!data || typeof data !== 'object') throw new HostError('UNREACHABLE', `The host sent no usable answer (HTTP ${res.status})`, res.status);
      if (!res.ok) { const { code, detail, ...extra } = data; throw new HostError(typeof code === 'string' ? code : 'UNREACHABLE', typeof detail === 'string' ? detail.slice(0, 300) : `HTTP ${res.status}`, res.status, extra); }
      return data as T;
    })();
    work.catch(() => {});
    try { return await Promise.race([work, late]); }
    catch (e: any) { throw e instanceof HostError ? e : new HostError('UNREACHABLE', `The host cannot be reached (${String(e?.cause?.code || e?.name || 'network')})`); }
    finally { clearTimeout(timer); }
  }
  return {
    status: (user) => call('status', { user }, 15_000),
    open: (user) => call('open', { user }, 100_000),
    restored: async (user, seq, revision) => { await call('restored', { user, seq, revision }); },
    extend: (user, seq, purpose) => call('extend', { user, seq, purpose }),
    manifest: (user, revision) => call('manifest', { user, ...(revision === undefined ? {} : { revision }) }, 100_000),
    downloads: async (user, keys) => (await call<{ downloads: Array<{ key: string; url: string }> }>('downloads', { user, keys })).downloads,
    beginSave: (user, seq, save) => call('saves', { user, seq, ...save }, 100_000),
    uploads: async (user, seq, saveId, keys) => (await call<{ uploads: Array<{ key: string; url: string; headers: Record<string, string> }> }>(`saves/${encodeURIComponent(saveId)}/uploads`, { user, seq, keys })).uploads,
    commit: (user, seq, saveId) => call(`saves/${encodeURIComponent(saveId)}/commit`, { user, seq }, 100_000),
    close: async (user, seq, revision) => { await call('close', { user, seq, revision }, 60_000); },
  };
}
