/**
 * 视频测试床:内存 SQLite + 真迁移 + 真路由 + 真 httpBrain / multiBrain,对面是本机起的假云端和假厂商。
 * 云端照契约回(报价一次性、按 request_id 去重);厂商照万相的字段回。live 台架也用它的 startFakeVideoServer。
 */
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { VideoEstimate, VideoModel, VideoParams } from '../contracts/videoTickets.js';
import { normalizeVideoParams, videoPreset } from '../llm/videoDirect.js';

const box = (kind: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(kind, 4); return Buffer.concat([h, body]); };
/** 盒子齐全、长度对得上的最小 MP4(播放器放不出画面)。 */
export const FAKE_MP4 = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0')), box('moov', Buffer.alloc(32, 1)), box('mdat', Buffer.from('fake video body'))]);
const caps = videoPreset('wan3.0-video')!.capabilities;
export const HOSTED: VideoModel[] = [
  { id: 'wan-hosted', name: 'Wan 3.0', provider: 'wan', capabilities: caps, priced: ['480p', '720p', '1080p'] },
  { id: 'seed-hosted', name: 'Seedance 2.6', provider: 'seedance', capabilities: videoPreset('doubao-seedance-2-6-261215')!.capabilities, priced: ['720p', '1080p', '4k'] },
];
export interface FakeVideoServer {
  url: string; close(): Promise<void>;
  /** 云端一个能用的视频模型都没有。 */
  noModels?: boolean;
  /** 收到过的开拍请求(含重发),按到达次序。 */
  posts: any[];
  /** 真正生成的任务:同一个 request_id 只有一条。 */
  jobs: Map<string, any>;
  /** 厂商收到的下单。 */
  vendorPosts: any[];
  vendorTasks: Map<string, any>;
  /** 成片的字节;界面台架换成真能放的。 */
  video: Buffer;
  /** 改行为:测试里直接赋值。 */
  behave: {
    estimate: (p: VideoParams) => VideoEstimate;
    clip: (index: number, polls: number) => { state: 'queued' | 'running' | 'ready' | 'failed' | 'cancelled'; error?: { code: string; message: string } };
    /** 返回 'drop' = 收下了但断线;返回对象 = 拒绝。 */
    onPost?: (body: any, nth: number) => 'drop' | { status: number; body: any } | undefined;
    onQuote?: () => { status: number; body: any } | undefined;
    vendor: (polls: number) => string;
    onVendorPost?: (body: any, nth: number) => 'drop' | { status: number; body: any } | undefined;
    download?: Buffer;
  };
}

