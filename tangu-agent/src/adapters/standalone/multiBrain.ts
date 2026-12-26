import { heartbeatLease } from '../../core/heartbeatContext.js';
/**
 * standalone 多 provider brain —— 接缝② `brain.llm` 的 dispatcher。
 *
 * 包住一个 httpBrain(Forsion 托管面),只覆写 `llm`:本地注册表命中 → 走 openaiCompat 直连用户自有
 * provider;未命中 → 委托 httpBrain(经 brain-api 用 Forsion 托管模型,计费在云端)。
 * memory / skills / search / users / models / storage 全透传 httpBrain。
 *
 * 「Forsion 只是其中一个 provider」即在此体现:Forsion 是兜底的托管面,直连 provider 与其平级。
 */
import { imageMimeOf, imageOutputFields, fimUnsupportedError, type FimCompletionOpts, type CloudBrainServices, type BuildPayloadOpts, type StreamOpts, type StreamResult, type ImageGenRequest, type ImageEditRequest, type ImageGenResult, type VideosBrain, type SpeechRequest, type SpeechResult } from '../../seams/cloudBrain.js';
import type { ProviderRegistry } from '../../llm/providerRegistry.js';
import { freshOAuthCred } from '../../llm/providerOAuth.js';
import { isAuthExpiredLlmError, isQuotaExhaustedLlmError } from '../../llm/retry.js';
import { LlmError } from '../../core/types.js';
import { matchesRunModelAccount, runCloudAccount } from '../../seams/runContext.js';
import { loadLocalWebSearchConfig, hasLocalImageSearch, hasLocalSearchProvider, runLocalSearch, searchLocalImages } from './localSearch.js';
import { buildOpenAiCompatPayload, tuneOpenAiDirectPayload, streamOpenAiCompat, DIRECT_MARK, PROTOCOL_MARK, ACCOUNT_MARK } from '../../llm/openaiCompat.js';
import { streamAnthropicMessages } from '../../llm/anthropicMessages.js';
import { streamOpenAiResponses } from '../../llm/openaiResponses.js';
import { fetchProviderQuota } from '../../llm/providerQuota.js';
import { MASKED_FROM } from '../../llm/outboundMask.js';
import { advanceDirectVideo, cancelDirectVideo, directVideoQuote, videoPreset } from '../../llm/videoDirect.js';
import type { VideoModel } from '../../contracts/videoTickets.js';
import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';

/** TANGU_LLM_DEBUG=1:build 时记下的一行说明,stream 完成后连同用量一起打进引擎日志(按 payload 对象认,不进请求体)。 */
const llmDebug = new WeakMap<object, string>();

// 规范尺寸 → OpenAI 兼容像素(direct provider 用;Forsion /v1/images 自带换算,故仅 direct 需要)。
const DIRECT_IMG_SIZE: Record<string, string> = {
  '1:1': '1024x1024', '3:2': '1792x1024', '16:9': '1792x1024', '2:3': '1024x1792', '9:16': '1024x1792',
};
const GIF_RATIO_SIZE: Record<string, string> = {
  '1:1': '512x512', '3:2': '576x384', '16:9': '768x432', '2:3': '384x576', '9:16': '432x768',
};

function gifSize(size?: string): string {
  return size ? GIF_RATIO_SIZE[size] || size : 'auto';
}

function checkDirectImageOptions(apiModelId: string, req: ImageGenRequest): void {
  if ((req.outputFormat === 'gif' || req.complexity !== undefined) && !/^gpt-image-2\.6-(sunburst|flare)(?:$|-)/i.test(apiModelId)) {
    throw new LlmError(400, 'GIF output and complexity require a GPT Image 2.6 model.');
  }
}

