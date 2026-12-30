/**
 * What the engine needs from its host to give an account a remote sandbox: someone who may start one, keep it alive and
 * remove it, and who keeps the saved files. The engine never holds the service's key, a device credential or a sign-in.
 *
 * Every call names the account; the host decides whether it is allowed one. `seq` goes up each time the sandbox is opened,
 * and everything that changes state carries it, so an engine that was replaced cannot save over its successor.
 */
export interface Machine { sandboxId: string; domain: string; accessToken: string; trafficToken: string; sandboxUrl?: string }
export interface Budget { reached: 'daily' | 'monthly' | 'stopped' | null; dayLeftSec: number; monthLeftSec: number; dailyMinutes: number }
export type HostStatus = { enrolled: false } | { enrolled: true; /** The number of the last opening. */ seq?: number; enrollment: number; open: boolean; latestRevision: number; savedAt: string | null; budget: Budget };
export interface Opened {
  seq: number; enrollment: number; reattached: boolean;
  /** Which revision this sandbox was filled from; null = never completely filled, so nothing in it may be saved. */
  restoredRevision: number | null;
  latestRevision: number; savedAt: string | null; openedAt: string; expiresAt: string; machine: Machine; budget: Budget;
}
export interface OpenedBy { engine: string; startedAt: number; attempt: number }
export interface SaveRequest { saveId: string; base: number; manifest: string; entries: number; digest: string; reason: string; report: unknown }

export interface AccountSandboxHost {
  status(user: string): Promise<HostStatus>;
  /** `by` = which engine asks, since when it runs, and a number that goes up with each of its requests. */
  open(user: string, by: OpenedBy): Promise<Opened>;
  restored(user: string, seq: number, revision: number): Promise<void>;
  /** `now` = the host's own clock, which the time given to `close` is counted from. */
  extend(user: string, seq: number, purpose: 'use' | 'save'): Promise<{ now: string; expiresAt: string; stopAt: string | null; budget: Budget }>;
  manifest(user: string, revision?: number): Promise<{ revision: number; entries: number; digest: string; manifest: string }>;
  downloads(user: string, keys: string[]): Promise<Array<{ key: string; url: string }>>;
  beginSave(user: string, seq: number, save: SaveRequest): Promise<{ missing: string[]; revision?: number }>;
  uploads(user: string, seq: number, saveId: string, keys: string[]): Promise<Array<{ key: string; url: string; headers: Record<string, string> }>>;
  /** `remaining` = not everything has been checked yet; ask again. The same id always answers with the same revision. */
  commit(user: string, seq: number, saveId: string): Promise<{ revision: number; savedAt: string; removed: number } | { remaining: number }>;
  /**
   * `until` = from then on, by the host's clock, the request must not be carried out any more, however long it was on its way.
   * An engine whose sandbox is gone learns in `ended` how that came about; 'closed' = by a `close` with this very `seq`.
   */
  close(user: string, seq: number, revision: number, until: string): Promise<void>;
}

/** `code` is the host's own; 'UNREACHABLE' = no answer, so what happened there is unknown. */
export class HostError extends Error {
  constructor(readonly code: string, message: string, readonly status = 0, readonly extra: Record<string, unknown> = {}) { super(message); this.name = 'HostError'; }
  /** This request was turned down. That says nothing about an earlier one like it. Everything else, also being told to slow down, is no answer. */
  get refused(): boolean { return this.status >= 400 && this.status < 500 && ![408, 429].includes(this.status) && this.code !== 'UNREACHABLE'; }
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
  /** An answer without what was asked for says nothing about what happened. */
  const whole = <T>(answer: T, good: boolean): T => { if (!good) throw new HostError('UNREACHABLE', 'The host sent an incomplete answer', 200); return answer; };
  const date = (v: unknown): boolean => typeof v === 'string' && !Number.isNaN(Date.parse(v));
  const version = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0;
  return {
    status: async (user) => { const r = await call<any>('status', { user }, 15_000); return whole(r, r.enrolled === false || (r.enrolled === true && version(r.enrollment) && version(r.latestRevision) && !!r.budget)); },
    open: async (user, by) => {
      const r = await call<Opened>('open', { user, ...by }, 100_000);
      return whole(r, version(r.seq) && version(r.enrollment) && version(r.latestRevision) && (r.restoredRevision === null || version(r.restoredRevision)) && typeof r.reattached === 'boolean' && date(r.openedAt) && date(r.expiresAt) && !!r.budget && typeof r.machine?.sandboxId === 'string');
    },
    restored: async (user, seq, revision) => { await call('restored', { user, seq, revision }); },
    extend: async (user, seq, purpose) => { const r = await call<any>('extend', { user, seq, purpose }); return whole(r, date(r.now) && date(r.expiresAt) && !!r.budget); },
    manifest: (user, revision) => call('manifest', { user, ...(revision === undefined ? {} : { revision }) }, 100_000),
    downloads: async (user, keys) => (await call<{ downloads: Array<{ key: string; url: string }> }>('downloads', { user, keys })).downloads,
    beginSave: async (user, seq, save) => { const r = await call<any>('saves', { ...save, user, seq }, 100_000); return whole(r, Array.isArray(r.missing)); },
    uploads: async (user, seq, saveId, keys) => (await call<{ uploads: Array<{ key: string; url: string; headers: Record<string, string> }> }>(`saves/${encodeURIComponent(saveId)}/uploads`, { user, seq, keys })).uploads,
    commit: async (user, seq, saveId) => { const r = await call<any>(`saves/${encodeURIComponent(saveId)}/commit`, { user, seq }, 100_000); return whole(r, r.remaining > 0 || (version(r.revision) && r.revision > 0 && date(r.savedAt) && version(r.removed))); },
    close: async (user, seq, revision, until) => { const r = await call<any>('close', { user, seq, revision, until }, 60_000); whole(r, typeof r.removed === 'boolean'); },
  };
}
