import path from 'node:path';
import { hostSandboxFs } from '../sandbox/hostSandboxFs.js';
import { checkReadPath } from './fsPolicy.js';
import { type DocPage } from './documentPages.js';
import { type ToolContext } from './toolTypes.js';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_FIELD = 4_000;
const MAX_MARKS_PER_PAGE = 150;
const MARKS = new Set(['highlight', 'underline', 'strike', 'note', 'text', 'area']);
const SHAPES = new Set(['rectangle', 'ellipse', 'arrow', 'line']);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function line(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_FIELD) : '';
}

/** Read the adjacent Better PDF v1 sidecar through the same access policy as the document. */
export async function readBetterPdfAnnotations(
  pdfPath: string, ctx: ToolContext, pages: readonly DocPage[],
): Promise<Map<number, string>> {
  const byPage = new Map<number, string[]>();
  if (!/\.pdf$/i.test(pdfPath)) return new Map();
  const sidecar = path.join(path.dirname(pdfPath), `.${path.basename(pdfPath)}.annot.json`);
  if (!checkReadPath(sidecar, ctx).ok) return new Map();

  const fs = hostSandboxFs(ctx);
  let data: Record<string, unknown>;
  try {
    const st = await fs.lstat(sidecar);
    if (!st.isFile() || st.size > MAX_BYTES) return new Map();
    const bytes = await fs.readFile(sidecar);
    if (bytes.length > MAX_BYTES) return new Map();
    data = record(JSON.parse(bytes.toString('utf8')));
  } catch {
    return new Map();
  }
  if (data.version !== 1 || !Array.isArray(data.annots)) return new Map();
  const pageNumbers = new Set(pages.map(page => page.page));
  const add = (zeroBased: unknown, note: string): void => {
    if (typeof zeroBased !== 'number' || !Number.isSafeInteger(zeroBased) || !pageNumbers.has(zeroBased + 1)) return;
    const page = zeroBased + 1;
    const list = byPage.get(page) ?? [];
    if (list.length < MAX_MARKS_PER_PAGE) list.push(note);
    else if (list.length === MAX_MARKS_PER_PAGE) list.push('Additional annotations omitted on this page.');
    byPage.set(page, list);
  };

  for (const value of data.annots) {
    const entry = record(value);
    if (typeof entry.type !== 'string' || !MARKS.has(entry.type)) continue;
    const quote = line(entry.text);
    const comment = line(entry.comment);
    const tags = Array.isArray(entry.tags) ? entry.tags.slice(0, 30).map(line).filter(Boolean) : [];
    const fields = [
      quote && `${entry.type === 'text' ? 'Page text' : 'Marked text'}: ${quote}`,
      comment && `Comment: ${comment}`,
      tags.length ? `Tags: ${tags.join(', ').slice(0, MAX_FIELD)}` : '',
    ].filter(Boolean);
    add(entry.page, fields.length ? `[${entry.type}] ${fields.join(' | ')}` : `[${entry.type}]`);
  }
  for (const [key, elements] of Object.entries(record(data.ink))) {
    if (!/^\d+$/.test(key) || !Array.isArray(elements)) continue;
    let handwriting = 0;
    for (const value of elements) {
      const entry = record(value);
      if (entry.isDeleted) continue;
      if (typeof entry.type === 'string' && SHAPES.has(entry.type)) {
        const note = line(record(entry.customData).betterPdfNote);
        add(Number(key), note ? `[${entry.type}] Comment: ${note}` : `[${entry.type}]`);
      } else if (entry.type === 'freedraw') handwriting++;
    }
    if (handwriting) add(Number(key), `[handwriting] ${handwriting} stroke(s); no transcription.`);
  }
  return new Map([...byPage].map(([page, notes]) => [page, notes.map(note => `- ${note}`).join('\n')]));
}
