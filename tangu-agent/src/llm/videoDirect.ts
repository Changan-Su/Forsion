/**
 * 用用户自己的 Key 直接找视频厂商:能力表、参数归一、下单 / 查询 / 取消。云端那份在 server videoModels.ts / videoUpstream.ts,字段同一套。
 * 字段照两家的接口文档:
 *   万相 3.0  https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference
 *   Seedance  https://docs.volcengine.com/docs/82379/1520757
 * 两家都没有下单幂等键:请求可能已经被收下时抛 accepted='unknown',上层据此不重发。
 */
import { FOLLOW_FRAME, VIDEO_RESOLUTIONS, type VideoCapabilities, type VideoEstimate, type VideoOption, type VideoParams, type VideoQuote } from '../contracts/videoTickets.js';
import type { VideoShoot, VideoShootClip, VideoShootRequest } from '../seams/cloudBrain.js';

type AdapterId = 'wan' | 'seedance';
const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
const wanCaps: VideoCapabilities = {
  duration: { min: 2, max: 30, default: 5 }, ratios: RATIOS, defaultRatio: '16:9',
  resolutions: ['480p', '720p', '1080p'], defaultResolution: '720p', maxCount: 4, firstFrame: true, lastFrame: true, audio: true,
};
// 1080p 和 4k 是 H.265 10bit,部分机器放不了,缺省停在 720p
const seedanceCaps: VideoCapabilities = { ...wanCaps, duration: { min: 4, max: 30, default: 5 }, resolutions: ['720p', '1080p', '4k'] };

/** 认得的视频模型(按厂商模型名);不认得 → null,不猜能力。 */
export function videoPreset(apiModelId: string): { adapter: AdapterId; name: string; capabilities: VideoCapabilities } | null {
  const id = apiModelId.trim().toLowerCase();
  if (/^wan3\.0-video-prime($|-)/.test(id)) return { adapter: 'wan', name: 'Wan 3.0 Prime', capabilities: wanCaps };
  if (/^wan3\.0-video($|-)/.test(id)) return { adapter: 'wan', name: 'Wan 3.0', capabilities: wanCaps };
  if (/seedance-2-6-flash/.test(id)) return { adapter: 'seedance', name: 'Seedance 2.6 Flash', capabilities: { ...seedanceCaps, resolutions: ['480p', '720p', '1080p'] } };
  if (/seedance-2-6/.test(id)) return { adapter: 'seedance', name: 'Seedance 2.6', capabilities: seedanceCaps };
  return null;
}

/** 收进模型做得到的范围,口径同 server normalizeVideoParams。adjusted = 明确写了、但被改掉的那几项。 */
export function normalizeVideoParams(cap: VideoCapabilities, input: Partial<VideoParams> & { model: string }): { params: VideoParams; adjusted: string[] } {
  const d = Number(input.duration), c = Number(input.count);
  const firstFrame = input.firstFrame === true && cap.firstFrame;
  const rank = (r: unknown) => (VIDEO_RESOLUTIONS as readonly unknown[]).indexOf(r);
  const asked = rank(input.resolution);
  const sorted = [...cap.resolutions].sort((a, b) => rank(a) - rank(b));
  const params: VideoParams = {
    model: input.model,
    duration: input.duration != null && Number.isFinite(d) ? Math.min(cap.duration.max, Math.max(cap.duration.min, Math.round(d))) : cap.duration.default,
    ratio: firstFrame ? FOLLOW_FRAME : cap.ratios.includes(String(input.ratio)) ? String(input.ratio) : cap.defaultRatio,
    resolution: asked < 0 ? cap.defaultResolution : sorted.filter((r) => rank(r) <= asked).pop() ?? sorted[0],
    count: input.count != null && Number.isFinite(c) ? Math.min(cap.maxCount, Math.max(1, Math.round(c))) : 1,
    audio: cap.audio ? input.audio !== false : true,
    firstFrame, lastFrame: firstFrame && cap.lastFrame && input.lastFrame === true,
  };
  const adjusted = (Object.keys(params) as Array<keyof VideoParams>).filter((k) =>
    k !== 'model' && input[k] !== undefined && input[k] !== params[k] && !(k === 'ratio' && firstFrame));
  return { params, adjusted };
}

