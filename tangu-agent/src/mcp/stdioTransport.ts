/**
 * stdio transport that keeps the last few KB of what the server prints on stderr, so a failed start can show the real
 * cause (missing variable, missing dependency). The stream is read for the whole life of the process: an unread pipe
 * fills up and blocks the server.
 */
import { stripVTControlCharacters } from 'node:util';
import { StdioClientTransport, type StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';
import { redactSecrets as redactTokenShapes } from '../core/redact.js';
import type { McpServerConfig } from './config.js';

const RAW_TAIL_BYTES = 16 * 1024;
export const STDERR_SHOWN_CHARS = 1500;
/** The last stderr chunk can arrive after the connection error does. */
const FLUSH_WAIT_MS = 200;

const PLAIN_VALUE = /^(?:true|false|yes|no|on|off|\d{1,3})$/i;
const SECRET_NAME = /token|secret|passw|key|auth|credential|cookie|session/i;
/** Stands for a hidden value until all are replaced, so that no value can match inside an earlier replacement. */
const HOLE = '\0';

/**
 * Configured values that must not be shown, in the forms a program may print them: env and header values, credentials
 * inside URLs, and arguments that carry a credential. Stricter than the redaction of tool results: a crashing program
 * may dump its whole environment, and names such as DATABASE_URL do not look secret.
 * Values under three characters and plain switches (`true`, `80`) stay: replacing those would garble the text.
 */
function hiddenForms(cfg: McpServerConfig): string[] {
  const values = new Set<string>();
  const addUrls = (v: string): void => {
    for (const [raw] of v.matchAll(/[a-z][\w+.-]*:\/\/[^\s"'<>]+/gi)) {
      const userinfo = /:\/\/([^/?#]*)@/.exec(raw)?.[1] ?? '';
      const query = raw.split('?')[1]?.split('#')[0] ?? '';
      for (const part of [...userinfo.split(':'), ...query.split('&').map((pair) => pair.slice(pair.indexOf('=') + 1))]) {
        if (part.includes('{')) continue; // `{userKey}`: the template, not a value
        values.add(part);
        try { values.add(decodeURIComponent(part)); } catch { /* not percent-encoded */ }
      }
    }
  };
  const add = (v: string): void => {
    values.add(v);
    values.add(v.trim());
    for (const line of v.split(/\r?\n/)) if (line.trim().length >= 8) values.add(line.trim());
    addUrls(v);
  };
  const addHeader = (v: string): void => {
    add(v);
    const [, scheme, rest] = /^\s*(bearer|basic|token)\s+(.+)$/i.exec(v) ?? [];
    if (rest) add(rest);
    if (scheme?.toLowerCase() === 'basic') {
      const plain = Buffer.from(rest, 'base64').toString('utf8');
      add(plain);
      add(plain.slice(plain.indexOf(':') + 1));
    }
    if (v.includes('=')) for (const pair of v.split(/[;,]/)) add(pair.slice(pair.indexOf('=') + 1));
  };
  for (const v of Object.values(cfg.env ?? {})) add(String(v));
  for (const v of Object.values(cfg.headers ?? {})) addHeader(String(v));
  const args = (cfg.args ?? []).map(String);
  args.forEach((arg, i) => {
    addUrls(arg);
    const before = args[i - 1] ?? '';
    // `--api-key V`, `--token=V`, `--header "X-Token: V"`, `-e NAME=V`
    if (/^-/.test(before) && !/^-/.test(arg) && SECRET_NAME.test(before)) addHeader(arg);
    const [, name, value] = /^([\w.-]+)\s*[:=]\s*([^]+)$/.exec(arg.replace(/^(?:--?header=|-H)\s*/i, '')) ?? [];
    if (value && !value.startsWith('//') && (SECRET_NAME.test(name) || /^(?:-e|--env)$/.test(before))) addHeader(value);
  });
  if (cfg.url) addUrls(cfg.url);
  const forms = new Set<string>();
  for (const v of values) {
    if (v.length < 3 || PLAIN_VALUE.test(v)) continue;
    forms.add(v);
    forms.add(JSON.stringify(v).slice(1, -1));
    try {
      const encoded = encodeURIComponent(v);
      forms.add(encoded);
      forms.add(encoded.replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase()));
    } catch { /* lone surrogate */ }
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

const hide = (text: string, forms: string[]): string => forms.reduce((t, form) => t.replaceAll(form, HOLE), text.replaceAll(HOLE, ''));

/** The connection error of a failed start: the server writes part of it, so it gets the same treatment as stderr. */
export function hideConfigured(text: string, cfg: McpServerConfig): string {
  return hide(text, hiddenForms(cfg)).replaceAll(HOLE, '<redacted>');
}

/** Redact first, cut afterwards: a value split by a cut no longer matches. */
export function presentStderr(raw: Buffer, cut: boolean, cfg: McpServerConfig): string {
  const forms = hiddenForms(cfg);
  let text = hide(stripVTControlCharacters(raw.toString('utf8')), forms);
  if (cut) {
    // The buffer may start in the middle of a hidden value: drop the longest leftover, then the rest of that word.
    text = text.replace(/^\ufffd+/, '');
    let leftover = 0;
    for (const form of forms) for (let n = form.length - 1; n > leftover; n--) if (text.startsWith(form.slice(-n))) leftover = n;
    text = text.slice(leftover).replace(/^[^\s\0]*/, '');
  }
  text = redactTokenShapes(text.replaceAll(HOLE, '<redacted>'))
    .replace(/(:\/\/)[^\s/@]+@/g, '$1<redacted>@')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 <redacted>')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .trim();
  if (text.length <= STDERR_SHOWN_CHARS) return text;
  text = text.slice(-STDERR_SHOWN_CHARS);
  const line = text.indexOf('\n');
  return (line >= 0 && line < STDERR_SHOWN_CHARS / 2 ? text.slice(line + 1) : text).trim();
}

export class TailingStdioTransport extends StdioClientTransport {
  private raw: Buffer = Buffer.alloc(0);
  private cut = false;
  private keep = true;
  private readonly flushed: Promise<void>;

  constructor(params: StdioServerParameters, private readonly cfg: McpServerConfig) {
    super({ ...params, stderr: 'pipe' });
    const stream = this.stderr!;
    stream.on('data', (chunk: Buffer) => {
      if (!this.keep) return;
      const all = Buffer.concat([this.raw, chunk]);
      if (all.length > RAW_TAIL_BYTES) this.cut = true;
      this.raw = all.length > RAW_TAIL_BYTES ? Buffer.from(all.subarray(-RAW_TAIL_BYTES)) : all;
    });
    this.flushed = new Promise((resolve) => stream.once('end', () => resolve()));
  }

  override async start(): Promise<void> {
    await super.start();
    // The SDK reports a closed connection only once every pipe is closed. A helper process that outlives the server and
    // still holds stderr would delay that, so let go of stderr shortly after the server itself exits.
    const child = (this as unknown as { _process?: import('node:child_process').ChildProcess })._process;
    child?.once('exit', () => { setTimeout(() => child.stderr?.destroy(), FLUSH_WAIT_MS).unref(); });
  }

  /** Connected: keep reading, stop remembering. */
  forget(): void {
    this.keep = false;
    this.raw = Buffer.alloc(0);
  }

  /** What the server printed last, with the values from hiddenForms removed. */
  async tail(): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.flushed, new Promise<void>((resolve) => { timer = setTimeout(resolve, FLUSH_WAIT_MS); })]);
    clearTimeout(timer);
    return presentStderr(this.raw, this.cut, this.cfg);
  }
}
