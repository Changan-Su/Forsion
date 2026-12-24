import { describe, it, expect } from 'vitest';
import { parsePatch, applyHunksToContent, type PatchOp } from '../src/tools/applyPatch.js';

const upd = (ops: PatchOp[]): Extract<PatchOp, { kind: 'update' }> => {
  const o = ops.find((x) => x.kind === 'update');
  if (!o || o.kind !== 'update') throw new Error('no update op');
  return o;
};

describe('parsePatch', () => {
  it('parses Add File content (strips + prefix)', () => {
    const ops = parsePatch(['*** Begin Patch', '*** Add File: a/new.txt', '+hello', '+world', '*** End Patch'].join('\n'));
    expect(ops).toEqual([{ kind: 'add', path: 'a/new.txt', content: 'hello\nworld' }]);
  });

  it('parses Delete File', () => {
    const ops = parsePatch('*** Begin Patch\n*** Delete File: gone.ts\n*** End Patch');
    expect(ops).toEqual([{ kind: 'delete', path: 'gone.ts' }]);
  });

  it('parses Update with typed hunk lines and Move to', () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: src/x.ts',
      '*** Move to: src/y.ts',
      '@@ foo',
      ' keep',
      '-old',
      '+new',
      '*** End Patch',
    ].join('\n');
    const u = upd(parsePatch(patch));
    expect(u.path).toBe('src/x.ts');
    expect(u.movePath).toBe('src/y.ts');
    expect(u.hunks).toHaveLength(1);
    expect(u.hunks[0].context).toBe('foo');
    expect(u.hunks[0].lines).toEqual([
      { type: ' ', text: 'keep' },
      { type: '-', text: 'old' },
      { type: '+', text: 'new' },
    ]);
  });

  it('is lenient: parses without Begin/End envelope', () => {
    const ops = parsePatch('*** Add File: z.txt\n+one');
    expect(ops).toEqual([{ kind: 'add', path: 'z.txt', content: 'one' }]);
  });

  it('throws when no file change parsed', () => {
    expect(() => parsePatch('just some text\nno markers')).toThrow();
  });
});

describe('applyHunksToContent', () => {
  const file = 'function foo() {\n  return 1;\n}\n';

  it('applies an exact-match update', () => {
    const u = upd(parsePatch(
      '*** Update File: f\n@@\n function foo() {\n-  return 1;\n+  return 2;\n }\n',
    ));
    expect(applyHunksToContent(file, u.hunks)).toBe('function foo() {\n  return 2;\n}\n');
  });

  it('falls back to whitespace-insensitive match on indentation drift, keeping the file\'s indentation', () => {
    const drifted = 'function foo() {\n        return 1;\n}\n'; // 8-space indent in file
    const u = upd(parsePatch(
      '*** Update File: f\n@@\n function foo() {\n-  return 1;\n+  return 2;\n }\n', // 2-space in patch
    ));
    expect(applyHunksToContent(drifted, u.hunks)).toBe('function foo() {\n        return 2;\n}\n');
  });

  it('applies multiple hunks left-to-right', () => {
    const src = 'a\nb\nc\nd\ne\n';
    const u = upd(parsePatch(
      '*** Update File: f\n@@\n a\n-b\n+B\n@@\n d\n-e\n+E\n',
    ));
    expect(applyHunksToContent(src, u.hunks)).toBe('a\nB\nc\nd\nE\n');
  });

  it('throws when a hunk context cannot be located (caller rolls back)', () => {
    const u = upd(parsePatch('*** Update File: f\n@@\n nonexistent\n-line\n+x\n'));
    expect(() => applyHunksToContent(file, u.hunks)).toThrow(/could not find/);
  });

  it('throws on an anchorless hunk (only additions, no context)', () => {
    const u = upd(parsePatch('*** Update File: f\n@@\n+just added')); // no trailing newline → no blank context anchor
    expect(() => applyHunksToContent(file, u.hunks)).toThrow();
  });
});

/** hunk 体 → 应用结果。body 不含 `@@` 时补一个。 */
const apply = (content: string, ...body: string[]): string => {
  const head = body[0]?.startsWith('@@') ? [] : ['@@'];
  return applyHunksToContent(content, upd(parsePatch(['*** Begin Patch', '*** Update File: f', ...head, ...body, '*** End Patch'].join('\n'))).hunks);
};
const crlf = (s: string): string => s.replace(/\n/g, '\r\n');