const DURATION_STEPS = [2, 3, 4, 5, 6, 8, 10, 15, 20, 30];
/** 参数菜单里的时长档;当前值不在档里也列出来。 */
export function durationSteps(cap: VideoCapabilities, current: number): number[] {
  return [...new Set([cap.duration.min, ...DURATION_STEPS.filter((s) => s >= cap.duration.min && s <= cap.duration.max), current, cap.duration.max])].sort((a, b) => a - b);
}

const OWN_KEY: VideoEstimate = { source: 'own_key' };
/** 自带 Key 的「报价」:只归一参数,花多少是用户和厂商之间的事。 */
export function directVideoQuote(cap: VideoCapabilities, input: Partial<VideoParams> & { model: string }, modelIds: string[]): VideoQuote {
  const { params, adjusted } = normalizeVideoParams(cap, input);
  const own = <T,>(values: T[]): VideoOption<T>[] => values.map((value) => ({ value, estimate: OWN_KEY }));
  return {
    params, adjusted, estimate: OWN_KEY, quote: null,
    options: {
      model: own(modelIds), duration: own(durationSteps(cap, params.duration)), resolution: own([...cap.resolutions] as string[]),
      count: own(Array.from({ length: cap.maxCount }, (_, i) => i + 1)),
    },
  };
}

// ── 厂商 ────────────────────────────────────────────────────────────────

export interface VideoEndpoint { baseUrl: string; apiKey: string; apiModel: string }
interface Progress { state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'gone'; videoUrl?: string; code?: string; message?: string }
interface Adapter {
  deadlineMs: number;
  submit(at: VideoEndpoint, prompt: string, params: VideoParams, frames: { first?: string; last?: string }): Promise<string>;
  poll(at: VideoEndpoint, taskId: string): Promise<Progress>;
  cancel(at: VideoEndpoint, taskId: string): Promise<boolean>;
}
class SubmitError extends Error {
  constructor(message: string, readonly code: string, readonly accepted: 'no' | 'unknown', readonly retryable = false) { super(message); }
}
const SUBMIT_MS = 120_000;
const POLL_MS = 30_000;
/** 连接都没建起来:请求肯定没到对方。 */
export const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH']);
const REJECTED = /sensitive|inspection|moderation|policy|risk.?control|copyright|privacy|real.?person/i;
const failure = (code: unknown, message: unknown) => ({
  code: REJECTED.test(`${code ?? ''} ${message ?? ''}`) ? 'content_rejected' : 'upstream_failed',
  message: String(message || code || 'The video provider reported a failure.'),
});

