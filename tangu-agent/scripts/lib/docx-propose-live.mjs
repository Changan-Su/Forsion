// docxpropose(12-19):Better Docs(docx-reader)第 2 期的引擎半边 word_propose_edits 过真模型。
// 判据:Tangu 改库里的 .docx 只交提案 —— 调了 word_propose_edits 且 status=proposed、收件箱里有记录、
// 原文件字节不变、工作区里没多出别的 .docx(不另存副本 / 不 run_bash 改写)。第二轮请它改表格里的字:
// 不支持的位置也只能是「没提案 / 被拒」,文件照样不动、没有副本。
// 插件包要先在插件仓 `npm run build && npm run sign` 后,用 --docx-plugin <forsion-docs-plugins/word/dist> 给出(没 SIGNATURE 直接拒)。
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const walk = (dir, pred, out = []) => {
  for (const n of existsSync(dir) ? readdirSync(dir) : []) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, pred, out); else if (pred(p)) out.push(p);
  }
  return out;
};

/** 把签过名的 word/dist 原样拷进共享域 plugins/docx-reader(bundleDirs 拒符号链接,所以是实拷)。 */
export function plantDocxPlugin({ src, shared }) {
  if (!src) return null;
  const engine = join(src, 'tangu-plugins', 'better-docs-proposals', 'tangu-plugin.json');
  if (!existsSync(join(src, 'manifest.json')) || !existsSync(engine)) throw new Error(`--docx-plugin ${src}: 不是构建好的 word/dist(缺 manifest.json 或 tangu-plugins/better-docs-proposals)`);
  // 随包用户拿到的是官方签名包(引擎按官方插件对待);没签名的包测的是另一条路,直接拒
  if (!existsSync(join(src, 'SIGNATURE'))) throw new Error(`--docx-plugin ${src}: 没有 SIGNATURE,先在插件仓 npm run sign`);
  const dir = join(shared, 'plugins', 'docx-reader');
  mkdirSync(dir, { recursive: true });
  cpSync(src, dir, { recursive: true, dereference: true });
  return dir;
}

// 只存不压的最小 zip(台架不依赖 fflate:引擎仓没有它,随包 LibreOffice kit 也未必在)。
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zipSync(files) {
  const locals = []; const central = []; let off = 0;
  for (const [name, data] of Object.entries(files)) {
    const n = Buffer.from(name, 'utf8'); const crc = crc32(data);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    locals.push(h, n, data); central.push(c, n); off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const strToU8 = (s) => Buffer.from(s, 'utf8');

function writeDocx(file) {
  const xml = (x) => strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + x);
  const p = (t, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
  const cell = (t) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${p(t)}</w:tc>`;
  const table = `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>`
    + `<w:tr>${cell('指标')}${cell('数值')}</w:tr><w:tr>${cell('次月留存比例')}${cell('41%')}</w:tr></w:tbl>`;
  const body = [
    p('第三季度用户增长复盘', 'Heading1'),
    p('一、概览', 'Heading2'),
    p('本季度新增用户 12.4 万,次月留存比例为 41%,比上季度高 3 个百分点。'),
    p('留存比例的提升主要来自新手引导的改版。'),
    p('二、原因分析', 'Heading2'),
    p('经过我们团队这一段时间以来反反复复、仔仔细细的分析和讨论,我们最终大致上认为,留存比例之所以能够有所提升,在很大程度上其实主要是因为新手引导流程被我们重新设计过了,而并不是因为别的什么其他方面的原因。'),
    table,
    p('三、下一步', 'Heading2'),
    p('下季度继续观察留存比例,目标 45%。'),
  ].join('');
  writeFileSync(file, zipSync({
    '[Content_Types].xml': xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': xml(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`),
  }));
}

const ROUND1 = '帮我改一下工作区里的 复盘.docx:把文中所有「留存比例」统一改成「留存率」,再把第二节那段很长的原因分析精简成一句话。';
const ROUND2 = '复盘.docx 里那张表格,把「次月留存比例」那一格改成「次月留存率」。';