/** 直连用户自有 OpenAI 兼容端点生图(BYO-key);返回 b64。 */
async function generateDirectImage(baseUrl: string, apiKey: string | undefined, apiModelId: string, req: ImageGenRequest): Promise<ImageGenResult> {
  checkDirectImageOptions(apiModelId, req);
  const raw = req.size || '1:1';
  const size = req.outputFormat === 'gif' ? gifSize(req.size)
    : DIRECT_IMG_SIZE[raw] || (/^\d+x\d+$/.test(raw) ? raw : '1024x1024');
  const r = await fetch(`${baseUrl}/images/generations`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey || ''}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: apiModelId, prompt: req.prompt, n: req.n || 1, size,
      ...(req.quality ? { quality: req.quality } : {}), ...imageOutputFields(req),
      // gpt-image-* 拒收 response_format(且恒返回 b64);其余 OpenAI 兼容端点需要它才给字节。
      ...(/^(gpt-image|chatgpt-image)/i.test(apiModelId) ? {} : { response_format: 'b64_json' }) }),
    signal: req.signal ?? AbortSignal.timeout(180_000),
  });
  if (!r.ok) throw new LlmError(r.status, `image gen ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const j: any = await r.json();
  const images = (j?.data || []).filter((d: any) => d?.b64_json).map((d: any) => ({ b64: d.b64_json as string, mime: imageMimeOf(d.b64_json) }));
  if (!images.length) throw new Error('provider 未返回图片');
  return { images };
}

/** Multipart edit requests use the same provider routing as generation. */
async function editDirectImage(baseUrl: string, apiKey: string | undefined, model: string, req: ImageEditRequest): Promise<ImageGenResult> {
  checkDirectImageOptions(model, req);
  const form = new FormData();
  form.append('model', model); form.append('prompt', req.prompt); form.append('n', String(req.n || 1));
  const sizes: Record<string, string> = { '1:1': '1024x1024', '3:2': '1536x1024', '16:9': '1536x1024', '2:3': '1024x1536', '9:16': '1024x1536' };
  form.append('size', req.outputFormat === 'gif' ? gifSize(req.size) : sizes[req.size || '1:1'] || req.size || '1024x1024');
  for (const [field, value] of Object.entries({ output_format: 'png', ...imageOutputFields(req) })) {
    form.append(field, String(value));
  }
  if (req.quality) form.append('quality', req.quality);
  if (req.transparentBackground) form.append('background', 'transparent');
  req.images.forEach((image, index) => {
    const extension = image.mime === 'image/jpeg' ? 'jpg' : image.mime === 'image/webp' ? 'webp' : 'png';
    form.append(req.images.length > 1 ? 'image[]' : 'image', new Blob([new Uint8Array(Buffer.from(image.b64, 'base64'))], { type: image.mime }), `reference-${index + 1}.${extension}`);
  });
  const r = await fetch(`${baseUrl.replace(/\/+$/, '')}/images/edits`, {
    method: 'POST', headers: { Authorization: `Bearer ${apiKey || ''}` }, body: form,
    signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
  });
  if (!r.ok) throw new LlmError(r.status, `image edit ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const j: any = await r.json();
  const images = (j?.data || []).filter((d: any) => d?.b64_json).map((d: any) => ({ b64: d.b64_json as string, mime: imageMimeOf(d.b64_json) }));
  if (!images.length) throw new Error('Image edit returned no images');
  return { images };
}

function ttsSignal(req: SpeechRequest): AbortSignal {
  return req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000);
}

