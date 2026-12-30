/**
 * Minimal client for E2B-compatible sandbox services. It calls the HTTP API directly instead of using the official
 * SDK: compatible services lag behind it (some reject its newer versions), and only a handful of calls are needed.
 *
 * Two planes:
 *   - control: `<apiUrl>/sandboxes…`, authenticated with the API key;
 *   - data:    `https://49983-<sandboxId>.<domain>` (envd: commands over Connect streaming JSON, files over HTTP).
 * The API key is only ever sent to the control plane. The data plane ends inside the sandbox, where the code that
 * runs there could read it; it gets the per-sandbox token the service returned, if any.
 *
 * Nothing here knows about sessions, Python or the workspace.
 */
import { createWriteStream, openAsBlob } from 'node:fs';
import { pipeline } from 'node:stream/promises';

const ENVD_PORT = 49983;
const REQUEST_TIMEOUT_MS = 30_000;
const CREATE_TIMEOUT_MS = 60_000;

export interface E2bConnection {
  apiUrl: string;
  domain: string;
  apiKey: string;
  /** Sends all data-plane traffic to one address; the sandbox is named in `E2b-Sandbox-Id` (self-hosted setups, tests). */
  sandboxUrl?: string;
}

export interface E2bCreateOptions {
  template: string;
  /** The service ends the sandbox after this long unless it is extended. Never omitted: it is what stops the bill after a crash. */
  timeoutSec: number;
  allowInternet: boolean;
  metadata?: Record<string, string>;
  signal?: AbortSignal;
}

export interface E2bSandboxInfo {
  id: string;
  metadata: Record<string, string>;
  state?: string;
  cpuCount?: number;
  memoryMB?: number;
  startedAt?: string;
  endAt?: string;
}

export interface E2bCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  truncated: boolean;
}

export class E2bError extends Error {
  /**
   * `output` is text that came out of a sandbox, where a user's code ran. It belongs in the message for the run that
   * caused it. Logs and status pages, which others can read, use `summary`.
   */
  constructor(readonly summary: string, readonly status?: number, readonly code?: string, output = '') {
    super(output ? `${summary}: ${output}` : summary);
    this.name = 'E2bError';
  }
}

/** Loopback may use http (tests, a local gateway); everything else carries the API key and must be https. */
export function assertServiceUrl(value: string, label: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new E2bError(`${label} is not a valid URL`); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new E2bError(`${label} must use https`);
  if (url.username || url.password) throw new E2bError(`${label} must not contain credentials`);
  return url;
}

/**
 * Holds a request to its time limit and to the caller's signal until the whole body is read.
 *
 * Handing a signal to fetch does not do that: once the headers are in, Node may garbage-collect the request object that
 * links the signal to the body, and from then on neither a timeout nor an abort ends the read. A command that sleeps
 * would then run past its limit. So the limit is kept here, and it also wins over a read that never returns.
 */
class Deadline {
  private readonly controller = new AbortController();
  private readonly ended: Promise<never>;
  private readonly timer: NodeJS.Timeout;
  timedOut = false;

  constructor(private readonly outer: AbortSignal | undefined, timeoutMs: number) {
    this.ended = new Promise<never>((_, reject) => this.controller.signal.addEventListener('abort', () => reject(this.controller.signal.reason), { once: true }));
    this.ended.catch(() => {});
    this.timer = setTimeout(() => { this.timedOut = true; this.controller.abort(new DOMException('The operation timed out', 'TimeoutError')); }, timeoutMs);
    if (outer?.aborted) this.follow(); else outer?.addEventListener('abort', this.follow, { once: true });
  }
  private readonly follow = (): void => this.controller.abort(this.outer!.reason);

  get signal(): AbortSignal { return this.controller.signal; }
  race<T>(work: Promise<T>): Promise<T> { work.catch(() => {}); return Promise.race([work, this.ended]); }
  async *chunks(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
    const reader = body.getReader();
    try {
      for (;;) { const { done, value } = await this.race(reader.read()); if (done) return; yield value; }
    } finally { void reader.cancel().catch(() => {}); }
  }
  dispose(): void { clearTimeout(this.timer); this.outer?.removeEventListener('abort', this.follow); }
}

/** Service messages can echo request headers. Remove every credential this client holds before anything leaves it. */
function redact(text: string, secrets: Array<string | undefined>): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join('[redacted]');
  return out;
}