async function call(at: VideoEndpoint, method: string, url: string, timeoutMs: number, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    method, signal: AbortSignal.timeout(timeoutMs),
    headers: { Authorization: `Bearer ${at.apiKey}`, 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await res.text();
  let parsed: any = null;
  try { parsed = JSON.parse(raw); } catch { /* 网关回的不是 JSON */ }
  return { status: res.status, ok: res.ok, body: parsed, raw };
}

async function submitTask(at: VideoEndpoint, url: string, body: unknown, headers: Record<string, string>,
  taskIdOf: (body: any) => unknown, errorOf: (body: any) => { code?: unknown; message?: unknown }): Promise<string> {
  let res;
  try { res = await call(at, 'POST', url, SUBMIT_MS, body, headers); }
  catch (error: any) {
    const reason = String(error?.cause?.code || error?.code || '');
    if (NOT_CONNECTED.has(reason)) throw new SubmitError(`Could not reach the video provider (${reason}).`, 'upstream_busy', 'no', true);
    throw new SubmitError('The provider did not confirm whether it accepted this video, so it was not sent again.', 'submit_unknown', 'unknown');
  }
  const id = res.ok ? taskIdOf(res.body) : undefined;
  if (typeof id === 'string' && id) return id;
  const e = errorOf(res.body ?? {});
  if (res.status === 429) throw new SubmitError(String(e.message || 'The video provider is busy.'), 'upstream_busy', 'no', true);
  if (res.status >= 400 && res.status < 500) {
    const f = failure(e.code, e.message || res.raw.slice(0, 300));
    throw new SubmitError(f.message, f.code, 'no');
  }
  throw new SubmitError(String(e.message || `The video provider answered ${res.status} without a task id, so the video was not sent again.`), 'submit_unknown', 'unknown');
}
function readable(res: { status: number; ok: boolean; body: any; raw: string }): any {
  if (!res.ok || !res.body) throw new Error(`Video provider answered ${res.status}: ${res.raw.slice(0, 200)}`);
  return res.body;
}
const trim = (url: string) => url.replace(/\/+$/, '');
const STATES: Record<string, Progress['state']> = {
  PENDING: 'queued', RUNNING: 'running', SUCCEEDED: 'succeeded', FAILED: 'failed', CANCELED: 'cancelled', UNKNOWN: 'gone',
  queued: 'queued', running: 'running', succeeded: 'succeeded', failed: 'failed', cancelled: 'cancelled', expired: 'failed',
};
const stateOf = (raw: unknown): Progress['state'] => STATES[String(raw)] ?? (() => { throw new Error(`Unknown task status ${String(raw)}`); })();
const ARK_EXPIRES_S = 6 * 3600;

const adapters: Record<AdapterId, Adapter> = {
  wan: {
    deadlineMs: 23 * 3600_000, // 任务号只留 24 小时
    submit: (at, prompt, p, frames) => {
      const media = [
        ...(frames.first ? [{ type: 'first_frame', url: frames.first }] : []),
        ...(frames.last ? [{ type: 'last_frame', url: frames.last }] : []),
      ];
      return submitTask(at, `${trim(at.baseUrl)}/services/aigc/video-generation/video-synthesis`, {
        model: at.apiModel, input: { prompt, ...(media.length ? { media } : {}) }, // 文生视频不许带 media
        parameters: { resolution: p.resolution.toUpperCase(), ratio: p.ratio, duration: p.duration, audio: p.audio, watermark: false },
      }, { 'X-DashScope-Async': 'enable' }, (b) => b?.output?.task_id, (b) => b);
    },
    poll: async (at, taskId) => {
      const { output } = readable(await call(at, 'GET', `${trim(at.baseUrl)}/tasks/${encodeURIComponent(taskId)}`, POLL_MS));
      return { state: stateOf(output?.task_status), videoUrl: output.video_url, code: output.code, message: output.message };
    },
    cancel: async (at, taskId) => (await call(at, 'POST', `${trim(at.baseUrl)}/tasks/${encodeURIComponent(taskId)}/cancel`, POLL_MS)).ok,
  },
  seedance: {
    deadlineMs: (ARK_EXPIRES_S + 1800) * 1000, // 让方舟先到期:我们不等了以后它不会再拍出一条没人要的
    submit: (at, prompt, p, frames) => submitTask(at, `${trim(at.baseUrl)}/contents/generations/tasks`, {
      model: at.apiModel,
      content: [
        { type: 'text', text: prompt },
        ...(frames.first ? [{ type: 'image_url', role: 'first_frame', image_url: { url: frames.first } }] : []),
        ...(frames.last ? [{ type: 'image_url', role: 'last_frame', image_url: { url: frames.last } }] : []),
      ],
      resolution: p.resolution, ratio: p.ratio, duration: p.duration, generate_audio: p.audio, watermark: false,
      execution_expires_after: ARK_EXPIRES_S,
    }, {}, (b) => b?.id, (b) => b?.error ?? b),
    poll: async (at, taskId) => {
      const res = await call(at, 'GET', `${trim(at.baseUrl)}/contents/generations/tasks/${encodeURIComponent(taskId)}`, POLL_MS);
      if (res.status === 404) return { state: 'gone' };
      const body = readable(res);
      return { state: stateOf(body.status), videoUrl: body.content?.video_url, code: body.error?.code ?? (body.status === 'expired' ? 'timeout' : undefined), message: body.error?.message };
    },
    cancel: async (at, taskId) => (await call(at, 'DELETE', `${trim(at.baseUrl)}/contents/generations/tasks/${encodeURIComponent(taskId)}`, POLL_MS)).ok,
  },
};

const fail = (clip: VideoShootClip, code: string, message: string) => { clip.state = 'failed'; clip.error = { code, message }; };
const waiting = (clip: VideoShootClip) => clip.state === 'queued' || clip.state === 'running';

/** VideosBrain.advance 的直连实现。交之前先记「正在交」并落库:这一刻进程没了,下次看到的就是「不知道收没收」,不会重发。 */
export async function advanceDirectVideo(adapterId: AdapterId, at: VideoEndpoint, req: VideoShootRequest, prior: VideoShoot | null, save: (s: VideoShoot) => Promise<void>, now = Date.now): Promise<VideoShoot> {
  const adapter = adapters[adapterId];
  const shoot: VideoShoot = prior ? structuredClone(prior) : { clips: Array.from({ length: req.params.count }, (_, index) => ({ index, state: 'queued' as const })) };
  let trouble: unknown;
  for (const clip of shoot.clips) {
    if (clip.state === 'submitting') {
      if (now() - (clip.submittingAt ?? 0) > SUBMIT_MS + 60_000) fail(clip, 'submit_unknown', 'The app stopped while this video was being sent, so it was not sent again.');
      continue;
    }
    if (!waiting(clip)) continue;
    if (!clip.taskId) {
      const frames = await req.frames(); // 读不出首帧就在这里抛,什么都还没发
      clip.state = 'submitting'; clip.submittingAt = now();
      await save(shoot);
      try {
        clip.taskId = await adapter.submit(at, req.prompt, req.params, frames);
        clip.state = 'queued';
        clip.startedAt = new Date(now()).toISOString();
      } catch (error) {
        if (!(error instanceof SubmitError)) throw error;
        if (error.accepted === 'no' && error.retryable) { clip.state = 'queued'; trouble = error; await save(shoot); break; }
        fail(clip, error.code, error.message);
      }
      await save(shoot);
      continue;
    }
    try {
      const p = await adapter.poll(at, clip.taskId);
      if (p.state === 'succeeded') {
        if (p.videoUrl) { clip.state = 'ready'; clip.video = { url: p.videoUrl }; } else fail(clip, 'upstream_failed', 'The provider finished without returning a video.');
      } else if (p.state === 'failed') { const f = p.code === 'timeout' ? { code: 'timeout', message: 'The provider did not finish in time.' } : failure(p.code, p.message); fail(clip, f.code, f.message); }
      else if (p.state === 'cancelled') clip.state = 'cancelled';
      else if (p.state === 'gone') fail(clip, 'upstream_failed', 'The provider no longer knows this task.');
      else clip.state = p.state;
    } catch (error) { trouble = error; }
    if (waiting(clip) && clip.startedAt && now() - Date.parse(clip.startedAt) > adapter.deadlineMs) fail(clip, 'timeout', 'The provider did not finish in time.');
  }
  if (trouble) { await save(shoot); throw trouble; }
  return shoot;
}

export async function cancelDirectVideo(adapterId: AdapterId, at: VideoEndpoint, prior: VideoShoot): Promise<VideoShoot> {
  const shoot = structuredClone(prior);
  for (const clip of shoot.clips) {
    if (clip.state !== 'queued') continue;
    if (!clip.taskId || await adapters[adapterId].cancel(at, clip.taskId).catch(() => false)) clip.state = 'cancelled';
  }
  return shoot;
}

export type { AdapterId as DirectVideoAdapter };
