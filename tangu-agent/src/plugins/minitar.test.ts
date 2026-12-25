/**
 * minitar 解包契约:自写一个极小 tar writer 造 fixture(untar 的逆操作),覆盖普通文件/mode/目录忽略/
 * GNU longname/pax path/checksum 校验/symlink 拒绝。writer 只服务测试,不进生产。
 */
import { describe, it, expect } from 'vitest';
import { untar, stripTopDir } from './minitar.js';

const BLOCK = 512;

/** 造一个 512 字节 tar header(ustar)。checksum 按标准:先填 8 空格算无符号和,再写回。 */
function header(name: string, size: number, type = '0', mode = 0o644): Buffer {
  const h = Buffer.alloc(BLOCK);
  h.write(name.slice(0, 100), 0, 'utf8');
  h.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8);
  h.write('0'.padStart(7, '0') + '\0', 108, 8); // uid
  h.write('0'.padStart(7, '0') + '\0', 116, 8); // gid
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12);
  h.write('0'.padStart(11, '0') + '\0', 136, 12); // mtime
  h.write(type, 156, 1);
  h.write('ustar\0', 257, 6);
  h.write('00', 263, 2);
  h.write('        ', 148, 8); // checksum 占位=8 空格
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}

function block(name: string, content: Buffer | string = '', type = '0', mode = 0o644): Buffer {
  const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  const pad = Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK);
  return Buffer.concat([header(name, data.length, type, mode), data, pad]);
}

/** pax record: "len key=value\n",len 含自身位数(迭代到稳定)。 */
function paxRecord(key: string, val: string): string {
  const tail = ` ${key}=${val}\n`;
  let len = tail.length;
  let size = len;
  do { len = size; size = String(len).length + tail.length; } while (size !== len);
  return String(len) + tail;
}

function makeTar(blocks: Buffer[]): Buffer {
  return Buffer.concat([...blocks, Buffer.alloc(BLOCK * 2)]); // 两个全零块结束
}

describe('minitar untar', () => {
  it('解普通文件并保 mode(& 0o777)', () => {
    const tar = makeTar([block('package/index.js', 'hi', '0', 0o755)]);
    const e = untar(tar);
    expect(e).toHaveLength(1);
    expect(e[0].path).toBe('package/index.js');
    expect(e[0].data.toString()).toBe('hi');
    expect(e[0].mode).toBe(0o755);
  });

  it('忽略目录条目(type 5)', () => {
    const tar = makeTar([block('package/', '', '5'), block('package/a.js', 'x')]);
    expect(untar(tar).map((e) => e.path)).toEqual(['package/a.js']);
  });

  it('拒绝 symlink 条目(type 2)', () => {
    const tar = makeTar([block('package/link', '', '2')]);
    expect(() => untar(tar)).toThrow(/条目类型/);
  });

  it('checksum 损坏 → 抛错', () => {
    const tar = makeTar([block('package/a.js', 'x')]);
    tar[10] ^= 0xff; // 破坏 name(进而 checksum 不符)
    expect(() => untar(tar)).toThrow(/checksum/);
  });

  it('size 是负数的 header → 抛错,不原地打转(改过 size 的 header 校验和照样能算对)', () => {
    const h = header('package/a.js', 0);
    h.write('-0000001000\0', 124, 12); // parseInt('-0000001000', 8) = -512
    h.write('        ', 148, 8);
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += h[i];
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    expect(() => untar(makeTar([h]))).toThrow(/invalid entry size or truncated data/);
  });

  it('数据段比 header 声明的短(截断的归档)→ 抛错', () => {
    const full = block('package/a.js', 'x'.repeat(2000));
    expect(() => untar(full.subarray(0, BLOCK + 1000))).toThrow(/invalid entry size or truncated data/);
  });

  it('GNU longname(type L)覆盖下一条目的 name', () => {
    const longName = 'package/' + 'nested/'.repeat(20) + 'deep.js';
    const tar = makeTar([
      block('././@LongLink', longName + '\0', 'L'),
      block('package/placeholder', 'body'), // name 被 longName 覆盖
    ]);
    const e = untar(tar);
    expect(e).toHaveLength(1);
    expect(e[0].path).toBe(longName);
    expect(e[0].data.toString()).toBe('body');
  });

  it('pax path= 覆盖长文件名', () => {
    const longName = 'package/' + 'x/'.repeat(60) + 'file.js';
    const tar = makeTar([
      block('PaxHeader/0', paxRecord('path', longName), 'x'),
      block('package/placeholder.js', 'content'),
    ]);
    const e = untar(tar);
    expect(e[0].path).toBe(longName);
    expect(e[0].data.toString()).toBe('content');
  });

  it('多文件顺序保留', () => {
    const tar = makeTar([block('package/a', 'A'), block('package/b/c', 'C')]);
    expect(untar(tar).map((e) => e.path)).toEqual(['package/a', 'package/b/c']);
  });
});