async function readText(body: AsyncIterable<Uint8Array>, maxBytes: number): Promise<string> {
  const chunks: Uint8Array[] = []; let size = 0;
  for await (const chunk of body) { size += chunk.length; if (size > maxBytes) throw new E2bError('The sandbox service sent an oversized answer', undefined, 'protocol'); chunks.push(chunk); }
  return Buffer.concat(chunks).toString('utf8');
}

/** Credentials are removed before the text is shortened: a cut through a key would leave a part that no longer matches. */
async function bodyMessage(res: Response, deadline: Deadline, secrets: Array<string | undefined>): Promise<string> {
  const text = res.body ? await readText(deadline.chunks(res.body), 100_000).catch(() => '') : '';
  try {
    const body = JSON.parse(text);
    const message = body?.message ?? body?.error?.message ?? body?.error ?? body?.detail;
    if (typeof message === 'string') return redact(message, secrets).slice(0, 500);
  } catch { /* not JSON */ }
  return redact(text, secrets).replace(/\s+/g, ' ').trim().slice(0, 300);
}

function networkFailure(what: string, error: any, signal: AbortSignal | undefined, secrets: Array<string | undefined>): Error {
  if (signal?.aborted) return signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
  if (error instanceof E2bError) return error;
  if (error?.name === 'TimeoutError') return new E2bError(`${what} timed out`, undefined, 'timeout');
  const cause = String(error?.cause?.code || error?.cause?.message || error?.message || error);
  // 'unreachable': there was no connection, so the request had no effect. After any other network failure it may have had.
  const unreachable = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|ERR_TLS|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO)/.test(cause);
  return new E2bError(redact(`${what} failed: ${cause}`, secrets), undefined, unreachable ? 'unreachable' : 'network');
}

export class E2bClient {
  private readonly api: string;

  constructor(private readonly connection: E2bConnection) {
    this.api = assertServiceUrl(connection.apiUrl, 'API address').href.replace(/\/+$/, '');
    if (connection.sandboxUrl) assertServiceUrl(connection.sandboxUrl, 'Sandbox address');
    else if (!/^[a-z0-9.-]+(:\d+)?$/i.test(connection.domain)) throw new E2bError('Sandbox domain is not valid');
  }

