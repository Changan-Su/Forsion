import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { marked } from 'marked';
import { pageRootTokens } from '../services/pageInstructionStructure.js';
import { DOCX_LIMIT, inspectDocx } from './documentRevisionDocx.js';
import { isHostSandboxRestricted } from '../sandbox/hostSandboxPolicy.js';
import { readHostRegularFile } from '../sandbox/hostSandboxFs.js';
import type { DocPage } from './documentPages.js';
import { revisionStrings } from './documentRevisionStrings.js';
import { checkReadPath, checkWritePath } from './fsPolicy.js';
import { fromShellPath } from './hostShell.js';
import { noteAgentWrite, noteRead } from './readState.js';
import type { ToolContext, ToolImpl } from './toolTypes.js';
import { withWriteLock } from './writeLock.js';

export const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
type Load = (abs: string, ctx: ToolContext, ocr: boolean) =>
  Promise<string | { baseDigest: string; memo: { pages: DocPage[]; paginated?: boolean } }>;
type Change = {
  before: string; after?: string; line?: number; page?: number; paragraph?: number; commentId?: string;
  basis: 'quote' | 'comment' | 'inference'; style?: 'bold' | 'italic';
};
type Item = { path: string; to: string; changes: Change[]; baseDigest?: string; previewId?: string; scope?: 'body'; lockTitle?: true };
const absolute = (ctx: ToolContext, p: string) => path.resolve(ctx.cwd || process.cwd(), fromShellPath(p));