describe('applyHunksToContent:行尾', () => {
  const py = 'if x:\n    y = 1\ny = 1\nprint(y)\n';

  it('CRLF 与 LF 命中同一行:不会改到 if 里面那行', () => {
    expect(apply(py, '-y = 1', '+y = 2')).toBe('if x:\n    y = 1\ny = 2\nprint(y)\n');
    expect(apply(crlf(py), '-y = 1', '+y = 2')).toBe(crlf('if x:\n    y = 1\ny = 2\nprint(y)\n'));
  });

  it('CRLF 文件改完仍是 CRLF,上下文行不被补丁里的 LF 版本替换', () => {
    const f = 'import os\n\ndef f():\n    a = 1\n    b = 2\n    return a\n\nf()\n';
    expect(apply(crlf(f), ' def f():', '     a = 1', '-    b = 2', '+    b = 3', '+    c = 4', '     return a'))
      .toBe(crlf('import os\n\ndef f():\n    a = 1\n    b = 3\n    c = 4\n    return a\n\nf()\n'));
  });

  it('补丁文本自己带 CRLF 也一样', () => {
    const hunks = upd(parsePatch(crlf('*** Begin Patch\n*** Update File: f\n@@\n-y = 1\n+y = 2\n*** End Patch\n'))).hunks;
    expect(applyHunksToContent(crlf(py), hunks)).toBe(crlf('if x:\n    y = 1\ny = 2\nprint(y)\n'));
    expect(applyHunksToContent(py, hunks)).toBe('if x:\n    y = 1\ny = 2\nprint(y)\n');
  });

  it('混合行尾:没改动的行逐字节不变,替换行沿用被替换行的行尾,新增行跟上一行', () => {
    const mixed = 'a\r\nb\nc\r\nd\ne\r\n';
    expect(apply(mixed, ' a', '-b', '+B', ' c', '-d', '+D', ' e')).toBe('a\r\nB\nc\r\nD\ne\r\n');
    expect(apply(mixed, ' a', '+x', ' b', '+y', ' c')).toBe('a\r\nx\r\nb\ny\nc\r\nd\ne\r\n');
    expect(apply(mixed, '-a', '-b', '+A', '+B', '+C')).toBe('A\r\nB\nC\nc\r\nd\ne\r\n');
  });

  it('文件开头插入:没有上一行,跟下一行的行尾', () => {
    expect(apply('a\r\nb\r\n', '+top', ' a')).toBe('top\r\na\r\nb\r\n');
  });

  it('行内单独的 \\r 是正文,不当行尾', () => {
    expect(apply('p\rq\r\nb\r\n', '-b', '+B')).toBe('p\rq\r\nB\r\n');
  });
});

describe('applyHunksToContent:文件末尾与 BOM', () => {
  for (const [name, eol] of [['LF', '\n'], ['CRLF', '\r\n']] as const) {
    it(`${name} 无末尾换行:替换 / 追加 / 删除末行都不补换行,也不把两行粘在一起`, () => {
      const f = `a${eol}b`;
      expect(apply(f, '-b', '+c')).toBe(`a${eol}c`);
      expect(apply(f, '-b', '+c', '+d')).toBe(`a${eol}c${eol}d`);
      expect(apply(f, ' b', '+c')).toBe(`a${eol}b${eol}c`);
      expect(apply(f, ' a', '-b')).toBe('a');
    });
    it(`${name} 有末尾换行:替换 / 追加 / 删除末行后仍以换行结尾`, () => {
      const f = `a${eol}b${eol}`;
      expect(apply(f, '-b', '+c')).toBe(`a${eol}c${eol}`);
      expect(apply(f, ' b', '+c')).toBe(`a${eol}b${eol}c${eol}`);
      expect(apply(f, ' a', '-b')).toBe(`a${eol}`);
      // read_file 把末尾换行显示成一行空行,模型会把它当上下文带上,或在它后面接着写
      expect(apply(f, ' b', '+c', ' ')).toBe(`a${eol}b${eol}c${eol}`);
      expect(apply(f, ' b', ' ', '+c')).toBe(`a${eol}b${eol}${eol}c${eol}`);
      expect(apply(f, '-b', '-', '+c')).toBe(`a${eol}c${eol}`);
    });
  }
  it('整个文件删空 → 空内容', () => {
    expect(apply('a\r\n', '-a')).toBe('');
    expect(apply('a', '-a')).toBe('');
  });
  it('没有任何换行的单行文件:新增行用 LF', () => {
    expect(apply('a', ' a', '+b')).toBe('a\nb');
  });
  it('BOM 原样保留:首行当上下文、被替换、前面插行都不丢不重', () => {
    const f = '\uFEFFa\r\nb\r\n';
    expect(apply(f, ' a', '-b', '+B')).toBe('\uFEFFa\r\nB\r\n');
    expect(apply(f, '-a', '+A')).toBe('\uFEFFA\r\nb\r\n');
    expect(apply(f, '+top', ' a')).toBe('\uFEFFtop\r\na\r\nb\r\n');
    // read_file 的输出里带着 BOM,模型可能照抄进补丁
    expect(apply(f, '-\uFEFFa', '+\uFEFFA')).toBe('\uFEFFA\r\nb\r\n');
  });
  it('正文里的 U+FEFF(比如几个带 BOM 的文件拼起来)不当成文件的 BOM', () => {
    const f = '\uFEFFa\n\uFEFFb\nc\n';
    expect(apply(f, ' \uFEFFb', '-c', '+\uFEFFC')).toBe('\uFEFFa\n\uFEFFb\n\uFEFFC\n');
    expect(apply(f, '-b', '+B')).toBe('\uFEFFa\nB\nc\n');
  });
  it('BOM 不会把首行推到宽松档:首行精确匹配优先于后面的缩进行', () => {
    expect(apply('\uFEFFx = 1\n    x = 1\n    x = 1\n', '-x = 1', '+x = 2')).toBe('\uFEFFx = 2\n    x = 1\n    x = 1\n');
  });
});

