import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isHostSandboxRestricted } from '../sandbox/hostSandboxPolicy.js';
import { readBetterPdfAnnotations } from './betterPdfAnnotations.js';
import type { DocPage } from './documentPages.js';
import { revisionStrings } from './documentRevisionStrings.js';
import { checkReadPath, checkWritePath } from './fsPolicy.js';
import { fromShellPath } from './hostShell.js';
import { noteAgentWrite } from './readState.js';
import type { ToolContext, ToolImpl } from './toolTypes.js';
import { withWriteLock } from './writeLock.js';

export const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
type Load = (abs: string, ctx: ToolContext, ocr: boolean) =>
  Promise<string | { baseDigest: string; memo: { pages: DocPage[]; paginated?: boolean } }>;
type Change = {
  before: string; after?: string; line?: number; page?: number;
  basis: 'quote' | 'comment' | 'inference'; style?: 'bold' | 'italic';
};
type Item = { path: string; to: string; changes: Change[]; baseDigest?: string; previewId?: string };
const absolute = (ctx: ToolContext, p: string) => path.resolve(ctx.cwd || process.cwd(), fromShellPath(p));

function requireRevision(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

// Only isolated plain paragraphs are eligible. Never reserialize Markdown or guess at rich blocks.
function bodyChanges(sourceId: string, text: string, changes: Change[], markdown: boolean) {
  const parts = text.split(/(\r\n|\r|\n)/);
  const lines = parts.filter((_, i) => i % 2 === 0);
  const used = new Set<number>();
  const plain = (s: string) => !/^\d+[.)] /.test(s) && /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ,.!?，。！？、；：’'“”()（）-]*$/u.test(s) && !s.endsWith(' ');
  const fields = changes.map(({ line, before, after, style, basis, page }) => {
    requireRevision(Number.isSafeInteger(line) && line && line > 0 && page === undefined && basis !== 'comment',
      'Use a body line number and quote or inference.');
    const index = line - 1;
    requireRevision(!used.has(line) && lines[index] === before, 'Line changed or selected twice.');
    used.add(line);
    if (markdown) {
      const prefix = lines.slice(0, index).join('\n').replace(/^\uFEFF/, '');
      const body = prefix.replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/, '');
      requireRevision(!/^---(?:\n|$)/.test(body) && !/^(?: {0,3})(?:```|~~~|:::|\$\$)|<!--(?![^]*?-->)|%%|<\w/im.test(body)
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
    return { field: style ? 'bodyStyle' : 'body', locator: { line }, link: `[[${sourceId}#L${line}]]`, basis, before, after, locked: false };
  });
  return { fields, output: parts.join('') };
}

async function comparison(sourceId: string, ctx: ToolContext, item: Item, load: Load) {
  const pdf = /\.pdf$/i.test(sourceId);
  const doc = await load(sourceId, ctx, false);
  if (typeof doc === 'string') throw new Error(doc);
  const { memo, baseDigest } = doc;
  requireRevision(item.baseDigest === baseDigest, 'Read this version with read_document first.');
  const comments = await readBetterPdfAnnotations(sourceId, ctx, memo.pages);
  const officeText = pdf ? '' : memo.pages.map(p => p.text).join('\n');
  const fields = item.changes.map(({ before, after, basis, page, line, style }) => {
    requireRevision(style === undefined && line === undefined && typeof after === 'string' && after.length, 'Comparison requires a proposed change.');
    requireRevision(pdf ? memo.paginated && Number.isSafeInteger(page) && page && page > 0 :
      page === undefined && basis !== 'comment', 'Use a real PDF page. Office uses a unique extracted quote without page numbers.');
    const body = pdf ? memo.pages.find(p => p.page === page)?.text ?? '' : officeText;
    const text = basis === 'comment' ? comments.get(page!) ?? '' : body;
    const offset = text.indexOf(before);
    requireRevision(offset >= 0 && text.lastIndexOf(before) === offset, 'Quote absent or ambiguous in this revision.');
    const locator = pdf ? { page } : { extractedLine: text.slice(0, offset).split('\n').length };
    const link = `[[${sourceId}${pdf ? '#page=' + page : ''}]]`;
    return { field: 'proposal', locator, link, basis, before, after, locked: true };
  });
  return { fields, baseDigest };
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
  requireRevision(text || /^\.(pdf|docx?|odt|xlsx?|ods|pptx?|odp)$/.test(ext), 'Unsupported format. Original remains unchanged.');
  requireRevision(sourceId !== to && path.extname(to).toLowerCase() === (text ? ext : '.txt') &&
    path.dirname(sourceId) === path.dirname(to), 'Choose a new sibling file with the same extension, or .txt for a comparison.');
  const stat = await fs.lstat(sourceId);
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
    return { parent, preview: { sourceId, to, baseDigest, locked, changes: fields, preservation }, output };
  }
  const { fields, baseDigest } = await comparison(sourceId, ctx, item, load);
  const preservation = revisionStrings['revision.comparison'][locale];
  const preview = { sourceId, to, baseDigest, locked, changes: fields, preservation };
  const sections = fields.map(({ link, locator, basis, before, after }, i) => {
    const position = locator.extractedLine ? ` · ${revisionStrings['revision.extractedLine'][locale]} ${locator.extractedLine}` : '';
    return [
      `${i + 1}. ${link}${position}`,
      `${revisionStrings[`revision.${basis}`][locale]}\n${before}`,
      `${revisionStrings['revision.proposal'][locale]}\n${after}`,
    ].join('\n');
  });
  return { parent, preview, output: [preservation, `SHA-256 ${baseDigest}`, ...sections].join('\n\n') + '\n' };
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
  await ctx.onRevisionCommit?.(to, plan.output);
  noteAgentWrite(ctx, to, plan.output);
  return { status: 'saved', to, sourceId, baseDigest, preservation: plan.preview.preservation };
}

const change = {
  type: 'object',
  properties: {
    line: { type: 'integer', description: '1-based text line' },
    page: { type: 'integer', description: 'Real PDF page only' },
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
      : 'Preview selected body lines in UTF-8 .md or .txt as new sibling files. PDF and Office require read_document baseDigest and produce a .txt comparison only. Show changes and preservation limits to the user before saving.';
    const items = {
      type: 'object',
      properties: {
        path: { type: 'string' }, to: { type: 'string' }, baseDigest: { type: 'string' },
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
