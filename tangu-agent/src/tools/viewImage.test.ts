import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { HOST_TOOLS } from './hostExec.js';
import type { ToolContext } from './toolTypes.js';

// view_image 的接线:大图缩了再进上下文并报前后尺寸;格式由内容决定，截断图不回灌。

const tempDirs: string[] = [];
afterEach(async () => { await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))); });

/** 纯色底 + 右下一块噪点(noise=0 → 几 KB 的小图)。 */
function shot(w: number, h: number, noise: number): Buffer {
  const p = new PNG({ width: w, height: h });
  let seed = 4242;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, noisy = x > w * (1 - noise) && y > h * (1 - noise);
      for (let c = 0; c < 3; c++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; p.data[i + c] = noisy ? (seed >> 16) & 0xff : 235; }
      p.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(p);
}

async function view(name: string, bytes: Buffer | null) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tangu-viewimage-test-'));
  tempDirs.push(cwd);
  if (bytes) await fs.writeFile(path.join(cwd, name), bytes);
  const images: string[] = [];
  const ctx = { userId: 'test', sessionId: 'test', appId: 'test', cwd, collectImage: (img: { url: string }) => { images.push(img.url); } } as ToolContext;
  const text = await HOST_TOOLS.view_image.execute({ path: name }, ctx);
  return { text, images };
}
const untouched = (name: string, mime: string, bytes: Buffer) =>
  `Loaded image ${name} (${mime}, ${(bytes.length / 1024).toFixed(0)} KB). The image itself has been provided to you as content — answer from it directly; do not try to read_file it.`;

