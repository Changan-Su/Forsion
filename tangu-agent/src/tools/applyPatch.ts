/**
 * apply_patch 补丁解析 / 应用(纯逻辑,零运行时依赖,可独立单测)。
 *
 * 采用 Codex/OpenAI 公开的文本 apply_patch 信封——模型本身按此格式训练过,合规率最高:
 *
 *   *** Begin Patch
 *   *** Add File: path/new.txt
 *   +新文件第一行
 *   +新文件第二行
 *   *** Update File: path/existing.ts
 *   *** Move to: path/renamed.ts        (可选,紧跟 Update File)
 *   @@ 可选上下文头(类/函数名,仅辅助定位)
 *    不变的上下文行(前导空格)
 *   -被删除的行
 *   +新增的行
 *   *** Delete File: path/gone.txt
 *   *** End Patch
 *
 * 定位策略:每个 hunk 的 oldBlock(上下文 + 删除行)按三档找,前一档在整个剩余范围里都没有才进下一档:
 * 逐字相同 → 只忽略行尾空白 → 忽略首尾空白(缩进漂移)。最后一档分不清缩进不同的重复行,所以多处命中就抛,
 * 不取第一处。定位不到即抛(供调用方整体回滚,绝不半写)。
 *
 * 写回:行尾(LF / CRLF)与 BOM 不参与匹配。文件里没被删的行逐字节保留,补丁里的上下文行只用来定位;
 * 新增行的行尾跟被替换的行或相邻行;文件末尾有没有换行不变。
 *
 * 故意不做(vs Codex):tree-sitter heredoc 提取、PathUri 跨平台推断、streaming parser——
 * 那是 Codex 用 shell `apply_patch <<EOF` 投递补丁才需要;这里补丁经 native tool-call 当字符串参数传入。
 */

export interface Hunk {
  /** @@ 后的上下文头(仅辅助,不参与定位);可空。 */
  context?: string;
  /** 按序的行:' '=上下文不变,'-'=删除,'+'=新增。 */
  lines: Array<{ type: ' ' | '-' | '+'; text: string }>;
}

export type PatchOp =
  | { kind: 'add'; path: string; content: string }
  | { kind: 'delete'; path: string }
  | { kind: 'update'; path: string; movePath?: string; hunks: Hunk[] };

const SECTION_RE = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
const MOVE_RE = /^\*\*\* Move to: (.+)$/;

function isSectionHeader(line: string): boolean {
  return SECTION_RE.test(line) || line.trim() === '*** End Patch' || line.trim() === '*** Begin Patch';
}

/**
 * 解析 apply_patch 信封为操作列表。宽容(对齐 Codex lenient):允许无 *** Begin Patch(从首个 File 段起解析),
 * hunk 体里无前缀的行按上下文处理(定位不上会清晰报错而非静默吃掉)。解析不到任何改动 → 抛。
 */
export function parsePatch(text: string): PatchOp[] {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  // 跳到 *** Begin Patch;若先遇到 File 段则就地开始(宽容模型漏写信封头)。
  while (i < lines.length && lines[i].trim() !== '*** Begin Patch') {
    if (SECTION_RE.test(lines[i])) break;
    i++;
  }
  if (i < lines.length && lines[i].trim() === '*** Begin Patch') i++;

  const ops: PatchOp[] = [];
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '*** End Patch') break;
    const sec = SECTION_RE.exec(line);
    if (!sec) {
      i++; // 段外杂行(空行等)跳过
      continue;
    }
    const kind = sec[1];
    const filePath = sec[2].trim();
    i++;

    if (kind === 'Delete') {
      ops.push({ kind: 'delete', path: filePath });
      continue;
    }

    if (kind === 'Add') {
      const content: string[] = [];
      while (i < lines.length && !isSectionHeader(lines[i]) && lines[i].trim() !== '*** End Patch') {
        const l = lines[i];
        content.push(l.startsWith('+') ? l.slice(1) : l); // Add 行应为 '+' 前缀,宽容去前缀
        i++;
      }
      ops.push({ kind: 'add', path: filePath, content: content.join('\n') });
      continue;
    }

    // Update
    let movePath: string | undefined;
    const mv = i < lines.length ? MOVE_RE.exec(lines[i]) : null;
    if (mv) {
      movePath = mv[1].trim();
      i++;
    }
    const hunks: Hunk[] = [];
    let cur: Hunk | null = null;
    while (i < lines.length && !isSectionHeader(lines[i]) && lines[i].trim() !== '*** End Patch') {
      const l = lines[i];
      if (l.startsWith('@@')) {
        cur = { context: l.slice(2).trim() || undefined, lines: [] };
        hunks.push(cur);
        i++;
        continue;
      }
      if (!cur) {
        cur = { lines: [] };
        hunks.push(cur);
      }
      if (l === '') cur.lines.push({ type: ' ', text: '' }); // 裸空行 = 空白上下文行
      else if (l[0] === ' ' || l[0] === '-' || l[0] === '+') cur.lines.push({ type: l[0] as any, text: l.slice(1) });
      else cur.lines.push({ type: ' ', text: l }); // 无前缀 → 当上下文(定位不上会报错)
      i++;
    }
    ops.push({ kind: 'update', path: filePath, movePath, hunks });
  }

  if (ops.length === 0) {
    throw new Error('apply_patch: 未解析到任何文件改动(检查格式:*** Begin Patch / *** Update File: ... / *** End Patch)');
  }
  return ops;
}

