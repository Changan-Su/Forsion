import { VideoRefusedError, type VideosBrain, type VideoShoot, type VideoShootClip, type VideoShootRequest } from '../../seams/cloudBrain.js';
import type { VideoModel, VideoQuote } from '../../contracts/videoTickets.js';
import { LlmError } from '../../core/types.js';
import { NOT_CONNECTED } from '../../llm/videoDirect.js';

/** 云端 /v1/videos。报价、占额度、扣费、找厂商都在服务端;这里只转发,云端按 requestId 去重,所以同一次开拍可以放心重发。 */
interface CloudShoot {
  id: string;
  clips: Array<{ index: number; state: 'queued' | 'running' | 'ready' | 'failed' | 'cancelled'; startedAt: string | null; error?: { code: string; message: string }; video?: { url: string; bytes: number; sha256: string } }>;
}
const CALL_MS = 30_000;
const SHOOT_MS = 180_000; // 首尾帧随请求上传,慢网也要传得完
const MODELS_TTL_MS = 60_000;
/** 5xx 里只有这两种是「动手之前就没收」;别的 5xx 可能是任务建好以后才出的错。 */
const REFUSED_5XX = new Set(['quota_unknown', 'storage_unavailable']);

const toShoot = (job: CloudShoot): VideoShoot => ({
  jobId: job.id,
  clips: job.clips.map((c): VideoShootClip => ({
    index: c.index, state: c.state, ...(c.startedAt ? { startedAt: c.startedAt } : {}), ...(c.error ? { error: c.error } : {}),
    ...(c.video ? { video: { url: c.video.url, bytes: c.video.bytes, sha256: c.video.sha256 } } : {}),
  })),
});

export function hostedVideos(base: string, headers: () => Record<string, string>): VideosBrain {
  async function call(path: string, body?: unknown, signal?: AbortSignal, timeout = CALL_MS): Promise<any> {
    const timed = AbortSignal.timeout(timeout);
    let auth: Record<string, string>;
    try { auth = headers(); } catch (error) {
      // 只有取请求头时的拒绝能证明本次尚未发送。上次提交的结果仍可能未知。
      if (path === '/jobs' && error instanceof LlmError && error.status === 401) throw new VideoRefusedError('signed_out', error.message);
      throw error;
    }
    const response = await fetch(`${base}/v1/videos${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers: auth,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timed]) : timed,
    });
    if (response.ok) return response.json();
    const raw = (await response.text()).slice(0, 200_000);
    let detail: any; try { detail = JSON.parse(raw); } catch { /* 网关页 */ }
    const message = String(detail?.error?.message || detail?.error || detail?.detail || `Video request failed (${response.status})`).slice(0, 500);
    // 服务端明说不收的和登录失效:这一次什么都没发生。其余(5xx、断线)不知道收没收 → 普通错误,由调用方用同一个 requestId 再问。
    if (typeof detail?.code === 'string' && (response.status < 500 || REFUSED_5XX.has(detail.code))) throw new VideoRefusedError(detail.code, message, detail.quote);
    if (response.status === 401) throw new VideoRefusedError('signed_out', message);
    if (response.status === 403) throw new VideoRefusedError('forbidden', message);
    if (response.status === 404) throw new VideoRefusedError('not_found', message);
    throw new LlmError(response.status, message);
  }
  let cached: { key: string; at: number; value: { models: VideoModel[]; defaultModelId: string | null } } | undefined;
  return {
    async models(signal) {
      const key = headers().Authorization || '';
      if (cached && cached.key === key && Date.now() - cached.at < MODELS_TTL_MS) return cached.value;
      let value: { models: VideoModel[]; defaultModelId: string | null };
      try {
        const r = await call('/models', undefined, signal);
        value = { models: Array.isArray(r?.models) ? r.models : [], defaultModelId: r?.defaultModelId ?? null };
      } catch (error) {
        if (!(error instanceof VideoRefusedError && error.code === 'not_found')) throw error;
        value = { models: [], defaultModelId: null }; // 老服务端没有这组接口
      }
      cached = { key, at: Date.now(), value };
      return value;
    },
    quote: (params, signal) => call('/quote', { params }, signal) as Promise<VideoQuote>,
    async advance(req: VideoShootRequest, prior) {
      if (!prior?.jobId) {
        const frames = await req.frames();
        await req.sending?.(true);
        try {
          return toShoot(await call('/jobs', {
            request_id: req.requestId, quote_id: req.quoteId, params: req.params, prompt: req.prompt,
            ...(frames.first ? { first_frame: frames.first } : {}), ...(frames.last ? { last_frame: frames.last } : {}),
          }, undefined, SHOOT_MS));
        } catch (error: any) {
          if (NOT_CONNECTED.has(String(error?.cause?.code || error?.code || ''))) await req.sending?.(false);
          throw error;
        }
      }
      return toShoot(await call(`/jobs/${encodeURIComponent(prior.jobId)}`));
    },
    async cancel(_req, shoot) {
      if (!shoot.jobId) return shoot;
      return toShoot((await call(`/jobs/${encodeURIComponent(shoot.jobId)}/cancel`, {})).shoot);
    },
  };
}