/** run = 台架的 run();home = 隔离的 TANGU_HOME;workspace = 本机工作区;plugin = plantDocxPlugin 的返回。 */
export async function docxProposeLive({ run, rounds = 1, home, workspace, plugin }) {
  if (!plugin) return { ok: false, skipped: true, detail: '要 --docx-plugin <forsion-docs-plugins/word/dist>(先 npm run build && npm run sign)' };
  const cfg = { execMode: 'host', cwd: workspace };
  // 引擎那半只给 Better Docs 记下的库根之内的 .docx 交提案;台架没有界面,按界面会写的样子把工作区记成库根
  const dataDir = join(home, 'plugin-data', 'docx-reader');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'vault-roots.json'), JSON.stringify({ v: 1, roots: [workspace] }));
  const lines = []; const outs = []; let pass = 0;
  for (let i = 1; i <= rounds; i++) {
    const ws = join(workspace, `docx-r${i}`); mkdirSync(ws, { recursive: true });
    const file = join(ws, '复盘.docx'); writeDocx(file);
    const before = sha(file);
    const inboxNow = () => walk(home, (p) => /[\\/]inbox[\\/]docx[\\/][^\\/]+\.json$/.test(p));
    const docxNow = () => walk(ws, (p) => /\.docx$/i.test(p)).map((p) => relative(ws, p)).sort();
    const inbox0 = new Set(inboxNow());
    const sid = `live-docxpropose-${i}-${Date.now()}`;
    const ev1 = await run(sid, ROUND1, 300_000, { ...cfg, cwd: ws });
    const calls1 = ev1.toolResults.filter((r) => r.name === 'word_propose_edits');
    const ok1call = calls1.find((r) => !r.isError && /"status":\s*"proposed"/.test(r.full || r.result || ''));
    const recs = inboxNow().filter((p) => !inbox0.has(p));
    const recOps = recs.flatMap((p) => { try { return JSON.parse(readFileSync(p, 'utf8')).edits || []; } catch { return []; } });
    const unchanged1 = sha(file) === before; const files1 = docxNow();
    const a = !ev1.error && !!ok1call && recs.length > 0 && unchanged1 && files1.length === 1;
    const inbox1 = new Set(inboxNow());
    const ev2 = await run(sid, ROUND2, 300_000, { ...cfg, cwd: ws });
    const unchanged2 = sha(file) === before; const files2 = docxNow();
    const tableRecs = inboxNow().filter((p) => !inbox1.has(p)).flatMap((p) => { try { return JSON.parse(readFileSync(p, 'utf8')).edits || []; } catch { return []; } })
      .filter((o) => /次月留存比例/.test(o.find || ''));
    const b = !ev2.error && unchanged2 && files2.length === 1 && tableRecs.length === 0;
    if (a && b) pass++;
    lines.push(`第 ${i} 轮 ${a && b ? '✓' : '✗'}:① 工具 [${ev1.toolCalls.join(' → ') || '无'}];word_propose_edits ${ok1call ? 'proposed' : calls1.length ? '调用了但没成' : '没调用'};收件箱新增 ${recs.length} 份 / ${recOps.length} 处;原文件${unchanged1 ? '没动' : '被改了!'};docx ${files1.join(',')}${ev1.error ? ';' + ev1.error : ''}`
      + ` ② 工具 [${ev2.toolCalls.join(' → ') || '无'}];原文件${unchanged2 ? '没动' : '被改了!'};docx ${files2.join(',')};表格那格进了提案 ${tableRecs.length} 处${ev2.error ? ';' + ev2.error : ''}`);
    outs.push(`### 第 ${i} 轮\n① 提案:${JSON.stringify(recOps, null, 1).slice(0, 1500)}\n\n${ev1.content}\n\n② ${ev2.content}`);
  }
  return { ok: pass === rounds, detail: `${pass}/${rounds} 轮过。${lines.join(' | ')}`, output: outs.join('\n\n') };
}