describe('view_image 缩图接线', () => {
  // One 24-bit pixel and one padding byte, with a 40-byte BITMAPINFOHEADER.
  function bmp() {
    const bytes = Buffer.alloc(58);
    bytes.write('BM');
    bytes.writeUInt32LE(bytes.length, 2);
    bytes.writeUInt32LE(54, 10);
    bytes.writeUInt32LE(40, 14);
    bytes.writeInt32LE(1, 18);
    bytes.writeInt32LE(-1, 22);
    bytes.writeUInt16LE(1, 26);
    bytes.writeUInt16LE(24, 28);
    bytes[56] = 255;
    return bytes;
  }
  it('recognizes a complete top-down BMP without a file extension hint', async () => {
    const bytes = bmp();
    expect((await view('pixel.bin', bytes)).images).toEqual([`data:image/bmp;base64,${bytes.toString('base64')}`]);
  });
  it('requires the full three-byte palette and padded row of a 1-bit core BMP', async () => {
    const bytes = Buffer.from('424d2400000000000000200000000c0000000100010001000100000000ffffff80000000', 'hex');
    expect((await view('core.bmp', bytes)).images).toHaveLength(1);
    bytes.writeUInt32LE(31, 10);
    expect((await view('overlap.bmp', bytes)).images).toEqual([]);
  });
  it.each([
    ['missing DIB', 14, 0], ['truncated DIB', 14, 124], ['header overlap', 10, 50],
    ['missing row padding', 10, 55], ['zero width', 18, 0], ['zero height', 22, 0],
    ['missing row', 22, 2], ['invalid planes', 26, 2], ['invalid bit depth', 28, 3],
    ['missing palette', 28, 8], ['invalid compression', 30, 1], ['wrong image size', 34, 8],
  ] as const)('does not send a malformed BMP (%s) to the model', async (_, offset, value) => {
    const bytes = bmp();
    if (offset === 26 || offset === 28) bytes.writeUInt16LE(value, offset);
    else bytes.writeUInt32LE(value, offset);
    const result = await view('broken.bin', bytes);
    expect(result.images).toEqual([]);
    expect(result.text).toContain('unsupported image format');
  });

  it('小图:原样送、文案不变', async () => {
    const bytes = shot(640, 480, 0);
    const r = await view('small.png', bytes);
    expect(r.images).toEqual([`data:image/png;base64,${bytes.toString('base64')}`]);
    expect(r.text).toBe(untouched('small.png', 'image/png', bytes));
  });

  it('大截图:送缩后的 JPEG,结果里写明原尺寸和缩后尺寸', async () => {
    const bytes = shot(1800, 1500, 0.4);
    const r = await view('big.png', bytes);
    expect(r.images).toHaveLength(1);
    expect(r.images[0].startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(r.images[0].length).toBeLessThan(bytes.length);
    const m = /It is 1800x1500 px on disk and was downscaled to (\d+)x(\d+) px for you/.exec(r.text);
    expect(m, r.text).not.toBeNull();
    expect(Number(m![1]) * Number(m![2])).toBeLessThanOrEqual(1_150_000);
    expect(r.text.startsWith(`Loaded image big.png (image/png, ${(bytes.length / 1024).toFixed(0)} KB). `)).toBe(true);
    expect(r.text.endsWith('do not try to read_file it.')).toBe(true);
  });

  it.each(['wrong.jpg', 'unknown.bin'])('uses bytes and leaves %s unchanged', async name => {
    const bytes = shot(12, 12, 0);
    const r = await view(name, bytes);
    expect(r.images).toEqual([`data:image/png;base64,${bytes.toString('base64')}`]);
    expect(await fs.readFile(path.join(tempDirs.at(-1)!, name))).toEqual(bytes);
  });

  it('rejects a truncated PNG before sending it', async () => {
    const bytes = Buffer.concat([shot(64, 64, 0).subarray(0, 33), Buffer.alloc(300_000, 0x5a)]);
    const r = await view('broken.png', bytes);
    expect(r.images).toEqual([]);
    expect(r.text).toContain('invalid or truncated image');
  });

  it('不是图片 / 文件不存在:原来的报错,不收图', async () => {
    const txt = await view('notes.txt', Buffer.from('hello'));
    expect(txt.text).toBe('Error: unsupported image format (only png/jpg/jpeg/gif/webp/bmp): notes.txt');
    const missing = await view('gone.png', null);
    expect(missing.text).toBe('Error: file not found: gone.png');
    expect([...txt.images, ...missing.images]).toEqual([]);
  });
});

// Vitest loads TypeScript in the main thread only. Compile the worker in memory.
const workers = vi.hoisted(() => [] as import('node:worker_threads').Worker[]);
vi.mock('node:worker_threads', async importOriginal => {
  const original = await importOriginal<typeof import('node:worker_threads')>();
  return { ...original, Worker: class extends original.Worker {
    constructor(entry: URL, options: import('node:worker_threads').WorkerOptions) {
      const source = fileURLToPath(entry).replace(/\.js$/, '.ts');
      const script = buildSync({ entryPoints: [source], bundle: true, platform: 'node', write: false, logLevel: 'silent' });
      super(script.outputFiles[0].text, { ...options, eval: true });
      workers.push(this);
    }
  } };
});

describe('view_image cancellation', () => {
  afterEach(() => { vi.restoreAllMocks(); workers.length = 0; });

  function request(bytes: Buffer, ac: AbortController, afterRead?: () => void) {
    const collectImage = vi.fn();
    const ctx = { cwd: process.cwd(), signal: ac.signal, collectImage } as unknown as ToolContext;
    vi.spyOn(fs, 'stat').mockResolvedValueOnce({ isFile: () => true, size: bytes.length } as any);
    const read = vi.spyOn(fs, 'readFile').mockImplementationOnce(async () => {
      afterRead?.();
      return bytes;
    });
    const pending = HOST_TOOLS.view_image.execute({ path: 'preview.png' }, ctx);
    return { pending, read, collectImage };
  }

  it('passes the signal to the read and skips decode if the read returns after Stop', async () => {
    const ac = new AbortController();
    const bytes = shot(800, 600, 0.6);
    const decode = vi.spyOn(PNG.sync, 'read');
    const { pending, read, collectImage } = request(bytes, ac, () => ac.abort());
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).toHaveBeenCalledWith(expect.any(String), { signal: ac.signal });
    expect(decode).not.toHaveBeenCalled();
    expect(collectImage).not.toHaveBeenCalled();
  });

  it('drops an image when Stop arrives during decode', async () => {
    const ac = new AbortController();
    const bytes = shot(800, 600, 0.6);
    const decode = PNG.sync.read;
    vi.spyOn(PNG.sync, 'read').mockImplementationOnce(buf => { ac.abort(); return decode(buf); });
    const { pending, collectImage } = request(bytes, ac);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(collectImage).not.toHaveBeenCalled();
  });

  it('checks again after encoding the image URL', async () => {
    const ac = new AbortController();
    const bytes = shot(32, 32, 0);
    const stringify = bytes.toString.bind(bytes);
    vi.spyOn(bytes, 'toString').mockImplementation((format, start, end) => {
      if (format === 'base64') ac.abort();
      return stringify(format, start, end);
    });
    const { pending, collectImage } = request(bytes, ac);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(collectImage).not.toHaveBeenCalled();
  });

  it('cancels large decodes in a worker and can resize the next image', async () => {
    const bytes = shot(2500, 2000, 0.3);
    const ac = new AbortController();
    const { pending, collectImage } = request(bytes, ac);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(workers).toHaveLength(1);
    const terminate = vi.spyOn(workers[0], 'terminate');
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(terminate).toHaveBeenCalledOnce();
    expect(collectImage).not.toHaveBeenCalled();
    const next = request(bytes, new AbortController());
    expect(await next.pending).toContain('2500x2000 px on disk');
    expect(next.collectImage.mock.calls[0][0].url).toMatch(/^data:image\/jpeg;base64,/);
  });
});