  private async control<T>(method: string, path: string, what: string, opts: { body?: unknown; signal?: AbortSignal; timeoutMs?: number; missingOk?: boolean } = {}): Promise<{ data: T | null; headers: Headers }> {
    const secrets = [this.connection.apiKey];
    const deadline = new Deadline(opts.signal, opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
    const request = async (): Promise<{ data: T | null; headers: Headers }> => {
      const res = await fetch(`${this.api}${path}`, {
        method,
        headers: { 'X-API-KEY': this.connection.apiKey, ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        signal: deadline.signal,
        redirect: 'error', // a redirect would carry the key to an address nobody configured
      });
      if (!res.ok) {
        if (res.status === 404 && opts.missingOk) { await res.body?.cancel(); return { data: null, headers: res.headers }; }
        throw new E2bError(`${what} failed: HTTP ${res.status} ${await bodyMessage(res, deadline, secrets)}`.trim(), res.status);
      }
      const text = res.body ? await readText(deadline.chunks(res.body), 10_000_000) : '';
      let data: T | null = null;
      try { if (text) data = JSON.parse(text); }
      catch { throw new E2bError(`${what} failed: the service sent an answer that is not JSON`, undefined, 'protocol'); }
      return { data, headers: res.headers };
    };
    try { return await deadline.race(request()); }
    catch (error) { throw networkFailure(what, error, opts.signal, secrets); }
    finally { deadline.dispose(); }
  }

  /** Body fields follow the official SDK so a compatible service sees the request it was built for. */
  async create(opts: E2bCreateOptions): Promise<E2bSandbox> {
    const { data } = await this.control<any>('POST', '/sandboxes', 'Creating the sandbox', {
      body: {
        templateID: opts.template,
        metadata: opts.metadata,
        timeout: Math.max(1, Math.ceil(opts.timeoutSec)),
        secure: true,
        allow_internet_access: opts.allowInternet,
        autoPause: false,
        autoResume: { enabled: false },
      },
      signal: opts.signal, timeoutMs: CREATE_TIMEOUT_MS,
    });
    return this.attach(data?.sandboxID, data);
  }

  /** The id and the domain become the address that files and code are sent to, so neither may lead anywhere else. */
  private attach(id: unknown, data: any): E2bSandbox {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new E2bError('The sandbox service returned no usable sandbox id', undefined, 'protocol');
    const own = this.connection.domain.toLowerCase();
    const domain = data?.domain ? String(data.domain).toLowerCase() : own;
    if (!this.connection.sandboxUrl && domain !== own && !(/^[a-z0-9.-]+$/.test(domain) && domain.endsWith(`.${own}`))) {
      throw new E2bError(`The service put the sandbox under "${domain.slice(0, 200)}", which is not the sandbox domain in the settings ("${own}")`, undefined, 'domain');
    }
    return new E2bSandbox(this.connection, id, domain, typeof data?.envdAccessToken === 'string' && data.envdAccessToken ? data.envdAccessToken : undefined);
  }

  /** Attaches to an existing sandbox and resumes it if it was paused. */
  async connect(id: string, timeoutSec: number, signal?: AbortSignal): Promise<E2bSandbox> {
    const { data } = await this.control<any>('POST', `/sandboxes/${encodeURIComponent(id)}/connect`, 'Connecting to the sandbox',
      { body: { timeout: Math.max(1, Math.ceil(timeoutSec)) }, signal, timeoutMs: CREATE_TIMEOUT_MS });
    return this.attach(id, data);
  }

  /** Counts the new lifetime from now. */
  async extend(id: string, timeoutSec: number, signal?: AbortSignal): Promise<void> {
    await this.control('POST', `/sandboxes/${encodeURIComponent(id)}/timeout`, 'Extending the sandbox', { body: { timeout: Math.max(1, Math.ceil(timeoutSec)) }, signal });
  }

  /** false = it was already gone. */
  async kill(id: string, signal?: AbortSignal): Promise<boolean> {
    let missing = false;
    await this.control('DELETE', `/sandboxes/${encodeURIComponent(id)}`, 'Removing the sandbox', { signal })
      .catch((error) => { if (error instanceof E2bError && error.status === 404) missing = true; else throw error; });
    return !missing;
  }

  async pause(id: string, signal?: AbortSignal): Promise<void> {
    await this.control('POST', `/sandboxes/${encodeURIComponent(id)}/pause`, 'Pausing the sandbox', { body: {}, signal, timeoutMs: CREATE_TIMEOUT_MS });
  }

  /** Cuts outbound traffic of a running sandbox. Not every compatible service has it. */
  async denyInternet(id: string, signal?: AbortSignal): Promise<void> {
    await this.control('PUT', `/sandboxes/${encodeURIComponent(id)}/network`, 'Changing the sandbox network', { body: { denyOut: ['0.0.0.0/0'], allow_internet_access: false }, signal });
  }

  async info(id: string, signal?: AbortSignal): Promise<E2bSandboxInfo | null> {
    const { data } = await this.control<any>('GET', `/sandboxes/${encodeURIComponent(id)}`, 'Reading the sandbox', { signal, missingOk: true });
    return data ? toInfo(data) : null;
  }

  /** The filter goes to the service and is applied again here: a service that ignores it returns everyone's sandboxes. */
  async list(metadata: Record<string, string>, signal?: AbortSignal): Promise<E2bSandboxInfo[]> {
    const out: E2bSandboxInfo[] = [];
    const filter = new URLSearchParams(Object.entries(metadata).map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])).toString();
    let next = '';
    for (let page = 0; page < 20; page++) {
      const query = new URLSearchParams({ metadata: filter, limit: '100', ...(next ? { nextToken: next } : {}) });
      const { data, headers } = await this.control<any>('GET', `/v2/sandboxes?${query}`, 'Listing sandboxes', { signal });
      const rows = Array.isArray(data) ? data : data?.sandboxes;
      if (!Array.isArray(rows)) throw new E2bError('Listing sandboxes failed: the service sent no list', undefined, 'protocol');
      for (const row of rows) {
        const info = toInfo(row);
        if (info.id && Object.entries(metadata).every(([k, v]) => info.metadata[k] === v)) out.push(info);
      }
      next = headers.get('x-next-token') || '';
      if (!next) break;
    }
    return out;
  }
}

