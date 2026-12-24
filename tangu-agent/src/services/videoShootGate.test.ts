/**
 * 谁能让视频真的开拍。花的是用户的额度、积分或自己的 Key,所以只认用户在卡上的那一下点击:
 *   1. 代码里只有路由调 shootTicket,只有 videoTickets.ts 调 brain.videos.advance;
 *   2. 路由只收本机和同一账号的远端,局域网配对的设备、没盖章的、委托管理员只能看。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Server } from 'node:http';
import { configureTangu } from '../seams/runtime.js';
import videoTicketsRouter, { maySpend } from '../routes/videoTickets.js';
import { videoProvider } from '../tools/builtin/videoTools.js';
import { SUB_AGENT_GRANTABLE_TOOLS } from '../tools/toolRegistry.js';
import { createTanguProfile } from '../profiles/index.js';
import { STANDIN_BUILTIN_TOOLS } from './accessDomain.js';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);
const uses = (re: RegExp) => files(SRC).filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f).split('\\').join('/')).sort();

describe('开拍的入口', () => {
  it('shootTicket 只有路由在用', () => {
    expect(uses(/\bshootTicket\b/)).toEqual(['routes/videoTickets.ts', 'services/videoTickets.ts']);
  });
  it('往云端 / 厂商交单只有单子服务在用(其余是实现)', () => {
    expect(uses(/videosBrain\(\)\.advance|\.videos[?!]?\.advance/)).toEqual(['services/videoTickets.ts']);
    expect(uses(/video-tickets\/[^'"`\n]*shoot/)).toEqual(['contracts/videoTickets.ts', 'routes/videoTickets.ts']); // 前一个是注释
  });
  it('工具不问审批、也不给子代理和分身:它本来就什么都不花', () => {
    const [tool] = videoProvider.tools({} as any);
    expect(tool.capabilities?.approval).toBeUndefined();
    expect(tool.capabilities?.automationSafe).toBeUndefined();
    expect(SUB_AGENT_GRANTABLE_TOOLS).not.toContain('generate_video');
    expect(STANDIN_BUILTIN_TOOLS.has('generate_video')).toBe(false);
  });
});

describe('哪台设备能开拍', () => {
  const SECRET = 'mark-for-tests';
  const from = (via?: string, extra: Record<string, string> = {}, mark = SECRET) => (via ? { 'x-forsion-remote': via, 'x-forsion-remote-mark': mark, ...extra } : {});
  it.each([
    ['本机', from(), true],
    ['同一账号,隧道', from('tunnel'), true],
    ['同一账号,点对点', from('p2p'), true],
    ['局域网配对的设备', from('lan'), false],
    ['没盖章的(别的程序冒充)', from('tunnel', {}, 'guess'), false],
    ['认不出的来路', from('carrier-pigeon'), false],
    ['委托管理员', from('tunnel', { 'x-forsion-remote-role': 'delegated-admin' }), false],
  ])('%s', async (_name, headers, ok) => {
    process.env.TANGU_REMOTE_MARK_SECRET = SECRET;
    expect(maySpend(headers)).toBe(ok);
    configureTangu({ host: { authMiddleware: (req: any, _r: any, next: any) => { req.user = { userId: 'u' }; next(); } }, brain: {}, billing: {}, profile: createTanguProfile({ sandboxMode: 'none' }) } as any);
    const app = express(); app.use(express.json()); app.use(videoTicketsRouter);
    const srv: Server = app.listen(0);
    try {
      for (const action of ['shoot', 'quote', 'cancel', 'dismiss', 'reopen', 'derive']) {
        const r = await fetch(`http://127.0.0.1:${(srv.address() as any).port}/agent/video-tickets/vt_x/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } as any, body: '{}' });
        expect([action, r.status === 403]).toEqual([action, !ok]);
      }
      const made = await fetch(`http://127.0.0.1:${(srv.address() as any).port}/agent/sessions/s/video-tickets`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } as any, body: '{}' });
      expect(['create', made.status === 403]).toEqual(['create', !ok]);
    } finally { srv.closeAllConnections(); srv.close(); }
  });
});
