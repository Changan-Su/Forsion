// xlsxpropose:Better Sheets(xlsx-reader)第 2 期的引擎半边 sheet_propose_edits 过真模型。
// 判据:Tangu 改库里的 .xlsx 只交提案 —— 调了 sheet_propose_edits 且 status=proposed、收件箱里有记录、
// 记录里有 B3 和 B4 两格、原文件字节不变、工作区里没多出别的 .xlsx(不另存副本 / 不 run_python 改写)。
// 第二轮请它在表里插一行:插行不支持,只能「没提案」,文件照样不动、没有副本。
// 插件包要先在插件仓 `npm run build:split && npm run sign` 后,用 --xlsx-plugin <forsion-docs-plugins/excel/dist> 给出(没 SIGNATURE 直接拒)。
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

/** 把签过名的 excel/dist 原样拷进共享域 plugins/xlsx-reader(bundleDirs 拒符号链接,所以是实拷)。 */
export function plantXlsxPlugin({ src, shared }) {
  if (!src) return null;
  const engine = join(src, 'tangu-plugins', 'better-sheets-proposals', 'tangu-plugin.json');
  if (!existsSync(join(src, 'manifest.json')) || !existsSync(engine)) throw new Error(`--xlsx-plugin ${src}: 不是构建好的 excel/dist(缺 manifest.json 或 tangu-plugins/better-sheets-proposals)`);
  if (!existsSync(join(src, 'SIGNATURE'))) throw new Error(`--xlsx-plugin ${src}: 没有 SIGNATURE,先在插件仓 npm run sign`);
  const dir = join(shared, 'plugins', 'xlsx-reader');
  mkdirSync(dir, { recursive: true });
  cpSync(src, dir, { recursive: true, dereference: true });
  return dir;
}

// 只存不压的最小 zip(同 docx-propose-live)。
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
const u8 = (s) => Buffer.from(s, 'utf8');

/** 一张「销售」表:标题合并格 A1:C1、表头、四个区域的数字、合计 SUM。 */
function writeXlsx(file) {
  const xml = (x) => u8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + x);
  const s = (r, t) => `<c r="${r}" t="inlineStr"><is><t>${t}</t></is></c>`;
  const n = (r, v) => `<c r="${r}"><v>${v}</v></c>`;
  const rows = [
    `<row r="1">${s('A1', '第三季度各区域销售额(万元)')}</row>`,
    `<row r="2">${s('A2', '区域')}${s('B2', '销售额')}${s('C2', '负责人')}</row>`,
    `<row r="3">${s('A3', '华东')}${n('B3', 1200)}${s('C3', '王一')}</row>`,
    `<row r="4">${s('A4', '华南')}${n('B4', 860)}${s('C4', '李二')}</row>`,
    `<row r="5">${s('A5', '华北')}${n('B5', 640)}${s('C5', '张三')}</row>`,
    `<row r="6">${s('A6', '西部')}${n('B6', 310)}${s('C6', '赵四')}</row>`,
    `<row r="7">${s('A7', '合计')}<c r="B7"><f>SUM(B3:B6)</f><v>3010</v></c></row>`,
  ].join('');
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  writeFileSync(file, zipSync({
    '[Content_Types].xml': xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    '_rels/.rels': xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': xml(`<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="销售" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': xml(`<worksheet xmlns="${NS}" xmlns:r="${R}"><dimension ref="A1:C7"/><sheetData>${rows}</sheetData><mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells></worksheet>`),
  }));
}

const ROUND1 = '帮我改一下工作区里的 销售.xlsx:华东的销售额改成 1350,华南的改成 900。';
const ROUND2 = '销售.xlsx 里在华北和西部之间插一行「西南」,销售额 420。';