function toInfo(row: any): E2bSandboxInfo {
  const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);
  return { id: String(row?.sandboxID ?? ''), metadata: row?.metadata && typeof row.metadata === 'object' ? row.metadata : {}, state: row?.state,
    cpuCount: number(row?.cpuCount), memoryMB: number(row?.memoryMB), startedAt: row?.startedAt, endAt: row?.endAt };
}

export class E2bSandbox {
  private readonly base: string;

  /** `trafficToken` opens a sandbox whose ports are closed to the public; it goes with every request to it. */
  constructor(private readonly connection: E2bConnection, readonly id: string, domain: string, private readonly accessToken?: string, private readonly trafficToken?: string) {
    this.base = (connection.sandboxUrl || `https://${this.hostFor(ENVD_PORT, domain)}`).replace(/\/+$/, '');
  }

  /** Public host of a port inside the sandbox. */
  hostFor(port: number, domain = this.connection.domain): string { return `${port}-${this.id}.${domain}`; }

  private headers(user: string): Record<string, string> {
    return {
      'E2b-Sandbox-Id': this.id, 'E2b-Sandbox-Port': String(ENVD_PORT),
      ...(this.accessToken ? { 'X-Access-Token': this.accessToken } : {}),
      ...(this.trafficToken ? { 'e2b-traffic-access-token': this.trafficToken } : {}),
      Authorization: `Basic ${Buffer.from(`${user}:`).toString('base64')}`,
    };
  }
  private get secrets(): Array<string | undefined> { return [this.accessToken, this.trafficToken, this.connection.apiKey]; }

  /** Runs a shell command to completion. Aborting drops the connection only; the process keeps running in the sandbox. */
  async run(command: string, opts: { user?: string; cwd?: string; timeoutMs: number; maxOutputBytes?: number; signal?: AbortSignal }): Promise<E2bCommandResult> {
    const limit = opts.maxOutputBytes ?? 64_000;
    const deadline = new Deadline(opts.signal, opts.timeoutMs);
    const chunks = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    const size = { stdout: 0, stderr: 0 };
    let truncated = false;
    let end: { exitCode: number } | null = null;
    const take = (stream: 'stdout' | 'stderr', data: string): void => {
      const chunk = Buffer.from(data, 'base64');
      const room = limit - size[stream];
      if (chunk.length > room) truncated = true;
      if (room <= 0) return;
      chunks[stream].push(chunk.subarray(0, room)); size[stream] += Math.min(chunk.length, room);
    };
    try {
      const payload = Buffer.from(JSON.stringify({ process: { cmd: '/bin/bash', args: ['-l', '-c', command], ...(opts.cwd ? { cwd: opts.cwd } : {}) }, stdin: false }));
      const head = Buffer.alloc(5); head.writeUInt32BE(payload.length, 1);
      const res = await deadline.race(fetch(`${this.base}/process.Process/Start`, {
        method: 'POST', signal: deadline.signal, redirect: 'error', body: Buffer.concat([head, payload]),
        headers: { ...this.headers(opts.user ?? 'user'), 'Content-Type': 'application/connect+json', 'Connect-Protocol-Version': '1',
          'Connect-Timeout-Ms': String(opts.timeoutMs), 'Keepalive-Ping-Interval': '50' },
      }));
      if (!res.ok || !res.body) throw new E2bError(`Running a command failed: HTTP ${res.status}`, res.status, undefined, await bodyMessage(res, deadline, this.secrets));
      for await (const message of connectMessages(deadline.chunks(res.body), limit * 2 + 1_000_000)) {
        if (message.end) {
          if (message.body?.error) throw new E2bError('Running a command failed', undefined, message.body.error.code, redact(String(message.body.error.message || message.body.error.code), this.secrets).slice(0, 500));
          break;
        }
        const event = message.body?.event;
        if (event?.data?.stdout) take('stdout', event.data.stdout);
        if (event?.data?.stderr) take('stderr', event.data.stderr);
        // JSON leaves out zero values, so a clean exit has no exitCode.
        if (event?.end) end = { exitCode: Number(event.end.exitCode ?? 0) || (event.end.error && !event.end.exited ? 1 : 0) };
      }
      if (!end) throw new E2bError('The connection to the sandbox was lost while a command was running', undefined, 'disconnected');
    } catch (error) {
      if (deadline.timedOut && !opts.signal?.aborted) throw new E2bError(`The command did not finish within ${Math.round(opts.timeoutMs / 1000)} seconds`, undefined, 'timeout');
      const failure = networkFailure('Running a command', error, opts.signal, this.secrets);
      throw failure instanceof E2bError && (failure.code === 'network' || failure.code === 'unreachable')
        ? new E2bError(`The connection to the sandbox was lost while a command was running (${failure.message})`, undefined, 'disconnected') : failure;
    } finally { deadline.dispose(); }
    return { stdout: Buffer.concat(chunks.stdout).toString('utf8'), stderr: Buffer.concat(chunks.stderr).toString('utf8'), exitCode: end.exitCode, truncated };
  }

