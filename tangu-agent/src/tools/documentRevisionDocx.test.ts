import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTanguProfile } from '../profiles/tangu.js';
import { restoreCodeCheckpoint } from '../services/checkpoints.js';
import { digest } from './documentRevision.js';
import { docxText } from './documentPages.js';
import { DOCUMENT_REVISION_TOOLS, documentRevisionProvider, HOST_TOOLS } from './hostExec.js';
import { executeTool } from './registry.js';
import type { ToolContext } from './toolTypes.js';

const py = process.platform === 'win32' ? 'python' : 'python3';
const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relationships = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
const para = (i: number, text: string) => `<w:p><w:commentRangeStart w:id="${i}"/><w:r><w:t>${text}</w:t></w:r><w:commentRangeEnd w:id="${i}"/><w:r><w:commentReference w:id="${i}"/></w:r></w:p>`;
function parts() {
  return {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>`,
    '_rels/.rels': relationships(`<Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/>`),
    'word/_rels/document.xml.rels': relationships(`<Relationship Id="rId1" Type="${rel}/comments" Target="comments.xml"/>
      <Relationship Id="rId2" Type="${rel}/hyperlink" Target="https://example.org/reference" TargetMode="External"/>`),
    'word/document.xml': `<w:document xmlns:w="${ns}" xmlns:r="${rel}"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Locked</w:t></w:r></w:p>
      ${para(4, 'Budget &amp; plan')}${para(5, 'Other plan')}
      <w:p><w:hyperlink r:id="rId2"><w:r><w:t>Reference</w:t></w:r></w:hyperlink></w:p>
      <w:p><w:r><w:t>Two</w:t></w:r><w:r><w:t> runs</w:t></w:r></w:p>
      <w:sectPr/></w:body></w:document>`,
    'word/comments.xml': `<w:comments xmlns:w="${ns}"><w:comment w:id="4" w:author="Test A"><w:p><w:r><w:t>Approve</w:t></w:r></w:p></w:comment>
      <w:comment w:id="5" w:author="Test B"><w:p><w:r><w:t>Reject</w:t></w:r></w:p></w:comment></w:comments>`,
  };
}
function zip(data: Record<string, string>) {
  return execFileSync(py, ['-I', '-S', '-c', `import io, sys, json, zipfile
buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
    for k,v in json.load(sys.stdin).items(): z.writestr(k,v)
sys.stdout.buffer.write(buf.getvalue())`], { input: JSON.stringify(data) });
}
function unzip(bytes: Buffer): Record<string, string> {
  return JSON.parse(execFileSync(py, ['-I', '-S', '-c', `import io, sys, json, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
    print(json.dumps({k:z.read(k).decode('utf8') for k in z.namelist()}))`], { input: bytes }).toString());
}
const original = zip(parts());
const change = { paragraph: 2, before: 'Budget & plan', after: 'Budget <revised> & costs', basis: 'quote' };
const item = { path: 'draft.docx', to: 'copy.docx', baseDigest: digest(original), changes: [change], scope: 'body', lockTitle: true };
let ctx: ToolContext;
let dir: string;
const file = (name: string) => path.join(dir, name);
const read = (args = {}) => HOST_TOOLS.read_document.execute({ path: item.path, revisionDetails: true, ...args }, ctx);
async function run(items: unknown[], save = false, options: Partial<ToolContext> = {}) {
  const name = save ? 'save_document_revision' : 'preview_document_revision';
  return JSON.parse(await DOCUMENT_REVISION_TOOLS[name].execute({ items }, { ...ctx, userConfirmedCall: save, ...options })).results;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'word-revision-'));
  vi.stubEnv('TANGU_HOME', file('test-home'));
  await fs.writeFile(file(item.path), original);
  ctx = { userId: 'u', sessionId: 's', appId: 'app', runId: 'r', cwd: dir, execMode: 'host', hostSandbox: { mode: 'off', network: 'deny' } } as ToolContext;
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(dir, { recursive: true, force: true }); });

describe('native DOCX body revisions', () => {
  it('reads separate comments with paragraph provenance and no fabricated pages', async () => {
    const text = await read({ search: 'Approve' });
    expect(text).toContain(item.baseDigest);
    expect(text).toContain('"paragraph":2,"text":"Budget & plan","comments":[{"id":"4","author":"Test A","text":"Approve"}],"editable":true');
    expect(text).not.toMatch(/#page=|Reject/);
    expect(await read({ pages: '2' })).toMatch(/^Error:/);
  });

  it('edits only the selected XML content, keeps anchored comments, links and heading, then rewinds the binary copy', async () => {
    const [p] = await run([item]);
    expect(p, p.reason).toMatchObject({ status: 'preview', lockTitle: true, changes: [{
      locator: { paragraph: 2 }, comments: ['4'], field: 'body', before: change.before, after: change.after,
    }] });
    expect(await fs.readdir(dir)).toEqual([item.path]);
    const profile = createTanguProfile({ sandboxMode: 'none' });
    profile.toolLoadout.providers = [documentRevisionProvider];
    const result = await executeTool({ id: 'x', type: 'function', function: { name: 'save_document_revision',
      arguments: JSON.stringify({ items: [{ ...item, previewId: p.previewId }] }) } }, { ...ctx, profile, userConfirmedCall: true });
    expect(result.isError, result.result).toBe(false);
    expect(JSON.parse(result.result).results[0]).toMatchObject({ status: 'saved', baseDigest: item.baseDigest });
    const output = await fs.readFile(file(item.to));
    const expected = parts();
    expected['word/document.xml'] = expected['word/document.xml'].replace('Budget &amp; plan','Budget &lt;revised&gt; &amp; costs');
    expect(unzip(output)).toEqual(expected);
    expect(docxText(output)).toContain(change.after);
    expect(await read({ path: item.to, search: 'Approve' })).toContain(change.after);
    expect((await restoreCodeCheckpoint('s', 'r')).deleted).toEqual([file(item.to)]);
    expect(await fs.readFile(file(item.path))).toEqual(original);
  });

  it('refuses heading, hyperlink, split runs, page guesses, ambiguous selection or a native comment rewrite', async () => {
    const changes = ['Locked','Budget & plan','Other plan','Reference','Two runs'].flatMap((before, i) =>
      [0,3,4].includes(i) ? [{ ...change, paragraph: i + 1, before }] : []);
    const attempts = [...changes, { ...change, page: 2 }, { ...change, basis: 'comment', commentId: '4', before: 'Approve' }];
    const plans = [...attempts.map(c => ({ ...item, changes: [c] })), { ...item, changes: [change,change] },
      { ...item, lockTitle: false }, { ...item, to: item.path }];
    expect((await run(plans)).map((r: any) => r.status)).toEqual(plans.map(() => 'skipped'));
    expect(await fs.readdir(dir)).toEqual([item.path]);
  });

  it('compares conflicting comments by exact ID and paragraph, separating quote, inference and proposal', async () => {
    const first = { ...change, basis: 'comment', commentId: '4', before: 'Approve' };
    const second = { ...first, paragraph: 3, commentId: '5', before: 'Reject' };
    const plan = { path: item.path, baseDigest: item.baseDigest, to: 'review.txt', changes: [first, second, { ...change, basis: 'inference' }, change] };
    const [p, bad] = await run([plan, { ...plan, changes: [{ ...first, commentId: '5' }] }]);
    expect(bad.status).toBe('skipped');
    expect((await run([{ ...plan, previewId: p.previewId }], true))[0].status).toBe('saved');
    const review = await fs.readFile(file(plan.to), 'utf8');
    for (const s of [item.baseDigest, 'Body paragraph 2 · Source comment #4','Body paragraph 3 · Source comment #5',
      'Source comment\nApprove', 'Source comment\nReject', 'Evidence for inference', 'Source quote', 'Proposal']) expect(review).toContain(s);
    expect(review).not.toContain('#page=');
  });

  it('rejects joined or space-normalized quotes and saves exact DOCX line breaks and tabs', async () => {
    const data = parts();
    const runs = '<w:r><w:t>Do</w:t><w:br/><w:t>not</w:t></w:r><w:r><w:tab/><w:t>sign</w:t><w:cr/><w:t>yet</w:t></w:r>';
    data['word/comments.xml'] = data['word/comments.xml'].replace('<w:r><w:t>Approve</w:t></w:r>',
      '<w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>' + runs + '</w:p><w:p><w:r><w:t>Review</w:t></w:r>');
    data['word/document.xml'] = data['word/document.xml'].replace('<w:r><w:t>Budget &amp; plan</w:t></w:r>', runs);
    const source = zip(data);
    await fs.writeFile(file(item.path), source);
    const body = 'Do\nnot\tsign\nyet';
    const comment = body + '\nReview';
    const quote = { ...change, before: body };
    const note = { ...change, basis: 'comment', commentId: '4', before: comment };
    const plan = { path: item.path, to: 'review.txt', baseDigest: digest(source), changes: [quote, note] };
    const invalid = [{ ...note, before: 'Donotsignyet\nReview' }, { ...note, before: 'Do not sign yet\nReview' },
      { ...note, before: comment.replace('\t', '') }, { ...quote, before: 'Donotsignyet' }];
    const [preview, ...rejected] = await run([plan, ...invalid.map(c => ({ ...plan, changes: [c] }))]);
    expect(rejected.map(r => r.status)).toEqual(invalid.map(() => 'skipped'));
    expect(preview.status).toBe('preview');
    expect((await run([{ ...plan, previewId: preview.previewId }], true))[0].status).toBe('saved');
    const review = await fs.readFile(file(plan.to), 'utf8');
    expect(review).toContain('Source quote\n' + body + '\nProposal');
    expect(review).toContain('Source comment\n' + comment + '\nProposal');
    expect(await fs.readFile(file(item.path))).toEqual(source);
  });

  it('skips changed comments and refuses existing destinations even with a valid preview', async () => {
    const [p] = await run([item]);
    const approved = { ...item, previewId: p.previewId };
    const changed = parts();
    changed['word/comments.xml'] = changed['word/comments.xml'].replace('Approve','Revisit');
    await fs.writeFile(file(item.path), zip(changed));
    expect((await run([approved], true))[0].status).toBe('skipped');
    await fs.writeFile(file(item.path), original);
    await fs.writeFile(file(item.to), 'already here');
    expect((await run([approved], true))[0].status).toBe('conflict');
    expect(await fs.readFile(file(item.to),'utf8')).toBe('already here');
  });

  it('rejects broken anchors, signed packages and unavailable Python without rebuilding from text', async () => {
    const broken = parts();
    broken['word/document.xml'] = broken['word/document.xml'].replace('w:commentRangeEnd w:id="4"', 'w:commentRangeEnd w:id="7"');
    const crossing = parts();
    crossing['word/document.xml'] = crossing['word/document.xml'].replace('<w:commentRangeStart w:id="5"/>', '')
      .replace('<w:p><w:pPr>', '<w:p><w:commentRangeStart w:id="5"/><w:pPr>');
    for (const data of [broken, crossing, { ...parts(), '_xmlsignatures/sig1.xml': 'signed' }]) {
      const bytes = zip(data);
      await fs.writeFile(file(item.path), bytes);
      expect((await run([{ ...item, baseDigest: digest(bytes) }]))[0].status).toBe('skipped');
    }
    await fs.writeFile(file(item.path), original);
    vi.stubEnv('TANGU_PYTHON_BIN', file('missing-python'));
    expect((await run([item]))[0].reason).toContain('.txt comparison');
    expect(await fs.readdir(dir)).toEqual([item.path]);
  });

  if (process.env.I8_SOFFICE) it('reopens a saved draft in isolated LibreOffice and verifies both annotated ranges after round-trip', async () => {
    const [p] = await run([item]);
    expect((await run([{ ...item, previewId: p.previewId }], true))[0].status).toBe('saved');
    await fs.mkdir(file('export'));
    execFileSync(process.env.I8_SOFFICE!, ['-env:UserInstallation=' + pathToFileURL(file('profile')).href,
      '--headless', '--convert-to', 'docx', '--outdir', file('export'), file(item.to)], { timeout: 30_000 });
    const output = unzip(await fs.readFile(file('export/copy.docx')));
    expect(output['word/comments.xml']).toContain('Approve');
    expect(output['word/comments.xml']).toContain('Reject');
    for (const [text, note] of [[change.after,'Approve'],['Other plan','Reject']]) {
      const found = await read({ path: 'export/copy.docx', search: note });
      const rows = found.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
      expect(rows).toMatchObject([{ text, comments: [{ text: note }] }]);
    }
  }, 40_000);
});