export async function startFakeVideoServer(): Promise<FakeVideoServer> {
  const quotes = new Map<string, { hash: string; used?: string }>();
  const hashOf = (p: VideoParams) => JSON.stringify([p.model, p.duration, p.ratio, p.resolution, p.count, p.audio, p.firstFrame, p.lastFrame]);
  const self: FakeVideoServer = {
    url: '', posts: [], jobs: new Map(), vendorPosts: [], vendorTasks: new Map(), video: FAKE_MP4, close: async () => {},
    behave: {
      estimate: (p) => ({ source: 'quota', period: 'weekly', percent: Math.ceil(p.duration * p.count * 3), underOne: false }),
      clip: (_i, polls) => ({ state: polls < 2 ? 'running' : 'ready' }),
      vendor: (polls) => (polls < 2 ? 'RUNNING' : 'SUCCEEDED'),
    },
  };
  const quote = (input: any) => {
    const model = HOSTED.find((m) => m.id === input.model) ?? HOSTED[0];
    const { params, adjusted } = normalizeVideoParams(model.capabilities, { ...input, model: model.id });
    const estimate = self.behave.estimate(params);
    const ok = !['insufficient', 'unpriced'].includes(estimate.source);
    const id = `q_${randomUUID()}`;
    if (ok) quotes.set(id, { hash: hashOf(params) });
    const each = <T,>(values: T[], key: keyof VideoParams) => values.map((value) => ({ value, estimate: self.behave.estimate({ ...params, [key]: value } as VideoParams) }));
    return {
      params, adjusted, estimate, quote: ok ? { id, expiresAt: new Date(Date.now() + 600_000).toISOString() } : null,
      options: { model: each(HOSTED.map((m) => m.id), 'model'), duration: each([5, 8, 10, 15], 'duration'), resolution: each(model.capabilities.resolutions as string[], 'resolution'), count: each([1, 2, 3, 4], 'count') },
    };
  };
  const view = (job: any) => ({
    id: job.id, requestId: job.requestId, model: { id: job.params.model, name: 'Wan 3.0' }, params: job.params, prompt: job.prompt, createdAt: job.createdAt,
    clips: job.clips.map((c: any) => ({ index: c.index, id: `${job.id}-${c.index}`, startedAt: job.createdAt, ...c.now, ...(c.now.state === 'ready' ? { video: { url: `${self.url}/file/${job.id}-${c.index}.mp4`, mime: 'video/mp4', bytes: self.video.length, sha256: createHash('sha256').update(self.video).digest('hex') } } : {}) })),
  });
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    const send = (status: number, value: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
    const url = req.url || '';
    if (url.startsWith('/file/')) { res.writeHead(200, { 'Content-Type': 'video/mp4' }); return void res.end(self.behave.download ?? self.video); }
    // ── 假云端 ──
    if (url === '/v1/videos/models') return send(200, self.noModels ? { models: [], defaultModelId: null } : { models: HOSTED, defaultModelId: HOSTED[0].id });
    if (url === '/v1/videos/quote') { const no = self.behave.onQuote?.(); return no ? send(no.status, no.body) : send(200, quote(body.params)); }
    if (url === '/v1/videos/jobs' && req.method === 'POST') {
      self.posts.push(body);
      let job = [...self.jobs.values()].find((j) => j.requestId === body.request_id);
      const act = self.behave.onPost?.(body, self.posts.length);
      if (act && act !== 'drop') return send(act.status, act.body);
      if (!job) {
        const q = quotes.get(body.quote_id);
        if (!q || q.used) return send(409, { code: 'quote_expired', error: 'This estimate has expired.', quote: quote(body.params) });
        if (q.hash !== hashOf(body.params)) return send(409, { code: 'quote_mismatch', error: 'The settings changed.', quote: quote(body.params) });
        q.used = body.request_id;
        job = { id: randomUUID(), requestId: body.request_id, params: body.params, prompt: body.prompt, first: body.first_frame, createdAt: new Date().toISOString(), polls: 0,
          clips: Array.from({ length: body.params.count }, (_, index) => ({ index, now: { state: 'queued' } })) };
        self.jobs.set(job.id, job);
      }
      if (act === 'drop') return void req.socket.destroy();
      return send(202, view(job));
    }
    const m = /^\/v1\/videos\/jobs\/([^/]+)(\/cancel)?$/.exec(url);
    if (m) {
      const job = self.jobs.get(m[1]);
      if (!job) return send(404, { error: 'not found' });
      if (m[2]) {
        let cancelled = 0;
        for (const c of job.clips) if (c.now.state === 'queued') { c.now = { state: 'cancelled' }; cancelled++; }
        return send(200, { cancelled, shoot: view(job) });
      }
      job.polls++;
      for (const c of job.clips) if (c.now.state === 'queued' || c.now.state === 'running') c.now = self.behave.clip(c.index, job.polls);
      return send(200, view(job));
    }
    // ── 假厂商(万相) ──
    if (url === '/api/v1/services/aigc/video-generation/video-synthesis') {
      self.vendorPosts.push(body);
      const act = self.behave.onVendorPost?.(body, self.vendorPosts.length);
      if (act && act !== 'drop') return send(act.status, act.body);
      const id = randomUUID();
      self.vendorTasks.set(id, { polls: 0, body });
      if (act === 'drop') return void req.socket.destroy();
      return send(200, { output: { task_id: id, task_status: 'PENDING' } });
    }
    const t = /^\/api\/v1\/tasks\/([^/]+)$/.exec(url);
    if (t) {
      const task = self.vendorTasks.get(t[1]);
      if (!task) return send(200, { output: { task_status: 'UNKNOWN' } });
      const status = self.behave.vendor(++task.polls);
      return send(200, { output: { task_id: t[1], task_status: status, ...(status === 'SUCCEEDED' ? { video_url: `${self.url}/file/${t[1]}.mp4` } : {}), ...(status === 'FAILED' ? { code: 'DataInspectionFailed', message: 'Output data may contain inappropriate content.' } : {}) } });
    }
    send(404, { error: 'not found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  self.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  self.close = () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); });
  return self;
}