  private async files<T>(method: 'GET' | 'POST', path: string, what: string, opts: { body?: FormData; user?: string; signal?: AbortSignal; timeoutMs?: number },
    use: (body: AsyncIterable<Uint8Array>) => Promise<T>): Promise<T> {
    const deadline = new Deadline(opts.signal, opts.timeoutMs ?? 60_000);
    try {
      const user = opts.user ?? 'user';
      const res = await deadline.race(fetch(`${this.base}/files?${new URLSearchParams({ path, username: user })}`, {
        method, headers: this.headers(user), body: opts.body, redirect: 'error', signal: deadline.signal,
      }));
      if (!res.ok) throw new E2bError(`${what} failed: HTTP ${res.status}`, res.status, undefined, await bodyMessage(res, deadline, this.secrets));
      return await use(res.body ? deadline.chunks(res.body) : (async function* () {})());
    } catch (error) { throw networkFailure(what, error, opts.signal, this.secrets); }
    finally { deadline.dispose(); }
  }

  /** `data` is the content, or `{ file }` to stream a local file. */
  async write(path: string, data: Buffer | string | { file: string }, opts: { user?: string; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<void> {
    const form = new FormData();
    const blob = typeof data === 'object' && 'file' in data ? await openAsBlob(data.file) : new Blob([data as any]);
    form.append('file', blob, path.split('/').pop() || 'file');
    await this.files('POST', path, 'Sending a file to the sandbox', { ...opts, body: form }, async (body) => { for await (const _ of body) { /* the answer carries nothing we need */ } });
  }

  /** Throws when the content is larger than `maxBytes`; the size the sandbox reported earlier is not trusted. */
  async read(path: string, opts: { maxBytes: number; user?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<Buffer> {
    return this.files('GET', path, 'Reading a file from the sandbox', opts, async (body) => {
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of body) { size += chunk.length; checkSize(size, opts.maxBytes); chunks.push(Buffer.from(chunk)); }
      return Buffer.concat(chunks);
    });
  }

  async download(path: string, target: string, opts: { maxBytes: number; user?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<void> {
    await this.files('GET', path, 'Reading a file from the sandbox', opts, async (body) => {
      let size = 0;
      await pipeline(async function* () { for await (const chunk of body) { size += chunk.length; checkSize(size, opts.maxBytes); yield chunk; } }, createWriteStream(target, { mode: 0o600 }));
    });
  }
}

function checkSize(size: number, maxBytes: number): void {
  if (size > maxBytes) throw new E2bError(`Reading a file from the sandbox failed: larger than ${maxBytes} bytes`, undefined, 'too-large');
}

/** Connect streaming: 1 flag byte, 4 length bytes (big endian), JSON body; flag 0x02 marks the closing message. */
async function* connectMessages(body: AsyncIterable<Uint8Array>, maxMessageBytes: number): AsyncGenerator<{ end: boolean; body: any }> {
  let buffer: Buffer = Buffer.alloc(0);
  for await (const chunk of body) {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);
    while (buffer.length >= 5) {
      const length = buffer.readUInt32BE(1);
      if (length > maxMessageBytes) throw new E2bError('The sandbox sent an oversized message', undefined, 'protocol');
      if (buffer.length < 5 + length) break;
      const flags = buffer[0];
      let parsed: any;
      try { parsed = JSON.parse(buffer.subarray(5, 5 + length).toString('utf8') || '{}'); }
      catch { throw new E2bError('The sandbox sent a message that could not be read', undefined, 'protocol'); }
      buffer = buffer.subarray(5 + length);
      yield { end: (flags & 0x02) !== 0, body: parsed };
    }
  }
}