/** 文件的一行。`eol` 只有最后一行是 ''(文件以换行结尾时,最后一行是空行);`no` = 盘上行号,补丁新增的行没有。 */
interface FileLine { text: string; eol: string; no?: number }

function splitLines(content: string): FileLine[] {
  const parts = content.split('\n');
  return parts.map((raw, i) => {
    if (i === parts.length - 1) return { text: raw, eol: '', no: i + 1 };
    return raw.endsWith('\r') ? { text: raw.slice(0, -1), eol: '\r\n', no: i + 1 } : { text: raw, eol: '\n', no: i + 1 };
  });
}

const indentOf = (s: string): string => /^[^\S\uFEFF]*/.exec(s)![0]; // 正文里的 U+FEFF 也算 \s,但不是缩进

/** 从 fromIdx 起定位 oldLines 连续块,返回起始下标;reindent = 靠忽略缩进才命中。找不到或分不清是哪一处就抛。 */
function findBlock(file: FileLine[], oldLines: string[], fromIdx: number): { idx: number; reindent: boolean } {
  const hits = (norm: (s: string) => string, max: number): number[] => {
    const want = oldLines.map(norm);
    const out: number[] = [];
    for (let i = fromIdx; i <= file.length - want.length && out.length < max; i++) {
      if (want.every((w, k) => norm(file[i + k].text) === w)) out.push(i);
    }
    return out;
  };
  const strict = hits((s) => s, 1)[0] ?? hits((s) => s.trimEnd(), 1)[0];
  if (strict !== undefined) return { idx: strict, reindent: false };
  const loose = hits((s) => s.trim(), Infinity);
  if (loose.length === 1) return { idx: loose[0], reindent: true };
  const head = JSON.stringify(oldLines.slice(0, 3).join('\n'));
  if (loose.length === 0) {
    throw new Error(`apply_patch: could not find the hunk's context and removed lines in the file: ${head}. ` +
      'The file may have changed, or the hunks are not in file order. Call read_file again and rebuild the patch from its current text.');
  }
  const at = loose.slice(0, 5).map((i) => file[i].no).join(', ') + (loose.length > 5 ? ', …' : '');
  throw new Error(`apply_patch: the hunk does not match the file's indentation, and ignoring indentation it matches ${loose.length} places (lines ${at}): ${head}. ` +
    'Call read_file again, copy the indentation exactly, and add more unchanged context lines around the change so it matches one place.');
}

/**
 * 忽略缩进才命中时,新增行的缩进要从补丁的换算成文件的,否则 Python / YAML 会被写坏。
 * 依次看:同一处被替换的行里缩进相同的 → 整块里缩进相同的 → 整块统一多出或少掉的一段。都推不出就抛。
 */
function fileIndentFor(text: string, removed: Array<[string, string]>, all: Array<[string, string]>): string {
  if (!text.trim()) return text;
  const indent = indentOf(text);
  const body = text.slice(indent.length);
  for (const pairs of [removed, all]) {
    const same = new Set(pairs.filter(([inPatch]) => inPatch === indent).map(([, inFile]) => inFile));
    if (same.size === 1) return [...same][0] + body;
  }
  const [p0, f0] = all[0];
  if (f0.endsWith(p0)) {
    const extra = f0.slice(0, f0.length - p0.length);
    if (all.every(([p, f]) => f === extra + p)) return extra + text;
  } else if (p0.endsWith(f0)) {
    const extra = p0.slice(0, p0.length - f0.length);
    if (indent.startsWith(extra) && all.every(([p, f]) => p === extra + f)) return text.slice(extra.length);
  }
  throw new Error(`apply_patch: the hunk's indentation differs from the file's, so the indentation of this added line is unclear: ${JSON.stringify(text)}. ` +
    'Call read_file again and copy the indentation exactly (tabs vs spaces included).');
}

/** 第 i 行缺行尾时用的:往前最近的,没有再往后,整个文件都没有就 LF。 */
function eolNear(lines: FileLine[], i: number): string {
  for (let k = i - 1; k >= 0; k--) if (lines[k].eol) return lines[k].eol;
  for (let k = i + 1; k < lines.length; k++) if (lines[k].eol) return lines[k].eol;
  return '\n';
}

/**
 * 把一组 hunk 应用到文件内容,返回新内容。hunk 按序左→右推进(游标避免回头误匹配)。
 * 任一 hunk 定位失败即抛(调用方据此整体放弃,保证原子性)。
 */
