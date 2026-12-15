/**
 * scripts/lib/utf8-stream.mjs:live 台架读 SSE / 流式响应时,一条流只用一个 UTF-8 解码器。
 * 原来逐块各自 toString('utf8'),跨块的多字节字符会变成 U+FFFD,台架抓到的系统提示、模型原话里的中文出现乱码。
 * 网络分块的位置不确定,真模型跑一轮未必撞上,所以这里在每个字节位置都切一刀。
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { utf8Text } from '../scripts/lib/utf8-stream.mjs';

// 3 字节的汉字 + 4 字节的 emoji,包在一帧 SSE 里
const TEXT = 'data: {"type":"delta","text":"台架抓到的中文回复 😀 完"}\n\n';
const BYTES = new TextEncoder().encode(TEXT);
/** 「台」字第二个字节的位置:在这里切开,一个汉字就跨在两块之间 */
const MID_CHAR = new TextEncoder().encode(TEXT.slice(0, TEXT.indexOf('台'))).length + 1;

async function* chunks(...parts) { for (const p of parts) yield p; }
async function pieces(src) { const out = []; for await (const s of utf8Text(src)) out.push(s); return out; }
async function collect(src) { return (await pieces(src)).join(''); }

describe('utf8Text', () => {
  it('在每个字节位置切成两块都还原原文,没有 U+FFFD', async () => {
    for (let i = 1; i < BYTES.length; i++) {
      const out = await collect(chunks(BYTES.subarray(0, i), BYTES.subarray(i)));
      expect(out.includes('\uFFFD'), `split at byte ${i}`).toBe(false);
      expect(out, `split at byte ${i}`).toBe(TEXT);
    }
  });

  it('一个字节一块也还原原文', async () => {
    const out = await collect(chunks(...Array.from(BYTES, (b) => Uint8Array.of(b))));
    expect(out).toBe(TEXT);
  });

  it('fetch 的 Response.body(ReadableStream)同样适用', async () => {
    const body = new Response(new ReadableStream({
      start(c) { c.enqueue(BYTES.slice(0, MID_CHAR)); c.enqueue(BYTES.slice(MID_CHAR)); c.close(); },
    })).body;
    expect(await collect(body)).toBe(TEXT);
  });

  it('流停在半个字符上时,只在收尾冲出一个 U+FFFD', async () => {
    const out = await pieces(chunks(BYTES.subarray(0, MID_CHAR)));
    expect(out.slice(0, -1).join('').includes('\uFFFD')).toBe(false);
    expect(out.at(-1)).toBe('\uFFFD');
    expect(out.join('')).toBe(TEXT.slice(0, TEXT.indexOf('台')) + '\uFFFD');
  });

  it('消费方 break 时关闭源迭代器(和直接遍历 body 一样取消这条流)', async () => {
    let closed = false;
    async function* src() { try { yield BYTES.subarray(0, MID_CHAR); yield BYTES.subarray(MID_CHAR); } finally { closed = true; } }
    for await (const _ of utf8Text(src())) break;
    expect(closed).toBe(true);
  });

  it('流出错(台架超时 abort)照样抛给消费方,不当成正常结束', async () => {
    const boom = new Error('aborted');
    const body = new ReadableStream({ start(c) { c.enqueue(BYTES.slice(0, MID_CHAR)); c.error(boom); } });
    await expect(collect(body)).rejects.toBe(boom);
  });

  it('开头的 BOM 原样保留,和原来的 Buffer#toString 一致', async () => {
    const withBom = Uint8Array.of(0xef, 0xbb, 0xbf, ...new TextEncoder().encode('完'));
    expect(await collect(chunks(withBom.subarray(0, 2), withBom.subarray(2)))).toBe('\uFEFF完');
  });
});

describe('live-harness.mjs 的读流循环', () => {
  it('响应体一律经 utf8Text 解码,不再直接遍历 .body 逐块 toString', () => {
    // 新场景常照抄旧的读循环;照抄回去,中文又会跨块成乱码
    const src = readFileSync(new URL('../scripts/live-harness.mjs', import.meta.url), 'utf8');
    expect(src.match(/for await \(const \w+ of [\w.]+\.body\)/g) ?? []).toEqual([]);
    expect(src.match(/Buffer\.from\(\w+\)\.toString\(['"]utf-?8['"]\)/g) ?? []).toEqual([]);
    expect((src.match(/for await \(const \w+ of utf8Text\(/g) ?? []).length).toBeGreaterThan(0);
  });
});