describe('applyHunksToContent:空白回退', () => {
  it('只差行尾空白的一行优先于只差缩进的更早一行', () => {
    expect(apply('if x:\n    y = 1\ny = 1  \n', '-y = 1', '+y = 2')).toBe('if x:\n    y = 1\ny = 2\n');
  });
  it('上下文行写回文件原文(行尾空白、缩进都不用补丁里的)', () => {
    expect(apply('a  \n\tb\nc\n', ' a', '     b', '-c', '+C')).toBe('a  \n\tb\nC\n');
  });
  it('只差缩进且多处命中:不猜,报行号让模型重读', () => {
    const f = 'if a:\n    y = 1\nif b:\n    y = 1\n';
    expect(() => apply(f, '-y = 1', '+y = 2')).toThrow(/2 places \(lines 2, 4\).*read_file/s);
    expect(() => apply(crlf(f), '-y = 1', '+y = 2')).toThrow(/2 places \(lines 2, 4\)/);
  });
  it('报的行号是盘上的行号,不受前面 hunk 增删行影响', () => {
    const f = 'top\nif a:\n    y = 1\nif b:\n    y = 1\n';
    expect(() => apply(f, '@@', ' top', '+x', '+x', '@@', '-y = 1', '+y = 2')).toThrow(/lines 3, 5/);
  });
  it('只差缩进且唯一:新增行换成文件的缩进,相对缩进保留', () => {
    const f = 'class A:\n    def f(self):\n        return 1\n';
    expect(apply(f, '-def f(self):', '-    return 1', '+def f(self):', '+    if self.x:', '+        return 2', '+', '+    return 1'))
      .toBe('class A:\n    def f(self):\n        if self.x:\n            return 2\n\n        return 1\n');
    expect(apply('f:\n\ta\n\tb\n', ' f:', '     a', '+    x', '     b')).toBe('f:\n\ta\n\tx\n\tb\n'); // 文件用 tab、补丁用空格
  });
  it('只差缩进且推不出新增行的缩进:报错,不写可能错的缩进', () => {
    expect(() => apply('f:\n\ta\n', ' f:', '-    a', '+    if x:', '+        a')).toThrow(/indentation/);
  });
  it('重复行的精确匹配仍取游标之后的第一处', () => {
    expect(apply('a\r\nb\r\na\r\nb\r\n', '@@', '-b', '+1', '@@', '-b', '+2')).toBe('a\r\n1\r\na\r\n2\r\n');
  });
});

describe('applyHunksToContent:不变量(定种子随机)', () => {
  // 随机文件 + 由真实编辑生成的补丁。CRLF 版与 LF 版必须命中同一处;没改动的行逐字节不变。
  let seed = 20261224;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  it('apply(crlf(f)) === crlf(apply(f)),混合行尾只动改过的行', () => {
    for (let round = 0; round < 500; round++) {
      const n = 3 + rnd(8);
      const lines = Array.from({ length: n }, () => ['', '    '][rnd(2)] + 'abc'[rnd(3)]);
      const eols = lines.map(() => ['\n', '\r\n'][rnd(2)]);
      const at = rnd(n), from = Math.max(0, at - rnd(3)), to = Math.min(n, at + 1 + rnd(3));
      const body = lines.slice(from, to).flatMap((l, k) => (from + k === at ? ['-' + l, '+NEW'] : [' ' + l]));
      const lf = apply(lines.join('\n') + '\n', ...body);
      expect(apply(crlf(lines.join('\n') + '\n'), ...body)).toBe(crlf(lf));
      const hit = lf.split('\n').indexOf('NEW');
      expect(apply(lines.map((l, i) => l + eols[i]).join(''), ...body)).toBe(lines.map((l, i) => (i === hit ? 'NEW' : l) + eols[i]).join(''));
    }
  });
});