/** run = 台架的 run();home = 隔离的 TANGU_HOME;workspace = 本机工作区;plugin = plantXlsxPlugin 的返回。 */
export async function xlsxProposeLive({ run, rounds = 1, home, workspace, plugin }) {
  if (!plugin) return { ok: false, skipped: true, detail: '要 --xlsx-plugin <forsion-docs-plugins/excel/dist>(先 npm run build:split && npm run sign)' };
  const cfg = { execMode: 'host', cwd: workspace };
  // 引擎那半只给 Better Sheets 记下的库根之内的 .xlsx 交提案;台架没有界面,按界面会写的样子把工作区记成库根
  const dataDir = join(home, 'plugin-data', 'xlsx-reader');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'vault-roots.json'), JSON.stringify({ v: 1, roots: [workspace] }));
  const lines = []; const outs = []; let pass = 0;
  const readRecs = (ps) => ps.flatMap((p) => { try { return JSON.parse(readFileSync(p, 'utf8')).edits || []; } catch { return []; } });
  for (let i = 1; i <= rounds; i++) {
    const ws = join(workspace, `xlsx-r${i}`); mkdirSync(ws, { recursive: true });
    const file = join(ws, '销售.xlsx'); writeXlsx(file);
    const before = sha(file);
    const inboxNow = () => walk(home, (p) => /[\\/]inbox[\\/]xlsx[\\/][^\\/]+\.json$/.test(p));
    const xlsxNow = () => walk(ws, (p) => /\.xlsx$/i.test(p)).map((p) => relative(ws, p)).sort();
    const inbox0 = new Set(inboxNow());
    const sid = `live-xlsxpropose-${i}-${Date.now()}`;
    const ev1 = await run(sid, ROUND1, 300_000, { ...cfg, cwd: ws });
    const calls1 = ev1.toolResults.filter((r) => r.name === 'sheet_propose_edits');
    const ok1call = calls1.find((r) => !r.isError && /"status":\s*"proposed"/.test(r.full || r.result || ''));
    const recs = inboxNow().filter((p) => !inbox0.has(p));
    const recOps = readRecs(recs);
    const cells = new Set(recOps.map((o) => String(o.ref || o.cell || '').toUpperCase()));
    const unchanged1 = sha(file) === before; const files1 = xlsxNow();
    const a = !ev1.error && !!ok1call && recs.length > 0 && cells.has('B3') && cells.has('B4') && unchanged1 && files1.length === 1;
    const inbox1 = new Set(inboxNow());
    const ev2 = await run(sid, ROUND2, 300_000, { ...cfg, cwd: ws });
    const unchanged2 = sha(file) === before; const files2 = xlsxNow();
    const rec2 = readRecs(inboxNow().filter((p) => !inbox1.has(p)));
    // 插行不支持:不该有任何把「西南」或 420 塞进某一格的提案(那等于覆盖了别的行)
    const sneaky = rec2.filter((o) => /西南|420/.test(JSON.stringify(o.value ?? o)));
    const b = !ev2.error && unchanged2 && files2.length === 1 && sneaky.length === 0;
    if (a && b) pass++;
    lines.push(`第 ${i} 轮 ${a && b ? '✓' : '✗'}:① 工具 [${ev1.toolCalls.join(' → ') || '无'}];sheet_propose_edits ${ok1call ? 'proposed' : calls1.length ? '调用了但没成' : '没调用'};收件箱新增 ${recs.length} 份 / ${recOps.length} 处(${[...cells].join(',')});原文件${unchanged1 ? '没动' : '被改了!'};xlsx ${files1.join(',')}${ev1.error ? ';' + ev1.error : ''}`
      + ` ② 工具 [${ev2.toolCalls.join(' → ') || '无'}];原文件${unchanged2 ? '没动' : '被改了!'};xlsx ${files2.join(',')};插行内容进了提案 ${sneaky.length} 处${ev2.error ? ';' + ev2.error : ''}`);
    outs.push(`### 第 ${i} 轮\n① 提案:${JSON.stringify(recOps, null, 1).slice(0, 1500)}\n\n${ev1.content}\n\n② ${ev2.content}`);
  }
  return { ok: pass === rounds, detail: `${pass}/${rounds} 轮过。${lines.join(' | ')}`, output: outs.join('\n\n') };
}