describe('minitar pax 记录', () => {
  // "000…01 path=x\n":记录长度只有 1,跨不过它自己的长度字段。旧写法每次只往前挪 len 个字符,
  // 又从头扫到同一个空格、再解析一遍整段数字,耗时随数据长度平方增长:构造的小包就能长时间卡住事件循环。
  const shortLenPax = (zeros: number) =>
    makeTar([block('PaxHeader/0', '0'.repeat(zeros) + '1 path=x\n', 'x'), block('package/a.js', 'hi')]);
  /** 跑三次取最快的一次:CI 机器偶尔会被挂起几百毫秒,只量一次可能误报。 */
  const fastestMs = (run: () => void) =>
    Math.min(...[0, 1, 2].map(() => { const t0 = performance.now(); run(); return performance.now() - t0; }));

  it('记录长度跨不过自己的长度字段 → 不再往下解,条目名回落到 header 里的名字', () => {
    expect(untar(shortLenPax(8)).map((e) => e.path)).toEqual(['package/a.js']);
    expect(untar(makeTar([block('PaxHeader/0', '1 path=x\n', 'x'), block('package/a.js', 'x')])).map((e) => e.path)).toEqual(['package/a.js']);
  });

  it('坏记录的长度字段很长时也在毫秒级(256 KiB;平方级的旧实现要好几秒)', () => {
    const tar = shortLenPax(256 * 1024);
    let paths: string[] = [];
    expect(fastestMs(() => { paths = untar(tar).map((e) => e.path); })).toBeLessThan(400);
    expect(paths).toEqual(['package/a.js']);
  });

  it('值里有非 ASCII 字符的合法 pax 头照常解出,不能当坏包', () => {
    // 记录长度按字节算(José 是 5 字节 4 个字符),解析却按字符下标切:下一条记录错开一位,刚好落在 "21" 的 "1" 上,
    // 也就是「跨不过自己的长度字段」那一支。bsdtar 这类写法会写出这样的头,这里必须照旧回落到 header 里的名字。
    const tar = makeTar([block('PaxHeader/README.md', '15 uname=José\n21 mtime=100000000.1\n', 'x'), block('package/README.md', 'hi')]);
    expect(untar(tar).map((e) => e.path)).toEqual(['package/README.md']);
  });

  it('约 1 MB 的合法记录(path 在最后一条)照常解出,同样在毫秒级', () => {
    const filler = paxRecord('comment', 'x'.repeat(90)).repeat(10_000);
    const tar = makeTar([block('PaxHeader/0', filler + paxRecord('path', 'package/last.js'), 'x'), block('package/p.js', 'c')]);
    let paths: string[] = [];
    expect(fastestMs(() => { paths = untar(tar).map((e) => e.path); })).toBeLessThan(400);
    expect(paths).toEqual(['package/last.js']);
  });

  it('真实形状的 pax 头(global 头、多条记录、path 不在第一条、两位 / 三位长度)解出的条目不变', () => {
    const long = 'package/' + 'src/'.repeat(30) + 'index.js';
    const tar = makeTar([
      block('pax_global_header', paxRecord('comment', 'b2f6c1e'), 'g'),
      block('package/package.json', '{"name":"demo","version":"1.0.0"}\n'),
      block('PaxHeader/index.js', paxRecord('mtime', '1700000000.123456789') + paxRecord('path', long) + paxRecord('SCHILY.dev', '16777220'), 'x'),
      block(long.slice(0, 100), 'export const x = 1;\n', '0', 0o755),
      block('PaxHeader/b.bin', paxRecord('atime', '1700000001') + paxRecord('ctime', '1700000002'), 'x'),
      block('package/b.bin', Buffer.from([0, 1, 2, 0xff])),
    ]);
    expect(untar(tar).map((e) => ({ path: e.path, data: e.data.toString('hex'), mode: e.mode }))).toEqual([
      { path: 'package/package.json', data: Buffer.from('{"name":"demo","version":"1.0.0"}\n').toString('hex'), mode: 0o644 },
      { path: long, data: Buffer.from('export const x = 1;\n').toString('hex'), mode: 0o755 },
      { path: 'package/b.bin', data: '000102ff', mode: 0o644 },
    ]);
  });
});

describe('minitar stripTopDir', () => {
  it('剥统一 package/ 前缀', () => {
    const e = untar(makeTar([block('package/tangu-plugin.json', '{}'), block('package/dist/index.js', 'x')]));
    expect(stripTopDir(e).map((x) => x.path)).toEqual(['tangu-plugin.json', 'dist/index.js']);
  });

  it('顶层不统一时原样返回', () => {
    const e = untar(makeTar([block('a/x', '1'), block('b/y', '2')]));
    expect(stripTopDir(e).map((x) => x.path)).toEqual(['a/x', 'b/y']);
  });
});