function requireRevision(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

// Map root paragraph tokens back to the original line numbers. Never reserialize Markdown.
function markdownBody(lines: string[]) {
  const normalized = lines.join('\n').replace(/^\uFEFF/, '');
  const front = /^---[ \t]*\n(?:[\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(normalized)?.[0] ?? '';
  requireRevision(front || !/^---\s*(?:\n|$)/.test(normalized), 'Unclosed front matter.');
  const body = normalized.slice(front.length);
  const tokens = marked.lexer(body);
  const roots = new Set(pageRootTokens(tokens, front));
  const allowed = new Set<number>();
  let pos = 0, line = front.split('\n').length;
  for (const token of tokens) {
    // Missing raw spans (for example link definitions) must never shift the selection.
    if (!body.startsWith(token.raw, pos)) break;
    if (roots.has(token) && token.type === 'paragraph' && token.text === lines[line - 1] &&
        token.tokens?.length === 1 && token.tokens[0].type === 'text') allowed.add(line);
    pos += token.raw.length;
    line += token.raw.split('\n').length - 1;
  }
  return allowed;
}

function bodyChanges(sourceId: string, text: string, changes: Change[], markdown: boolean) {
  const parts = text.split(/(\r\n|\r|\n)/);
  const lines = parts.filter((_, i) => i % 2 === 0);
  const used = new Set<number>();
  const eligible = markdown ? markdownBody(lines) : null;
  const plain = (s: string) => !/^\d+[.)] /.test(s) && /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ,.!?，。！？、；：’'“”()（）-]*$/u.test(s) && !s.endsWith(' ');
  const fields = changes.map(({ line, before, after, style, basis, page }) => {
    requireRevision(Number.isSafeInteger(line) && line && line > 0 && page === undefined && basis !== 'comment',
      'Use a body line number and quote or inference.');
    const index = line - 1;
    requireRevision(!used.has(line) && lines[index] === before, 'Line changed or selected twice.');
    used.add(line);
    if (markdown) {
      const prefix = lines.slice(0, index).join('\n');
      requireRevision(eligible?.has(line) && !/^ {0,3}(?::{3}|\$\$)|%%|<\w|<!--\s*a\s/im.test(prefix)
        && !lines[index - 1]?.trim() && !lines[index + 1]?.trim() && plain(before),
      'Locked or structured Markdown. Select a standalone plain body paragraph.');
    }
    if (style !== undefined) {
      requireRevision(markdown && (style === 'bold' || style === 'italic') && after === undefined, 'Style cannot rewrite text.');
      const mark = style === 'bold' ? '**' : '*';
      after = mark + before + mark;
    }
    requireRevision(typeof after === 'string' && after.length > 0 && !/[\r\n\0]/.test(after) &&
      after !== before && (!markdown || style || plain(after)), 'Expected a single plain replacement line.');
    parts[index * 2] = after;
    return { field: style ? 'bodyStyle' : 'body', locator: { line }, link: `[[${sourceId}#L${line}]]`, basis, before, after,
      ...(style ? { style: { before: 'plain', after: style } } : {}), locked: false };
  });
  return { fields, output: parts.join('') };
}

// Use the same access policy as readBetterPdfAnnotations. Its rendered lines combine
// marked text, tags and comments with literal separators that can occur in any field.
// Bind the full sidecar version and match only actual comment values.
async function pdfEvidence(sourceId: string, ctx: ToolContext) {
  const comments = new Map<number, string[]>();
  const sidecar = path.join(await fs.realpath(path.dirname(sourceId)), `.${path.basename(sourceId)}.annot.json`);
  if (!checkReadPath(sidecar, ctx).ok) return { comments };
  const bytes = await readHostRegularFile(ctx, sidecar, 8 * 1024 * 1024).catch(() => null);
  if (!bytes) return { comments };
  const annotationDigest = digest(bytes);
  const data = JSON.parse(bytes.toString('utf8'));
  requireRevision(data?.version === 1 && Array.isArray(data.annots), 'Cannot verify PDF annotations.');
  function add(page: number, value: unknown) {
    if (!Number.isSafeInteger(page) || page < 0 || typeof value !== 'string') return;
    const text = value.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const entries = comments.get(page + 1) ?? [];
    entries.push(text);
    comments.set(page + 1, entries);
  }
  for (const a of data.annots) {
    if (['highlight','underline','strike','note','text','area'].includes(a?.type)) add(a.page, a.comment);
  }
  for (const [page, shapes] of Object.entries(data.ink ?? {})) {
    if (!Array.isArray(shapes)) continue;
    for (const s of shapes) {
      if (!s?.isDeleted && ['rectangle','ellipse','arrow','line'].includes(s?.type)) add(Number(page), s.customData?.betterPdfNote);
    }
  }
  return { comments, annotationDigest };
}

async function comparison(sourceId: string, ctx: ToolContext, item: Item, load: Load) {
  const pdf = /\.pdf$/i.test(sourceId);
  const doc = await load(sourceId, ctx, false);
  if (typeof doc === 'string') throw new Error(doc);
  const { memo, baseDigest } = doc;
  requireRevision(item.baseDigest === baseDigest, 'Read this version with read_document first.');
  const evidence = pdf ? await pdfEvidence(sourceId, ctx) : undefined;
  const officeText = pdf ? '' : memo.pages.map(p => p.text).join('\n');
  const fields = item.changes.map(({ before, after, basis, page, line, style }) => {
    requireRevision(style === undefined && line === undefined && typeof after === 'string' && after.trim() && after !== before,
      'Comparison requires a proposed change.');
    requireRevision(pdf ? memo.paginated && Number.isSafeInteger(page) && page && page > 0 :
      page === undefined && basis !== 'comment', 'Use a real PDF page. Office uses a unique extracted quote without page numbers.');
    const body = pdf ? memo.pages.find(p => p.page === page)?.text : officeText;
    requireRevision(body !== undefined, 'Source page was not parsed.');
    const matches = basis === 'comment' ? evidence?.comments.get(page!)?.filter(s => s.includes(before)) : undefined;
    const text = basis === 'comment' ? (matches?.length === 1 ? matches[0] : '') : body;
    const offset = text.indexOf(before);
    requireRevision(offset >= 0 && text.lastIndexOf(before) === offset, 'Quote absent or ambiguous in this revision.');
    const locator = pdf ? { page } : { extractedLine: text.slice(0, offset).split('\n').length };
    const link = `[[${sourceId}${pdf ? '#page=' + page : ''}]]`;
    return { field: 'proposal', locator, link, basis, before, after, locked: true };
  });
  return { fields, baseDigest, annotationDigest: evidence?.annotationDigest };
}

async function wordChanges(sourceId: string, ctx: ToolContext, item: Item, native: boolean) {
  const bytes = await fs.readFile(sourceId);
  const baseDigest = digest(bytes);
  requireRevision(item.baseDigest === baseDigest, 'Read this version with read_document revisionDetails first.');
  const edits = item.changes.map(({ paragraph, commentId, line, page, style, before, after, basis }) => {
    requireRevision(paragraph && Number.isSafeInteger(paragraph) && paragraph > 0 && line === undefined && page === undefined &&
      style === undefined && typeof after === 'string' && after.trim() && before !== after, 'Expected a DOCX paragraph and a proposal, without a page or line.');
    requireRevision(basis === 'comment' ? !native && typeof commentId === 'string' : commentId === undefined,
      'Cite a native comment by paragraph and commentId in a .txt comparison. Never edit a comment.');
    requireRevision(!native || (after === after.trim() && !/[\x00-\x1f\uFFFE\uFFFF]/u.test(after)), 'Expected one plain DOCX paragraph.');
    return { paragraph, before, after };
  });
  const { rows, output } = await inspectDocx(bytes, ctx, native ? edits : []);
  const fields = edits.map(({ paragraph, before, after }, i) => {
    const { basis, commentId } = item.changes[i];
    const row = rows[paragraph - 1];
    const source = basis === 'comment' ? row?.comments.find(c => c.id === commentId)?.text : row?.text;
    requireRevision(source === before && (!native || row.editable), 'DOCX source or comment changed, absent or locked.');
    return { field: native ? 'body' : 'proposal', locator: { paragraph, commentId }, link: `[[${sourceId}]]`,
      basis, before, after, locked: !native, comments: row.comments.map(c => c.id) };
  });
  return { fields, baseDigest, output };
}

async function prepare(ctx: ToolContext, item: Item, load: Load) {
  requireRevision(typeof item?.path === 'string' && item.path && typeof item.to === 'string' && item.to &&
    Array.isArray(item.changes) && item.changes.length && item.changes.length <= 50, 'Provide paths and 1–50 changes.');
  for (const c of item.changes) {
    requireRevision(typeof c?.before === 'string' && c.before && ['quote', 'comment', 'inference'].includes(c.basis), 'Missing source text or basis.');
  }
  const sourceId = absolute(ctx, item.path), to = absolute(ctx, item.to);
  const read = checkReadPath(sourceId, ctx), write = checkWritePath(ctx, to);
  requireRevision(read.ok, read.reason);
  requireRevision(!write.hardDeny, write.reason);
  const ext = path.extname(sourceId).toLowerCase();
  const text = ext === '.md' || ext === '.txt';
  const native = ext === '.docx' && path.extname(to).toLowerCase() === '.docx';
  const word = native || item.changes.some(c => c.paragraph !== undefined || c.commentId !== undefined);
  requireRevision(!word || ext === '.docx', 'Native paragraph locators require DOCX.');
  requireRevision((item.scope === undefined || item.scope === 'body') &&
    (item.lockTitle === undefined || item.lockTitle === true), 'Only body selection with locked titles is supported.');
  requireRevision(ext === '.md' || native || (item.lockTitle === undefined && item.scope === undefined),
    'Title and body controls require Markdown or a native DOCX draft. Omit them for plain text or comparisons.');
  requireRevision(text || /^\.(pdf|docx?|odt|xlsx?|ods|pptx?|odp)$/.test(ext), 'Unsupported format. Original remains unchanged.');
  requireRevision(sourceId !== to && path.extname(to).toLowerCase() === (text || native ? ext : '.txt') &&
    path.dirname(sourceId) === path.dirname(to), 'Choose a new sibling file with the same extension, or .txt for a comparison.');
  const stat = await fs.lstat(sourceId);
  requireRevision(!word || stat.size <= DOCX_LIMIT, 'Native DOCX above 8 MiB. Use a .txt comparison with an extracted quote.');
  requireRevision(stat.isFile() && (!text || stat.size <= 2_000_000), 'Expected a regular document (text limit 2 MB).');
  const locale = ctx.uiSettings?.locale?.value === 'zh' ? 'zh' : 'en';
  const parent = await fs.realpath(path.dirname(sourceId));
  const locked = ext === '.txt' ? [] : ['title', 'headings', 'properties', 'annotations', 'links', 'embeds'];
  if (text) {
    const bytes = await fs.readFile(sourceId);
    const baseDigest = digest(bytes);
    requireRevision(item.baseDigest === undefined || item.baseDigest === baseDigest, 'Source revision changed.');
    const original = bytes.toString('utf8');
    requireRevision(!original.includes('\0') && Buffer.from(original).equals(bytes), 'Expected lossless UTF-8.');
    const { fields, output } = bodyChanges(sourceId, original, item.changes, ext === '.md');
    const preservation = revisionStrings[ext === '.txt' ? 'revision.text' : 'revision.bodyOnly'][locale];
    return { parent, preview: { sourceId, to, baseDigest, locked, changes: fields, preservation,
      ...(ext === '.md' ? { scope: 'body', lockTitle: true } : {}) }, output };
  }
  const result = word ? await wordChanges(sourceId, ctx, item, native) : await comparison(sourceId, ctx, item, load);
  const { fields, baseDigest } = result;
  if (native) {
    requireRevision('output' in result && result.output, 'Native DOCX not produced.');
    const preservation = revisionStrings['revision.native'][locale];
    return { parent, preview: { sourceId, to, baseDigest, locked, changes: fields, preservation, scope: 'body', lockTitle: true }, output: result.output };
  }
  const preservation = revisionStrings['revision.comparison'][locale];
  const annotationDigest = 'annotationDigest' in result ? result.annotationDigest : undefined;
  const preview = { sourceId, to, baseDigest, annotationDigest, locked, changes: fields, preservation };
  const sections = fields.map(({ link, locator, basis, before, after }, i) => {
    const position = 'paragraph' in locator
      ? `${revisionStrings['revision.paragraph'][locale]} ${locator.paragraph}` +
        (locator.commentId ? ` · ${revisionStrings['revision.comment'][locale]} #${locator.commentId}` : '')
      : locator.extractedLine ? `${revisionStrings['revision.extractedLine'][locale]} ${locator.extractedLine}`
        : `${revisionStrings['revision.page'][locale]} ${locator.page}`;
    return [
      `${i + 1}. ${link} · ${position}`,
      `${revisionStrings[`revision.${basis}`][locale]}\n${before}`,
      `${revisionStrings['revision.proposal'][locale]}\n${after}`,
    ].join('\n');
  });
  const versions = [`SHA-256 ${baseDigest}`];
  if (annotationDigest) versions.push(`${revisionStrings['revision.comment'][locale]} SHA-256 ${annotationDigest}`);
  return { parent, preview, output: [preservation, ...versions, ...sections].join('\n\n') + '\n' };
}

// Store only hashes, scoped to the caller. Approval sees the actual paths and proposed edits.
const previews = new Map<string, { fingerprint: string; expires: number }>();
function fingerprint(ctx: ToolContext, plan: Awaited<ReturnType<typeof prepare>>) {
  return digest(JSON.stringify([ctx.userId, ctx.appId, ctx.sessionId, ctx.amadeusVault?.generation, plan.parent, plan.preview, digest(plan.output)]));
}

async function save(ctx: ToolContext, item: Item, load: Load) {
  requireRevision(ctx.userConfirmedCall, 'This save requires interactive approval.');
  const ticket = item.previewId && previews.get(item.previewId);
  requireRevision(ticket && ticket.expires > Date.now(), 'Preview expired or already saved.');
  const plan = await prepare(ctx, item, load);
  requireRevision(ticket.fingerprint === fingerprint(ctx, plan), 'Revision or selection changed. Preview again.');
  const { sourceId, to, baseDigest } = plan.preview;
  requireRevision(checkReadPath(sourceId, ctx).ok && !checkWritePath(ctx, to).hardDeny &&
    digest(await fs.readFile(sourceId)) === baseDigest, 'Source changed before save.');
  requireRevision(await fs.realpath(path.dirname(to)) === plan.parent, 'Destination directory changed.');
  ctx.signal?.throwIfAborted();
  ctx.userTurnSignal?.throwIfAborted();
  const file = await fs.open(to, 'wx', 0o600);
  try {
    try {
      ctx.signal?.throwIfAborted();
      ctx.userTurnSignal?.throwIfAborted();
      await file.writeFile(plan.output);
    }
    finally { await file.close(); }
  } catch (e: any) {
    // Never unlink a path after a failed write: another process could have replaced it.
    return { status: 'incomplete', to, reason: e.message };
  }
  previews.delete(item.previewId!);
  // The registry forwards the exact bytes to recordExclusiveCreate (Buffer.from), never UTF-8 decode DOCX.
  const commit = ctx.onRevisionCommit as ((abs: string, bytes: string | Buffer) => Promise<void>) | undefined;
  await commit?.(to, plan.output);
  if (typeof plan.output === 'string') noteAgentWrite(ctx, to, plan.output);
  else noteRead(ctx, to, plan.output);
  return { status: 'saved', to, sourceId, baseDigest, outputDigest: digest(plan.output),
    sources: plan.preview.changes.map(({ locator, link, basis }) => ({ locator, link, basis })), preservation: plan.preview.preservation };
}

const change = {
  type: 'object',
  properties: {
    line: { type: 'integer', description: '1-based text line' },
    page: { type: 'integer', description: 'Real PDF page only' },
    paragraph: { type: 'integer', description: 'DOCX body paragraph from read_document revisionDetails. Use its full text.' },
    commentId: { type: 'string', description: 'DOCX comment ID, with paragraph and exact comment text. Comparison only.' },
    basis: { type: 'string', enum: ['quote', 'comment', 'inference'] },
    before: { type: 'string', description: 'Exact original line, or unique extract from read_document' },
    after: { type: 'string', description: 'Proposed replacement. Omit for style.' },
    style: { type: 'string', enum: ['bold', 'italic'], description: 'Standalone Markdown body paragraph only' },
  },
  required: ['before', 'basis'],
};

export function revisionTools(load: Load): Record<string, ToolImpl> {
  function tool(saving: boolean): ToolImpl {
    const name = saving ? 'save_document_revision' : 'preview_document_revision';
    const description = saving
      ? 'After user confirmation, repeat the preview items with their previewId. Save new sibling files only. Changed sources and existing destinations are skipped.'
      : 'Preview selected UTF-8 .md body or .txt lines as new siblings. For DOCX use read_document revisionDetails and baseDigest to revise editable paragraphs in a new .docx retaining native comments. For PDF and Office use read_document baseDigest for a .txt comparison. Show differences and limits before saving.';
    const items = {
      type: 'object',
      properties: {
        path: { type: 'string' }, to: { type: 'string' }, baseDigest: { type: 'string' },
        scope: { type: 'string', enum: ['body'], description: 'Markdown or native DOCX only. Never change page-wide settings.' },
        lockTitle: { type: 'boolean', enum: [true], description: 'Always true for Markdown or native DOCX. Titles and properties stay locked.' },
        changes: { type: 'array', items: change },
        ...(saving ? { previewId: { type: 'string' } } : {}),
      },
      required: ['path', 'to', 'changes', ...(saving ? ['previewId'] : [])],
    };
    return {
      mode: 'host',
      capabilities: saving ? { sideEffect: 'write', approval: 'always' } : { sideEffect: 'read' },
      definition: { type: 'function', function: { name, description, parameters: {
        type: 'object', properties: { items: { type: 'array', items } }, required: ['items'],
      } } },
      execute: async ({ items }, ctx) => {
        if (isHostSandboxRestricted(ctx)) return 'Error: document revisions unavailable in the host sandbox.';
        if (!Array.isArray(items) || !items.length || items.length > 20 || JSON.stringify(items).length > 32_000)
          return 'Error: Supply 1–20 items within 32000 characters.';
        const run = async () => {
          const results = [];
          for (const item of items) {
            try {
              ctx.signal?.throwIfAborted();
              ctx.userTurnSignal?.throwIfAborted();
              if (saving) {
                results.push(await save(ctx, item, load));
              } else {
                const plan = await prepare(ctx, item, load);
                const previewId = randomUUID();
                if (previews.size >= 256) previews.delete(previews.keys().next().value!);
                previews.set(previewId, { fingerprint: fingerprint(ctx, plan), expires: Date.now() + 30 * 60_000 });
                results.push({ status: 'preview', previewId, ...plan.preview });
              }
            } catch (e: any) {
              const cancelled = ctx.signal?.aborted || ctx.userTurnSignal?.aborted;
              const status = cancelled ? 'cancelled' : e?.code === 'EEXIST' ? 'conflict' : 'skipped';
              results.push({ status, to: item?.to, reason: e?.message ?? String(e) });
            }
          }
          return JSON.stringify({ count: results.length, results });
        };
        return saving ? withWriteLock(run) : run();
      },
    };
  }
  return { preview_document_revision: tool(false), save_document_revision: tool(true) };
}