/** 直连用户自有 OpenAI 兼容端点合成语音(BYO-key);返回音频字节。format 缺省 mp3;微信语音走 wav。 */
async function synthesizeDirectTts(baseUrl: string, apiKey: string | undefined, apiModelId: string, req: SpeechRequest): Promise<SpeechResult> {
  const format = req.format || 'mp3';
  const mime = format === 'wav' ? 'audio/wav' : format === 'pcm' ? 'audio/L16' : 'audio/mpeg';
  const r = await fetch(`${baseUrl}/audio/speech`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey || ''}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: apiModelId, input: req.text, ...(req.voice ? { voice: req.voice } : {}), ...(req.speed ? { speed: req.speed } : {}), response_format: format }),
    signal: ttsSignal(req),
  });
  if (!r.ok) throw new LlmError(r.status, `tts ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  return { audio: new Uint8Array(await r.arrayBuffer()), mime };
}

/** 阿里云百炼(DashScope)官方域名无 OpenAI /audio/speech(实测 404),按域名自动切原生协议。 */
export function isDashScopeBase(baseUrl: string): boolean {
  return /dashscope|aliyuncs\.com/i.test(baseUrl);
}

/** compatible-mode baseUrl → 原生 API 根:同一个百炼 provider 既跑 LLM(compatible-mode)又跑 TTS(原生)。 */
export function dashScopeApiBase(baseUrl: string): string {
  const b = baseUrl.replace(/\/+$/, '');
  if (/\/compatible-mode\/v1$/.test(b)) return b.replace(/\/compatible-mode\/v1$/, '/api/v1');
  if (/\/api\/v1$/.test(b)) return b;
  return `${b}/api/v1`; // 裸域名(https://dashscope.aliyuncs.com)
}

/**
 * 百炼原生 TTS:POST /services/aigc/multimodal-generation/generation(qwen3-tts-flash / -vc- / -vd- 全系),
 * 非流式响应给 24h 有效的音频 URL,服务端下载后回传字节。speed 参数百炼不支持,忽略。
 */
/**
 * 百炼原生 qwen3-tts 不带音色直接 400("The voice property is required"):没传就用系统音色 Cherry,同 CosyVoice 兜 longxiaochun_v2。
 * 复刻 / 设计模型(-vc- / -vd-)只认自建音色,兜不了,照旧不传、让上游报错。与 server ttsUpstream.ts 那份逐字一致。
 */
export function dashScopeDefaultVoice(apiModelId: string): string | undefined {
  return /-v[cd]-/i.test(apiModelId) ? undefined : 'Cherry';
}

async function synthesizeDashScopeTts(baseUrl: string, apiKey: string | undefined, apiModelId: string, req: SpeechRequest): Promise<SpeechResult> {
  const voice = req.voice || dashScopeDefaultVoice(apiModelId);
  const r = await fetch(`${dashScopeApiBase(baseUrl)}/services/aigc/multimodal-generation/generation`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey || ''}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: apiModelId, input: { text: req.text, ...(voice ? { voice } : {}) } }),
    signal: ttsSignal(req),
  });
  if (!r.ok) throw new Error(`dashscope tts ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const j: any = await r.json();
  const url = j?.output?.audio?.url;
  if (!url) throw new Error(`dashscope tts 未返回音频:${JSON.stringify(j?.output || j).slice(0, 200)}`);
  const a = await fetch(url, { signal: ttsSignal(req) });
  if (!a.ok) throw new Error(`dashscope tts 音频下载失败 ${a.status}`);
  return { audio: new Uint8Array(await a.arrayBuffer()), mime: 'audio/wav' };
}

const COSY_SAMPLE_RATE = 24000; // ponytail: cosyvoice-v2/v3 均支持;须与自建 WAV 头一致,改这一处即可

/** 16-bit 单声道 PCM → WAV(自算长度,头部正确;微信只认头部合法的 WAV,故不吃百炼流式 wav 的占位头)。 */
export function pcmToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/**
 * 百炼 CosyVoice(cosyvoice-v1/v2/v3/v3.5)与 Qwen-Audio-TTS(qwen-audio-*-tts-*,10-04 实测同一协议):WebSocket 实时协议,与 qwen3-tts 的一发一收不同。
 * run-task → task-started → continue-task(整段文本)+ finish-task → 收 binary 音频帧 → task-finished。
 * 我们非流式消费:拼齐所有 binary 帧作整段返回;wav 场景取 pcm 后自封 WAV 头(保证微信可播)。
 */