export function applyHunksToContent(content: string, hunks: Hunk[]): string {
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
  const endsWithNewline = content.endsWith('\n');
  let lines = splitLines(content.slice(bom.length));
  let cursor = 0;
  for (const hunk of hunks) {
    const oldLines = hunk.lines.filter((l) => l.type !== '+').map((l) => l.text);
    if (oldLines.length === 0) {
      throw new Error('apply_patch: a hunk has no context or removed lines, so it cannot be located. To insert text, include at least one unchanged line next to it.');
    }
    // read_file 的输出带着 BOM,模型可能把它连同首行抄进补丁
    if (bom && cursor === 0 && oldLines[0].startsWith(bom) && oldLines[0].trim() === lines[0].text.trim()) oldLines[0] = oldLines[0].slice(1);
    const { idx, reindent } = findBlock(lines, oldLines, cursor);
    const indents = (olds: string[], from: number): Array<[string, string]> =>
      olds.flatMap((o, k) => (o.trim() ? [[indentOf(o), indentOf(lines[from + k].text)] as [string, string]] : []));
    const all = reindent ? indents(oldLines, idx) : [];

    const next: FileLine[] = [];
    let at = idx;                 // 文件里下一条待消费的行
    let runStart = idx;           // 当前这处改动里第一条被删行
    let added = 0;                // 当前这处改动已写的新增行数
    for (const l of hunk.lines) {
      if (l.type === ' ') {
        next.push(lines[at++]);
        runStart = at;
        added = 0;
      } else if (l.type === '-') {
        at++;
      } else {
        const removed = lines.slice(runStart, at);
        const text = reindent
          ? fileIndentFor(l.text, indents(oldLines.slice(runStart - idx, at - idx), runStart), all)
          : l.text;
        const eol = (removed[added] ?? removed[removed.length - 1])?.eol
          || next[next.length - 1]?.eol || lines[idx - 1]?.eol || lines[at]?.eol || '';
        next.push({ text, eol });
        added++;
      }
    }
    lines = [...lines.slice(0, idx), ...next, ...lines.slice(at)];
    cursor = idx + next.length;
  }

  if (bom && lines[0] && lines[0].no === undefined && lines[0].text.startsWith(bom)) lines[0].text = lines[0].text.slice(1);
  // 只有最后一行可以没有行尾:原来的末行被挪到中间要补上,别的行成了末行按原文件末尾有没有换行来定
  const last = lines.length - 1;
  return bom + lines.map((l, i) => {
    if (i < last) return l.text + (l.eol || eolNear(lines, i));
    if (!l.text && !l.eol) return '';
    return l.text + (endsWithNewline ? l.eol || eolNear(lines, i) : '');
  }).join('');
}

/**
 * edit_file / multi_edit 的单处替换。CRLF 文件里模型写的 `\n` 也按换行匹配,替换时只动真正改了的那段,
 * 被替换的换行保留原来的行尾,多出来的跟这一段最后一行的行尾。参数里自己写了 `\r` 的、以及纯 LF 文件,逐字匹配、逐字照写。
 * 返回命中处数;正好一处时带 `next`。
 */
export function replaceUnique(text: string, oldStr: string, newStr: string): { count: number; next?: string } {
  const crlf = text.includes('\r\n') && !oldStr.includes('\r');
  const hay = crlf ? text.replace(/\r\n/g, '\n') : text;
  const start = hay.indexOf(oldStr);
  if (start === -1) return { count: 0 };
  if (hay.indexOf(oldStr, start + oldStr.length) !== -1) return { count: hay.split(oldStr).length - 1 };
  const end = start + oldStr.length;
  if (!crlf) return { count: 1, next: text.slice(0, start) + newStr + text.slice(end) };

  /** 归一后的下标 → 原文下标;落在换行前 = 落在 `\r` 前。 */
  const raw = (i: number): number => {
    let removed = 0;
    for (const m of text.matchAll(/\r\n/g)) {
      if (m.index - removed >= i) break;
      removed++;
    }
    return i + removed;
  };
  if (newStr.includes('\r')) return { count: 1, next: text.slice(0, raw(start)) + newStr + text.slice(raw(end)) };

  const shorter = Math.min(oldStr.length, newStr.length);
  let pre = 0;
  while (pre < shorter && oldStr[pre] === newStr[pre]) pre++;
  let suf = 0;
  while (suf < shorter - pre && oldStr[oldStr.length - 1 - suf] === newStr[newStr.length - 1 - suf]) suf++;
  const from = raw(start + pre);
  const to = raw(end - suf);
  const replaced = text.slice(from, to).match(/\r?\n/g) ?? [];
  const here = /\r?\n/.exec(text.slice(to))?.[0] ?? (/\r\n[^\n]*$/.test(text.slice(0, from)) ? '\r\n' : '\n');
  let k = 0;
  const mid = newStr.slice(pre, newStr.length - suf).replace(/\n/g, () => replaced[k++] ?? here);
  return { count: 1, next: text.slice(0, from) + mid + text.slice(to) };
}
