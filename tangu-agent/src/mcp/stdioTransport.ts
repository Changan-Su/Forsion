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
const SECRET_FLAG = /^--?[\w-]*(?:token|secret|passw|key|auth|credential|cookie)[\w-]*/i;
/** Stands for a hidden value until all are replaced, so that no value can match inside an earlier replacement. */
const HOLE = '\0';

/**
 * Every configured value that must not be shown, in the forms a program may print it. Stricter than the redaction of
 * tool results: a crashing program may dump its whole environment, and names such as DATABASE_URL do not look secret.
 */
function hiddenForms(cfg: McpServerConfig): string[] {
  const values = new Set<string>();
  const add = (v: string): void => {
    values.add(v);
    values.add(v.trim());
    for (const line of v.split(/\r?\n/)) if (line.trim().length >= 8) values.add(line.trim());
    if (!v.includes('://')) return;
    try {
      const u = new URL(v);
      for (const part of [u.password, u.username, ...u.searchParams.values()]) {
        values.add(part);
        try { values.add(decodeURIComponent(part)); } catch { /* not percent-encoded */ }
      }
    } catch { /* not a URL */ }
  };
  for (const v of Object.values(cfg.env ?? {})) add(String(v));
  for (const v of Object.values(cfg.headers ?? {})) {
    add(String(v));
    add(String(v).replace(/^(?:bearer|basic|token)\s+/i, ''));
    for (const pair of String(v).split(';')) add(pair.slice(pair.indexOf('=') + 1));
  }
  const args = (cfg.args ?? []).map(String);
  args.forEach((a, i) => {
    if (SECRET_FLAG.test(a)) {
      if (a.includes('=')) add(a.slice(a.indexOf('=') + 1));
      else if (args[i + 1] !== undefined) add(args[i + 1]);
    }
    if (a.includes('://')) add(a);
  });
  const forms = new Set<string>();
  for (const v of values) {
    if (v.length < 3 || PLAIN_VALUE.test(v)) continue;
    forms.add(v);
    forms.add(JSON.stringify(v).slice(1, -1));
    try { forms.add(encodeURIComponent(v)); } catch { /* lone surrogate */ }
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

/** Redact first, cut afterwards: a value split by a cut no longer matches. */
export function presentStderr(raw: Buffer, cut: boolean, cfg: McpServerConfig): string {
  const forms = hiddenForms(cfg);
  let text = stripVTControlCharacters(raw.toString('utf8')).replaceAll(HOLE, '');
  for (const form of forms) text = text.replaceAll(form, HOLE);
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

  /** What the server printed last, with every configured value removed. */
  async tail(): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.flushed, new Promise<void>((resolve) => { timer = setTimeout(resolve, FLUSH_WAIT_MS); })]);
    clearTimeout(timer);
    return presentStderr(this.raw, this.cut, this.cfg);
  }
}