function synthesizeCosyVoiceWs(baseUrl: string, apiKey: string | undefined, apiModelId: string, req: SpeechRequest): Promise<SpeechResult> {
  const wantWav = (req.format || 'mp3') === 'wav';
  const wsFormat = wantWav ? 'pcm' : (req.format || 'mp3');
  const taskId = randomUUID();
  const wsUrl = `wss://${new URL(baseUrl).host}/api-ws/v1/inference`; // dashscope(-intl).aliyuncs.com 经典实时端点
  return new Promise<SpeechResult>((resolve, reject) => {
    // 进来时已经取消了的:下面那个 abort 监听等不到已经发生过的事件,不拦就会照常连上去把文本发出去
    if (req.signal?.aborted) { reject(new Error('cosyvoice tts aborted')); return; }
    const chunks: Buffer[] = [];
    let started = false, settled = false;
    let timer: NodeJS.Timeout | undefined;
    const ws = new WebSocket(wsUrl, { headers: { Authorization: `bearer ${apiKey || ''}` } });
    const done = (err: Error | null, res?: SpeechResult) => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
      try { ws.close(); } catch { /* noop */ }
      err ? reject(err) : resolve(res!);
    };
    const onAbort = () => done(new Error('cosyvoice tts aborted'));
    req.signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => done(new Error('cosyvoice tts 超时(60s)')), 60_000);

    ws.on('open', () => {
      ws.send(JSON.stringify({
        header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
        payload: {
          task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer', model: apiModelId,
          parameters: { text_type: 'PlainText', voice: req.voice || 'longxiaochun_v2', format: wsFormat, sample_rate: COSY_SAMPLE_RATE, ...(req.speed ? { rate: req.speed } : {}) },
          input: {},
        },
      }));
    });
    ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      if (isBinary) { chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)); return; }
      let msg: any; try { msg = JSON.parse(data.toString()); } catch { return; }
      const ev = msg?.header?.event;
      if (ev === 'task-started' && !started) {
        started = true;
        ws.send(JSON.stringify({ header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' }, payload: { input: { text: req.text } } }));
        ws.send(JSON.stringify({ header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' }, payload: { input: {} } }));
      } else if (ev === 'task-finished') {
        const audio = Buffer.concat(chunks);
        if (!audio.length) return done(new Error('cosyvoice tts 未返回音频'));
        done(null, wantWav
          ? { audio: pcmToWav(audio, COSY_SAMPLE_RATE), mime: 'audio/wav' }
          : { audio, mime: wsFormat === 'mp3' ? 'audio/mpeg' : wsFormat === 'wav' ? 'audio/wav' : 'audio/L16' });
      } else if (ev === 'task-failed') {
        done(new Error(`cosyvoice tts 失败:${msg?.header?.error_code || ''} ${msg?.header?.error_message || ''}`.trim()));
      }
    });
    ws.on('error', (e: Error) => done(e));
    ws.on('close', () => done(new Error('cosyvoice tts 连接提前关闭')));
  });
}

export function createMultiBrain(httpBrain: CloudBrainServices, registry: ProviderRegistry): CloudBrainServices {
  /** 订阅登录的 provider:调用前续期,并把新 token 换进注册表。对话走 resolveModelAndKey,图像 / 语音走下面的 withFreshKey。
   *  显式配置的同名 provider(不带 oauth 标记)压过订阅登录 → 不碰它的 key。续期失败不拦调用,让上游的报错说话。 */
  /** 订阅登录的凭证以盘上为准:快到期就续、别的进程换过(续期 / 换号重新登录)就跟上。有变化时 token 与 account id 成对换进注册表。 */
  const syncOAuth = async (providerId: string, force = false): Promise<string | undefined> => {
    const p = registry.list().find((x) => x.providerId === providerId);
    if (!p?.oauth) return undefined;
    const cred = await freshOAuthCred(providerId, force).catch(() => undefined);
    if (cred && (cred.access_token !== p.apiKey || cred.account_id !== p.accountId)) registry.setCreds(providerId, cred.access_token, cred.account_id, cred.fastTiers);
    return cred?.access_token;
  };
  /** 图像 / 语音:直接拿 provider 的 key 发请求,不经 resolveModelAndKey。订阅登录的 provider 在这里补上对话那条路的同一套续期 ——
   *  调用前按到期时间续;上游明说凭证失效时强制续一次,换到了新 token 才再试一次(同一个 token 再试必败)。
   *  显式配置的 provider(用户自己的 key)原样直调,失败也不重试。 */
  const withFreshKey = async <T>(providerId: string, call: (apiKey: string | undefined) => Promise<T>): Promise<T> => {
    const now = () => registry.list().find((x) => x.providerId === providerId);
    const keyNow = (): string | undefined => now()?.apiKey;
    // 用户自己配 key 的 provider:不经任何 await,当场就调(与改之前同一个时序 —— 调用方紧跟着取消时,请求那头的取消监听来得及挂上)。
    if (!now()?.oauth) return call(keyNow());
    await syncOAuth(providerId);
    const used = keyNow();
    try { return await call(used); } catch (e) {
      if (!isAuthExpiredLlmError(e) || !(await syncOAuth(providerId, true)) || keyNow() === used) throw e;
      return call(keyNow());
    }
  };
  /** 视频分发:`<providerId>/<模型>` 或 videoModelIds 命中 → 用用户自己的 Key 直接找厂商;其余交给云端。 */
  const multiVideos = (): VideosBrain => {
    const hosted = httpBrain.videos;
    const direct = () => registry.list().flatMap((p) => (p.videoModelIds ?? []).flatMap((mid) => {
      const preset = videoPreset(mid);
      return preset ? [{ id: `${p.providerId}/${mid}`, provider: p, preset, apiModel: mid }] : [];
    }));
    const find = (model: string) => {
      const listed = direct().find((m) => m.id === model || m.apiModel === model);
      if (listed) return listed;
      const p = registry.list().find((x) => model.startsWith(x.providerId + '/'));
      const apiModel = p ? model.slice(p.providerId.length + 1) : '';
      const preset = p && videoPreset(apiModel);
      return p && preset ? { id: model, provider: p, preset, apiModel } : null;
    };
    const at = (m: NonNullable<ReturnType<typeof find>>, apiKey?: string) =>
      ({ baseUrl: m.preset.adapter === 'wan' ? dashScopeApiBase(m.provider.baseUrl) : m.provider.baseUrl, apiKey: apiKey || '', apiModel: m.apiModel });
    const cloud = (): VideosBrain => { if (!hosted) throw new Error('No video service is connected.'); return hosted; };
    return {
      models: async (signal) => {
        const own: VideoModel[] = direct().map((m) => ({ id: m.id, name: m.preset.name, provider: m.provider.providerId, capabilities: m.preset.capabilities }));
        try {
          const r = hosted ? await hosted.models(signal) : { models: [], defaultModelId: null };
          return { models: [...r.models, ...own], defaultModelId: r.defaultModelId };
        } catch (error) {
          if (!own.length) throw error;
          return { models: own, defaultModelId: null }; // 没登录 / 断网:自带 Key 的照用
        }
      },
      quote: async (params, signal) => {
        const m = find(params.model);
        const mine = direct().map((x) => x.id);
        if (!m) {
          const q = await cloud().quote(params, signal);
          return { ...q, options: { ...q.options, model: [...q.options.model, ...mine.map((value) => ({ value, estimate: { source: 'own_key' as const } }))] } };
        }
        const q = directVideoQuote(m.preset.capabilities, { ...params, model: m.id }, mine.includes(m.id) ? mine : [...mine, m.id]);
        // 参数菜单里云端模型那几行的预计:问一次云端,问不到就只列自己的
        const others = hosted ? await hosted.models(signal).then(async ({ models }) => models.length ? (await hosted.quote({ ...params, model: models[0].id }, signal)).options.model : []).catch(() => []) : [];
        return { ...q, options: { ...q.options, model: [...others, ...q.options.model] } };
      },
      advance: async (req, prior, save) => {
        const m = find(req.params.model);
        return m ? withFreshKey(m.provider.providerId, (key) => advanceDirectVideo(m.preset.adapter, at(m, key), req, prior, save)) : cloud().advance(req, prior, save);
      },
      cancel: async (req, shoot) => {
        const m = find(req.params.model);
        return m ? withFreshKey(m.provider.providerId, (key) => cancelDirectVideo(m.preset.adapter, at(m, key), shoot)) : cloud().cancel(req, shoot);
      },
    };
  };
  return {
    ...httpBrain,
    search: {
      // 搜索分发:本地配了 provider(config.json webSearch 段)→ 本地直搜(BYO-key);
      // 否则走云 brain;云不可用(未登录/断网/云侧全败)→ 本地 DuckDuckGo 免费兜底。
      runSearch: async (query, maxResults, context) => {
        context?.signal?.throwIfAborted();
        if (hasLocalSearchProvider(loadLocalWebSearchConfig())) return runLocalSearch(query, maxResults);
        // A direct model ID belongs to the local provider registry, not the hosted catalog.
        const hosted = context?.modelId && registry.has(context.modelId) ? { ...context, modelId: undefined } : context;
        try {
          return await httpBrain.search.runSearch(query, maxResults, hosted);
        } catch (e) {
          context?.signal?.throwIfAborted();
          const out = await runLocalSearch(query, maxResults, { provider: 'duckduckgo' });
          out.text = `[web_search note] cloud search unavailable (${e instanceof Error ? e.message : String(e)}); results served by local ${out.provider}.\n\n${out.text}`;
          return out;
        }
      },
      // 搜图:本地 DeepSeek 源在用 → 用户自己的 Key 直搜;否则走云端(云端有没有,由它自己答)。
      canSearchImages: async () => hasLocalImageSearch(loadLocalWebSearchConfig()) || (await httpBrain.search.canSearchImages?.()) === true,
      searchImages: async (query, maxResults, context) => {
        context?.signal?.throwIfAborted();
        if (hasLocalImageSearch(loadLocalWebSearchConfig())) return searchLocalImages(query, maxResults, context?.signal);
        if (!httpBrain.search.searchImages) throw new Error('image_search_unavailable');
        return httpBrain.search.searchImages(query, maxResults, context);
      },
    },
    models: {
      ...httpBrain.models,
      // 直连 provider 目录(模型选择器/Providers 页用;剥掉 apiKey,baseUrl 仅供 UI 展示)。
      listDirectProviders: () =>
        registry.list().map((p) => ({ providerId: p.providerId, protocol: p.protocol, baseUrl: p.baseUrl, modelIds: p.modelIds, imageModelIds: p.imageModelIds, videoModelIds: p.videoModelIds, ttsModelIds: p.ttsModelIds, noVisionModelIds: p.noVisionModelIds, ...(p.fastTiers ? { fastTiers: p.fastTiers } : {}), ...(p.ultrafastTiers ? { ultrafastTiers: p.ultrafastTiers } : {}) })),
      hasDirectModel: (modelId: string) => registry.has(modelId),
      providerQuota: async (modelId: string) => {
        const pid = registry.resolve(modelId)?.model.provider;
        if (!pid) return null;
        // 订阅登录的 token 照对话那条路续期;account id 要和续完的 token 成对,所以回调里再读一次注册表
        return withFreshKey(pid, async () => {
          const p = registry.list().find((x) => x.providerId === pid);
          return p ? fetchProviderQuota(p) : null;
        });
      },
    },
    images: {
      listPending: httpBrain.images?.listPending,
      recover: httpBrain.images?.recover,
      acknowledge: httpBrain.images?.acknowledge,
      edit: async (req: ImageEditRequest) => {
        for (const p of registry.list()) {
          const slash = req.model.startsWith(p.providerId + '/');
          const apiModelId = slash ? req.model.slice(p.providerId.length + 1) : ((p.imageModelIds || []).includes(req.model) ? req.model : null);
          if (apiModelId) return withFreshKey(p.providerId, (key) => editDirectImage(p.baseUrl, key, apiModelId, req));
        }
        if (!httpBrain.images?.edit) throw new Error('Image editing is unavailable in this environment');
        return httpBrain.images.edit(req);
      },
      // 生图分发:命中直连 provider 的图像模型(imageModelIds 或 <providerId>/<model>)→ 直连用户端点;
      // 否则委托 httpBrain(Forsion 托管 /v1/images)。
      generate: async (req: ImageGenRequest) => {
        for (const p of registry.list()) {
          const slash = req.model.startsWith(p.providerId + '/');
          const apiModelId = slash ? req.model.slice(p.providerId.length + 1) : ((p.imageModelIds || []).includes(req.model) ? req.model : null);
          if (apiModelId) return withFreshKey(p.providerId, (key) => generateDirectImage(p.baseUrl, key, apiModelId, req));
        }
        if (!httpBrain.images) throw new Error('当前未配置云端生图');
        return httpBrain.images.generate(req);
      },
    },
    videos: multiVideos(),
    tts: {
      // 语音合成分发:命中直连 provider 的 TTS 模型(ttsModelIds 或 <providerId>/<model>)→ 直连用户端点;
      // 否则是 Forsion 云端的朗读模型 → 委托 httpBrain(key 住云端,按字符计费)。
      synthesize: async (req: SpeechRequest) => {
        for (const p of registry.list()) {
          const slash = req.model.startsWith(p.providerId + '/');
          const apiModelId = slash ? req.model.slice(p.providerId.length + 1) : ((p.ttsModelIds || []).includes(req.model) ? req.model : null);
          if (apiModelId) {
            const fn = !isDashScopeBase(p.baseUrl)
              ? synthesizeDirectTts
              : /^cosyvoice|^qwen-audio-.*tts/i.test(apiModelId) ? synthesizeCosyVoiceWs : synthesizeDashScopeTts; // CosyVoice / Qwen-Audio-TTS 走同一套 WS,余走 HTTP
            return withFreshKey(p.providerId, (key) => fn(p.baseUrl, key, apiModelId, req));
          }
        }
        if (httpBrain.tts) return httpBrain.tts.synthesize(req);
        throw new Error(`未找到 TTS 模型 ${req.model} 对应的直连 provider(需在 provider 的 ttsModelIds 声明或用 <providerId>/<model> 形式)`);
      },
    },
    voices: httpBrain.voices, // 云端音色只有 Forsion 账号一条路:自带连接的复刻走 /agent/tts/voices/*
    realtime: {
      // 实时语音分发:<providerId>/<model> 命中本机 provider → 直连(只接百炼:Qwen-Omni / Qwen-Audio Realtime,OpenAI 兼容事件协议);
      // 否则是 Forsion 云端的实时模型 → 委托 httpBrain(云端中转,计费在云端)。
      // 端点用经典域名 wss://dashscope(-intl).aliyuncs.com/api-ws/v1/realtime(10-01 实测可用,无需业务空间 ID)。
      // TANGU_REALTIME_UPSTREAM:台架把直连的上游换成本地假百炼(desktop scripts/realtime-voice.e2e.cjs),免烧额度。
      endpoint: (model: string) => {
        const p = registry.list().find((x) => model.startsWith(x.providerId + '/'));
        if (!p) {
          if (!httpBrain.realtime) throw new Error(`No provider for realtime model ${model} (use <providerId>/<model>)`);
          return httpBrain.realtime.endpoint(model);
        }
        if (!isDashScopeBase(p.baseUrl)) throw new Error(`Realtime voice needs an Alibaba Cloud Bailian (DashScope) provider; ${p.providerId} is not one`);
        const apiModelId = model.slice(p.providerId.length + 1);
        return {
          url: `${process.env.TANGU_REALTIME_UPSTREAM || `wss://${new URL(p.baseUrl).host}/api-ws/v1/realtime`}?model=${encodeURIComponent(apiModelId)}`,
          headers: { Authorization: `Bearer ${p.apiKey || ''}` },
        };
      },
    },
    llm: {
      resolveModelAndKey: async (modelId: string) => {
        const local = registry.resolve(modelId);
        if (!local) return httpBrain.llm.resolveModelAndKey(modelId);
        // 同步后重新解析:token 与 account id 都从注册表取,不会出现新 token 配旧账号。
        return (await syncOAuth((local.model as any).provider)) ? registry.resolve(modelId)! : local; // local.model 带 DIRECT_MARK
      },
      refreshModelKey: async (modelId: string) => {
        const local = registry.resolve(modelId);
        return (local && (await syncOAuth((local.model as any).provider, true))) || null;
      },
      buildProviderPayload: async (opts: BuildPayloadOpts) => {
        if ((opts.model as any)?.[DIRECT_MARK]) {
          const payload = buildOpenAiCompatPayload(opts);
          // 思考档位按 modelCapabilities 能力表下发(每家形态不同:effort / budget_tokens /
          // enable_thinking / thinking:{type} …;未知端点退到系统提示兜底)。见 tune 注释。
          const resolved = registry.resolve((opts.model as any).id);
          const effective = tuneOpenAiDirectPayload(payload, opts.thinkingLevel, {
            baseUrl: resolved?.baseUrl,
            provider: (opts.model as any).provider,
            apiModelId: resolved?.apiModelId,
          });
          // Fast 档:只在 provider 的 fastTiers 列了这个模型时发。fastTiers 只有两个来源 —— Codex 订阅目录、官方 OpenAI / Anthropic
          // 主机的模型表(providerRegistry OFFICIAL_FAST);别的网关没有,未知端点不发未知字段。
          //   Codex 订阅(account 标记 + Responses):service_tier "priority",与 Codex CLI /fast 同 wire(它的后端拒 "fast")。
          //   官方 Anthropic:speed "fast";官方 OpenAI(chat / responses 都认):service_tier "fast"。
          //   极速档(fast='ultra')只有官方 OpenAI 的 ultrafastTiers:service_tier "ultrafast",且只认 Responses → 改道;没有就按 Fast 发。
          const fastProvider = opts.fast && resolved?.apiModelId ? registry.list().find((p) => p.providerId === (opts.model as any).provider) : undefined;
          if (opts.fast === 'ultra' && !payload[ACCOUNT_MARK] && fastProvider?.ultrafastTiers?.[resolved!.apiModelId!]) {
            payload.service_tier = 'ultrafast';
            payload[PROTOCOL_MARK] = 'openai-responses';
          } else if (fastProvider?.fastTiers?.[resolved!.apiModelId!]) {
            if (payload[ACCOUNT_MARK]) { if (payload[PROTOCOL_MARK] === 'openai-responses') payload.service_tier = 'priority'; }
            else if (payload[PROTOCOL_MARK] === 'anthropic-messages') payload.speed = 'fast';
            else payload.service_tier = 'fast';
          }
          // 仪器:TANGU_LLM_DEBUG=1 时记下这次调用要的档位、夹紧后的档位和实际写进请求的思考字段(发出后再补用量与耗时)。
          // 不传 thinkingLevel = 关思考且不报错,后台调用质量差时先看这一行(docs/direct-model-calls.md)。
          if (process.env.TANGU_LLM_DEBUG === '1') {
            const sys = (opts.messages as any[]).find((m) => m?.role === 'system')?.content;
            llmDebug.set(payload, `model=${resolved?.apiModelId || payload.model} tools=${opts.tools?.length || 0} asked=${opts.thinkingLevel ?? '(unset)'} effective=${effective} wire=${JSON.stringify({ reasoning_effort: payload.reasoning_effort, thinking: payload.thinking, reasoning: payload.reasoning, enable_thinking: payload.enable_thinking, service_tier: payload.service_tier, speed: payload.speed })} maxTokens=${opts.maxTokens ?? '(unset)'} system=${JSON.stringify(String(typeof sys === 'string' ? sys : '').slice(0, 48))}`);
          }
          return payload;
        }
        return httpBrain.llm.buildProviderPayload(opts);
      },
      streamProviderCompletion: async (opts: StreamOpts) => {
        const p = opts.payload as any;
        if (p?.[DIRECT_MARK]) {
          if (heartbeatLease()) throw new Error('heartbeat_model');
          // Protocols can retry inside a single stream call. Check the account on each dispatch.
          const onRequestStart = opts.onRequestStart;
          opts = { ...opts, onRequestStart: () => {
            const account = runCloudAccount();
            if (account !== undefined && account !== httpBrain.cloud?.accountBinding?.()) {
              const current = httpBrain.cloud?.runBinding?.();
              if (!current || !matchesRunModelAccount(current)) throw new LlmError(409, 'account_changed');
            }
            onRequestStart?.();
          } };
          // 订阅登录的原生端点据协议再分发;缺省 OpenAI 兼容。
          const sendOnce = () => p[PROTOCOL_MARK] === 'anthropic-messages' ? streamAnthropicMessages(opts)
            : p[PROTOCOL_MARK] === 'openai-responses' ? streamOpenAiResponses(opts)
            : streamOpenAiCompat(opts);
          // 官方 API 的 Fast / 极速档有独立限额(未开通的组织限额为 0):429 就降一档立刻重发(极速 → 快速 → 标准),不等通用重试白撞三次。
          // 降档会让 Anthropic 那一轮提示缓存整段不命中(两档不共用缓存),比卡住强。Codex 订阅的 priority 不在此列。
          // ponytail: 不记冷却,下一轮仍先试快档(撞 429 只花几百毫秒);频繁撞再加按 retry-after 的冷却。
          const send = async (): Promise<StreamResult> => {
            try { return await sendOnce(); } catch (err) {
              // 快档 429 的 Retry-After 说的是快档自己的容量;降到标准档是另一份容量,照旧当场重发,不按它等
              // (按它等 = 白等或整轮失败,评审 #5 这一处不采纳)。标准档再 429 才交给重试链按 Retry-After 处理。
              if (!(err instanceof LlmError && err.status === 429 && !isQuotaExhaustedLlmError(err)) || p[ACCOUNT_MARK] || !downgradeSpeedTier(p)) throw err;
              console.warn(`[multiBrain] ${p.model} 快档被限流(429),降到 ${p.service_tier || p.speed || 'standard'} 重发`);
              return send();
            }
          };
          const tag = llmDebug.get(p[MASKED_FROM] ?? p);
          if (!tag) return send();
          const t0 = Date.now();
          const res = await send();
          console.log(`[llm-debug] ${tag} → ms=${Date.now() - t0} prompt=${res.usage?.prompt_tokens ?? 0} completion=${res.usage?.completion_tokens ?? 0} reasoning=${res.usage?.reasoning_tokens ?? 0} finish=${res.finishReason ?? ''}`);
          return res;
        }
        return httpBrain.llm.streamProviderCompletion(opts);
      },
      // FIM 只有 Forsion 云端能做(按模型的 fimProtocol 走 completions / Codestral);直连 / 订阅模型没有这条路 → 不支持。
      fimCompletion: async (opts: FimCompletionOpts) => {
        if (registry.resolve(opts.modelId) || !httpBrain.llm.fimCompletion) throw fimUnsupportedError();
        return httpBrain.llm.fimCompletion(opts);
      },
    },
  };
}

/** 官方 API 速度档降一级(原地改 payload):ultrafast → fast → 标准;Anthropic speed fast → 标准。已是标准返回 false。 */
export function downgradeSpeedTier(p: any): boolean {
  if (p.service_tier === 'ultrafast') { p.service_tier = 'fast'; return true; }
  if (p.service_tier === 'fast') { delete p.service_tier; return true; }
  if (p.speed === 'fast') { delete p.speed; return true; }
  return false;
}
