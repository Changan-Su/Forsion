import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { pcmToWav, createMultiBrain, downgradeSpeedTier, dashScopeDefaultVoice } from './multiBrain.js';
import { createProviderRegistry } from '../../llm/providerRegistry.js';
import { freshOAuthCred } from '../../llm/providerOAuth.js';
import { openaiToAnthropicBody } from '../../llm/anthropicMessages.js';

vi.mock('../../llm/providerOAuth.js', () => ({ freshOAuthCred: vi.fn() }));
// 假 WebSocket:只记有没有被建出来(真的会连百炼)。
const sockets = vi.hoisted(() => ({ opened: 0 }));
vi.mock('ws', () => ({ default: class { constructor() { sockets.opened++; } on() {} send() {} close() {} } }));

// CosyVoice 走 WS 取 pcm 后自封 WAV;微信只认头部合法的 WAV,这里守住头部字节正确。
describe('pcmToWav', () => {
  it('writes a correct 44-byte mono 16-bit header', () => {
    const pcm = new Uint8Array(1000).fill(7);
    const wav = Buffer.from(pcmToWav(pcm, 24000));
    expect(wav.length).toBe(44 + 1000);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.toString('ascii', 12, 16)).toBe('fmt ');
    expect(wav.toString('ascii', 36, 40)).toBe('data');
    expect(wav.readUInt32LE(4)).toBe(36 + 1000); // RIFF chunk size = 36 + data
    expect(wav.readUInt16LE(20)).toBe(1);         // PCM
    expect(wav.readUInt16LE(22)).toBe(1);         // mono
    expect(wav.readUInt32LE(24)).toBe(24000);     // sample rate
    expect(wav.readUInt32LE(28)).toBe(24000 * 2); // byte rate = rate * blockAlign
    expect(wav.readUInt16LE(32)).toBe(2);         // block align
    expect(wav.readUInt16LE(34)).toBe(16);        // bits/sample
    expect(wav.readUInt32LE(40)).toBe(1000);      // data size
    expect(wav[44]).toBe(7);                      // payload starts right after header
  });
});

describe('订阅登录的凭证在取用时与盘上同步', () => {
  const httpBrain: any = { llm: { resolveModelAndKey: vi.fn(async () => ({ model: { id: 'cloud' }, apiKey: 'cloud-key', baseUrl: 'c', apiModelId: 'cloud' })) }, assets: {} };
  const brain = () => {
    const registry = createProviderRegistry([
      { providerId: 'xai', baseUrl: 'https://cli-chat-proxy.grok.com/v1', apiKey: 'boot', oauth: true },
      { providerId: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', apiKey: 'tok-a', accountId: 'acct-a', protocol: 'openai-responses', oauth: true },
      { providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-user' },
    ]);
    return { registry, brain: createMultiBrain(httpBrain, registry) };
  };
  const cred = (access_token: string, account_id?: string): any => ({ access_token, account_id });
  beforeEach(() => vi.clearAllMocks());

  it('resolve 拿续期后的 token,并换进注册表(图像 / 语音直接读 p.apiKey 的路径也跟上)', async () => {
    vi.mocked(freshOAuthCred).mockResolvedValue(cred('fresh'));
    const { registry, brain: b } = brain();
    expect((await b.llm.resolveModelAndKey('xai/grok-4.7')).apiKey).toBe('fresh');
    expect(freshOAuthCred).toHaveBeenCalledWith('xai', false);
    expect(registry.list().find((p) => p.providerId === 'xai')!.apiKey).toBe('fresh');
  });

  it('别的进程换号登录:token 与 account id 成对换,解析出的模型带新账号', async () => {
    vi.mocked(freshOAuthCred).mockResolvedValue(cred('tok-b', 'acct-b'));
    const { registry, brain: b } = brain();
    const r = await b.llm.resolveModelAndKey('codex/gpt-5.6-luna');
    expect(r.apiKey).toBe('tok-b');
    expect(JSON.stringify(r.model)).toContain('acct-b');
    expect(JSON.stringify(r.model)).not.toContain('acct-a');
    expect(registry.list().find((p) => p.providerId === 'codex')).toMatchObject({ apiKey: 'tok-b', accountId: 'acct-b' });
  });

  it('用户自己配了 key 的 provider 不碰(靠 oauth 标记区分,不看 id)', async () => {
    const { brain: b } = brain();
    expect((await b.llm.resolveModelAndKey('deepseek/deepseek-chat')).apiKey).toBe('sk-user');
    expect(freshOAuthCred).not.toHaveBeenCalled();
    expect(await b.llm.refreshModelKey!('deepseek/deepseek-chat')).toBeNull();
  });

  it('同步抛错 / 盘上已没有这条 → 退回注册表里现有的 token,不让 resolve 失败', async () => {
    vi.mocked(freshOAuthCred).mockRejectedValue(new Error('lock'));
    expect((await brain().brain.llm.resolveModelAndKey('xai/grok-4.7')).apiKey).toBe('boot');
    vi.mocked(freshOAuthCred).mockResolvedValue(undefined);
    expect((await brain().brain.llm.resolveModelAndKey('xai/grok-4.7')).apiKey).toBe('boot');
  });

  it('refreshModelKey 强制续期;云端托管模型没有这回事', async () => {
    vi.mocked(freshOAuthCred).mockResolvedValue(cred('forced'));
    const { brain: b } = brain();
    expect(await b.llm.refreshModelKey!('xai/grok-4.7')).toBe('forced');
    expect(freshOAuthCred).toHaveBeenCalledWith('xai', true);
    expect(await b.llm.refreshModelKey!('gpt-cloud')).toBeNull();
    expect((await b.llm.resolveModelAndKey('gpt-cloud')).apiKey).toBe('cloud-key');
  });
});

// 10-05:续期此前只接在对话那条路上(resolveModelAndKey)。生图 / 改图 / 朗读直接读注册表里的 key 发请求 ——
// 订阅登录的 token 过期后,要等一次对话调用续过,这三条才拿得到新的;期间一直 401。
describe('订阅登录的凭证:生图 / 改图 / 朗读也在调用前续期,凭证失效时强制续一次再试', () => {
  const httpBrain: any = { llm: {}, assets: {} };
  const make = () => {
    const registry = createProviderRegistry([
      { providerId: 'xai', baseUrl: 'https://sub.example/v1', apiKey: 'boot', oauth: true },
      { providerId: 'openai', baseUrl: 'https://api.example/v1', apiKey: 'sk-user', imageModelIds: ['gpt-image-1'], ttsModelIds: ['tts-1'] },
    ]);
    return { registry, brain: createMultiBrain(httpBrain, registry) };
  };
  const cred = (access_token: string): any => ({ access_token });
  const png = { ok: true, json: async () => ({ data: [{ b64_json: 'iVBORw0KGgo=' }] }) };
  const audio = { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  const fail = (status: number, body: string) => ({ ok: false, status, text: async () => body });
  const bearer = (fetchMock: any, i: number): string => fetchMock.mock.calls[i][1].headers.Authorization;
  const stubFetch = (...responses: any[]) => { const f = vi.fn(); for (const r of responses) f.mockResolvedValueOnce(r); vi.stubGlobal('fetch', f); return f; };
  /** 调用前那次(不强制)给 first,强制那次给 forced。 */
  const renewals = (first: any, forced: any) => vi.mocked(freshOAuthCred).mockImplementation(async (_id: string, force?: boolean) => (force ? forced : first));
  beforeEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

  it('调用前续期:三条路都带着续过的 token 出门,并换进注册表', async () => {
    renewals(cred('fresh'), cred('fresh'));
    const { registry, brain: b } = make();
    const f = stubFetch(png, png, audio);
    await b.images!.generate({ model: 'xai/grok-image', prompt: 'a cat' });
    await b.images!.edit!({ model: 'xai/grok-image', prompt: 'a hat', images: [{ b64: 'iVBORw0KGgo=', mime: 'image/png' }] } as any);
    await b.tts!.synthesize({ model: 'xai/grok-tts', text: 'hi' });
    expect([0, 1, 2].map((i) => bearer(f, i))).toEqual(['Bearer fresh', 'Bearer fresh', 'Bearer fresh']);
    expect(f.mock.calls.map((c) => String(c[0]))).toEqual(['https://sub.example/v1/images/generations', 'https://sub.example/v1/images/edits', 'https://sub.example/v1/audio/speech']);
    expect(freshOAuthCred).toHaveBeenCalledWith('xai', false);
    expect(freshOAuthCred).not.toHaveBeenCalledWith('xai', true);
    expect(registry.list().find((p) => p.providerId === 'xai')!.apiKey).toBe('fresh');
  });

  it('requests native GIF over both direct image endpoints and identifies the returned bytes', async () => {
    const { brain: b } = make();
    const gif = { ok: true, json: async () => ({ data: [{ b64_json: 'R0lGODlh' }] }) };
    const f = stubFetch(gif, gif);
    const options = { model: 'openai/gpt-image-2.6-flare', prompt: 'A ball bounces', outputFormat: 'gif', frameCount: 5, frameDurationMs: 120, complexity: 'low' } as const;
    const gen = await b.images!.generate(options);
    const edit = await b.images!.edit!({ ...options, images: [{ b64: 'iVBORw0KGgo=', mime: 'image/png' }] });
    const fields = { model: 'gpt-image-2.6-flare', output_format: 'gif', size: 'auto', complexity: 'low' };
    expect(JSON.parse(f.mock.calls[0][1].body)).toMatchObject({ ...fields, frame_count: 5, frame_duration_ms: 120 });
    expect(Object.fromEntries(f.mock.calls[1][1].body)).toMatchObject({ ...fields, frame_count: '5', frame_duration_ms: '120' });
    expect(gen.images[0].mime).toBe('image/gif');
    expect(edit.images[0].mime).toBe('image/gif');
  });

  it('rejects GIF options before a direct still-image model can bill for a still', async () => {
    const { brain: b } = make();
    const f = stubFetch(png);
    const req = { model: 'openai/gpt-image-1', prompt: 'A ball bounces', outputFormat: 'gif' } as const;
    await expect(b.images!.generate(req)).rejects.toThrow('require a GPT Image 2.6 model');
    await expect(b.images!.edit!({ ...req, images: [{ b64: 'iVBORw0KGgo=', mime: 'image/png' }] })).rejects.toThrow('require a GPT Image 2.6 model');
    expect(f).not.toHaveBeenCalled();
  });

  it.each([
    ['401', fail(401, 'unauthorized')],
    ['网关用 502 包着的「凭证失效」', fail(502, 'Invalid or expired credentials')],
  ])('上游说凭证失效(%s)→ 强制续一次,换到新 token 再试一次', async (_name, denied) => {
    renewals(cred('boot'), cred('renewed'));
    const { brain: b } = make();
    const f = stubFetch(denied, png);
    const out = await b.images!.generate({ model: 'xai/grok-image', prompt: 'a cat' });
    expect(out.images).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(2);
    expect([bearer(f, 0), bearer(f, 1)]).toEqual(['Bearer boot', 'Bearer renewed']);
    expect(freshOAuthCred).toHaveBeenCalledWith('xai', true);
  });

  it('改图、朗读同样:凭证失效 → 续 → 再试', async () => {
    renewals(cred('boot'), cred('renewed'));
    const { brain: b } = make();
    const f = stubFetch(fail(401, 'expired'), png, fail(401, 'expired'), audio);
    expect((await b.images!.edit!({ model: 'xai/grok-image', prompt: 'a hat', images: [{ b64: 'iVBORw0KGgo=', mime: 'image/png' }] } as any)).images).toHaveLength(1);
    vi.mocked(freshOAuthCred).mockImplementation(async (_id: string, force?: boolean) => cred(force ? 'renewed-2' : 'renewed'));
    expect((await b.tts!.synthesize({ model: 'xai/grok-tts', text: 'hi' })).audio).toHaveLength(3);
    expect([0, 1, 2, 3].map((i) => bearer(f, i))).toEqual(['Bearer boot', 'Bearer renewed', 'Bearer renewed', 'Bearer renewed-2']);
  });

  it('续不了 / 续完还是同一个 token → 不白试第二次,原样报上游的错', async () => {
    const { brain: b } = make();
    renewals(cred('boot'), undefined); // 强制续期拿不到(已登出 / 不是订阅登录了)
    let f = stubFetch(fail(401, 'expired'));
    await expect(b.images!.generate({ model: 'xai/grok-image', prompt: 'x' })).rejects.toThrow('image gen 401: expired');
    expect(f).toHaveBeenCalledTimes(1);
    renewals(cred('boot'), cred('boot')); // 续期没换出新 token
    f = stubFetch(fail(401, 'expired'));
    await expect(b.tts!.synthesize({ model: 'xai/grok-tts', text: 'hi' })).rejects.toThrow('tts 401: expired');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('不是凭证的问题(500 / 400)→ 不续期、不重试', async () => {
    renewals(cred('boot'), cred('renewed'));
    const { brain: b } = make();
    const f = stubFetch(fail(500, 'upstream down'));
    await expect(b.images!.generate({ model: 'xai/grok-image', prompt: 'x' })).rejects.toThrow('image gen 500: upstream down');
    expect(f).toHaveBeenCalledTimes(1);
    expect(freshOAuthCred).not.toHaveBeenCalledWith('xai', true);
  });

  it('用户自己配了 key 的 provider:不续期,401 也不重试,报错原样', async () => {
    const { brain: b } = make();
    const f = stubFetch(fail(401, 'bad key'), fail(401, 'bad key'));
    await expect(b.images!.generate({ model: 'gpt-image-1', prompt: 'x' })).rejects.toThrow('image gen 401: bad key');
    await expect(b.tts!.synthesize({ model: 'tts-1', text: 'hi' })).rejects.toThrow('tts 401: bad key');
    expect(f).toHaveBeenCalledTimes(2);
    expect([bearer(f, 0), bearer(f, 1)]).toEqual(['Bearer sk-user', 'Bearer sk-user']);
    expect(freshOAuthCred).not.toHaveBeenCalled();
  });

  // Codex 评审 10-05:包了一层之后,用户自己配 key 的 provider 也要先过一个 await 才发请求 —— 调用方紧跟着取消时,
  // 请求那头的取消监听挂晚了(百炼的流式合成走 WebSocket,监听等不到已经发生过的取消,文本照发)。
  it('用户自己配 key 的 provider:当场就发,不先过任何 await', () => {
    const { brain: b } = make();
    const f = stubFetch(png, audio);
    void b.images!.generate({ model: 'gpt-image-1', prompt: 'x' }).catch(() => {});
    void b.tts!.synthesize({ model: 'tts-1', text: 'hi' }).catch(() => {});
    expect(f).toHaveBeenCalledTimes(2); // 这一行与上面两次调用之间没有 await
  });

  it('百炼流式合成:进来时已经取消 → 不建连接', async () => {
    const registry = createProviderRegistry([{ providerId: 'bailian', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'sk-user', ttsModelIds: ['cosyvoice-v2'] }]);
    const b = createMultiBrain(httpBrain, registry);
    const ac = new AbortController(); ac.abort();
    sockets.opened = 0;
    await expect(b.tts!.synthesize({ model: 'cosyvoice-v2', text: 'hi', signal: ac.signal })).rejects.toThrow('aborted');
    expect(sockets.opened).toBe(0);
  });

  it('续期本身抛错 → 不拦调用,带着现有的 token 照发', async () => {
    vi.mocked(freshOAuthCred).mockRejectedValue(new Error('lock'));
    const { brain: b } = make();
    const f = stubFetch(png);
    expect((await b.images!.generate({ model: 'xai/grok-image', prompt: 'x' })).images).toHaveLength(1);
    expect(bearer(f, 0)).toBe('Bearer boot');
  });
});

// 通话模型的分发:`<providerId>/<model>` 命中本机百炼 → 带用户自己的 key 直连;其余(Forsion 云端的实时模型 id)→ 交给 httpBrain 走云端中转。
describe('实时语音:自带百炼直连,否则走 Forsion 云端', () => {
  const cloud = vi.fn((model: string) => ({ url: `wss://cloud.test/api/brain/realtime?model=${model}`, headers: { Authorization: 'Bearer forsion-token' } }));
  const make = (withCloud = true) => createMultiBrain({ llm: {}, assets: {}, ...(withCloud ? { realtime: { endpoint: cloud } } : {}) } as any, createProviderRegistry([
    { providerId: 'bailian', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'sk-user' },
    { providerId: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-ds' },
    { providerId: 'volcengine', baseUrl: 'https://openspeech.bytedance.com', apiKey: 'volc-key' },
  ]));
  beforeEach(() => { cloud.mockClear(); delete process.env.TANGU_REALTIME_UPSTREAM; });

  it('命中火山引擎豆包语音 provider:X-Api-Key 直连 Seeduplex,带豆包方言与上游模型名', () => {
    expect(make().realtime!.endpoint('volcengine/seeduplex')).toEqual({
      url: 'wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue', headers: { 'X-Api-Key': 'volc-key' }, dialect: 'doubao', apiModel: '1.2.6.1' });
    expect(make().realtime!.endpoint('volcengine/1.2.6.2').apiModel).toBe('1.2.6.2');
    process.env.TANGU_REALTIME_UPSTREAM = 'ws://127.0.0.1:9/fake';
    expect(make().realtime!.endpoint('volcengine/seeduplex').url).toBe('ws://127.0.0.1:9/fake');
    expect(cloud).not.toHaveBeenCalled();
  });

  it('命中本机百炼 provider:直连、用用户的 key,不碰云端', () => {
    expect(make().realtime!.endpoint('bailian/qwen3.5-omni-flash-realtime')).toEqual({
      url: 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3.5-omni-flash-realtime', headers: { Authorization: 'Bearer sk-user' } });
    expect(cloud).not.toHaveBeenCalled();
  });
  it('只按主机名认豆包:路径或查询里带豆包域名的百炼地址照旧走百炼', async () => {
    const { isVolcVoiceBase } = await import('./multiBrain.js');
    expect(isVolcVoiceBase('https://openspeech.bytedance.com')).toBe(true);
    expect(isVolcVoiceBase('https://dashscope.aliyuncs.com/compatible-mode/v1?x=openspeech.bytedance.com')).toBe(false);
    expect(isVolcVoiceBase('https://proxy.example.com/openspeech.bytedance.com/v1')).toBe(false);
    expect(isVolcVoiceBase('not a url')).toBe(false);
  });
  it('不带 provider 前缀(云端的实时模型 id,含导入出来的 pr-<hash>):走云端,用 Forsion 的 token,用户的 key 不外带', () => {
    for (const id of ['qwen3.5-omni-flash-realtime', 'pr-0a1b2c']) {
      const ep = make().realtime!.endpoint(id);
      expect(ep.url).toBe(`wss://cloud.test/api/brain/realtime?model=${id}`);
      expect(JSON.stringify(ep)).not.toContain('sk-user');
    }
  });
  it('命中的 provider 不是百炼:照旧报错,不悄悄改走云端计费', () => {
    expect(() => make().realtime!.endpoint('deepseek/some-realtime')).toThrow(/Bailian/);
    expect(cloud).not.toHaveBeenCalled();
  });
  it('没有云端通话的大脑(老实现):保持原来的报错', () => {
    expect(() => make(false).realtime!.endpoint('qwen3.5-omni-flash-realtime')).toThrow(/No provider/);
  });
});

// 10-14 云端朗读:直连提供方里没有这个朗读模型 → 交给 Forsion 云端(httpBrain.tts);云端也没有朗读能力才报错。
describe('朗读分发:直连没命中走云端', () => {
  const registry = () => createProviderRegistry([{ providerId: 'openai', baseUrl: 'https://api.example/v1', apiKey: 'sk-user', ttsModelIds: ['tts-1'] }]);
  beforeEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

  it('不是直连的模型 → 委托 httpBrain.tts,原样带上参数', async () => {
    const synthesize = vi.fn(async () => ({ audio: new Uint8Array([9]), mime: 'audio/mpeg' }));
    const b = createMultiBrain({ llm: {}, assets: {}, tts: { synthesize } } as any, registry());
    const out = await b.tts!.synthesize({ model: 'reader', text: 'hi', voice: 'Cherry' });
    expect(out.audio).toEqual(new Uint8Array([9]));
    expect(synthesize).toHaveBeenCalledWith({ model: 'reader', text: 'hi', voice: 'Cherry' });
  });

  it('直连命中的照旧直连,不碰云端', async () => {
    const synthesize = vi.fn();
    const f = vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer });
    vi.stubGlobal('fetch', f);
    await createMultiBrain({ llm: {}, assets: {}, tts: { synthesize } } as any, registry()).tts!.synthesize({ model: 'tts-1', text: 'hi' });
    expect(String(f.mock.calls[0][0])).toBe('https://api.example/v1/audio/speech');
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('云端也没有朗读能力 → 报「找不到直连 provider」', async () => {
    await expect(createMultiBrain({ llm: {}, assets: {} } as any, registry()).tts!.synthesize({ model: 'reader', text: 'hi' })).rejects.toThrow('未找到 TTS 模型');
  });
});

describe('Fast 档:只在 Codex 订阅且目录列了这一档时发 service_tier', () => {
  const build = (fast: boolean | undefined, modelId: string, providers?: any[]) => {
    const registry = createProviderRegistry(providers ?? [
      { providerId: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', apiKey: 'tok', accountId: 'acct', protocol: 'openai-responses', fastTiers: { 'gpt-6-luna': '1.5x speed' } },
      { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-user' },
    ]);
    const brain = createMultiBrain({ llm: {}, assets: {} } as any, registry);
    const r = registry.resolve(modelId)!;
    return brain.llm.buildProviderPayload({ model: r.model, apiModelId: r.apiModelId, messages: [{ role: 'user', content: 'hi' }], thinkingLevel: 'low', fast });
  };

  it('开了 + Codex 目录有 Fast → priority', async () => {
    expect((await build(true, 'codex/gpt-6-luna')).service_tier).toBe('priority');
  });

  it('别的进程换号登录:Fast 目录跟着换成新账号那份,不拿旧账号的目录给新账号发 priority', async () => {
    const registry = createProviderRegistry([
      { providerId: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', apiKey: 'tok-a', accountId: 'acct-a', protocol: 'openai-responses', oauth: true, fastTiers: { 'gpt-6-luna': '1.5x speed' } },
    ]);
    const brain = createMultiBrain({ llm: {}, assets: {} } as any, registry);
    const payloadFor = async () => {
      const r = (await brain.llm.resolveModelAndKey('codex/gpt-6-luna'))!;
      return brain.llm.buildProviderPayload({ model: r.model, apiModelId: r.apiModelId, messages: [{ role: 'user', content: 'hi' }], thinkingLevel: 'low', fast: true });
    };
    vi.mocked(freshOAuthCred).mockResolvedValue({ access_token: 'tok-b', account_id: 'acct-b' } as any); // B 的盘上没有目录
    expect((await payloadFor()).service_tier).toBeUndefined();
    vi.mocked(freshOAuthCred).mockResolvedValue({ access_token: 'tok-c', account_id: 'acct-c', fastTiers: { 'gpt-6-luna': '1.5x speed' } } as any);
    expect((await payloadFor()).service_tier).toBe('priority');
    vi.mocked(freshOAuthCred).mockResolvedValue({ access_token: 'tok-c2', account_id: 'acct-c' } as any); // 同账号续期:目录不动
    expect((await payloadFor()).service_tier).toBe('priority');
  });

  it('没开、目录里没有这个模型、或 provider 没声明这个模型 → 不发', async () => {
    expect((await build(false, 'codex/gpt-6-luna')).service_tier).toBeUndefined();
    expect((await build(undefined, 'codex/gpt-6-luna')).service_tier).toBeUndefined();
    expect((await build(true, 'codex/gpt-5.5')).service_tier).toBeUndefined();
    expect((await build(true, 'openai/gpt-6-luna')).service_tier).toBeUndefined(); // 官方 host 但 modelIds 没列 → 没有 fastTiers
  });
});

describe('Fast 档:官方 OpenAI / Anthropic API(BYOK)', () => {
  const providers = [
    { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk', modelIds: ['gpt-6-luna', 'gpt-5.5', 'gpt-5-nano', 'gpt-6-sol-2026-09-01', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra', 'gpt-6.3-sol'] },
    { providerId: 'gw', baseUrl: 'https://api.openai.com.evil.tld/v1', apiKey: 'sk', modelIds: ['gpt-6-luna'] },
    { providerId: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk', protocol: 'anthropic-messages', modelIds: ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'] },
  ];
  const registry = createProviderRegistry(providers as any);
  const build = (modelId: string, fast: boolean | 'ultra' = true) => {
    const brain = createMultiBrain({ llm: {}, assets: {} } as any, registry);
    const r = registry.resolve(modelId)!;
    return brain.llm.buildProviderPayload({ model: r.model, apiModelId: r.apiModelId, messages: [{ role: 'user', content: 'hi' }], thinkingLevel: 'low', fast });
  };

  it('模型表按官方价目给单价倍数;仿冒 host、价表外的模型、研究预览的 Opus 都没有', () => {
    const tiers = Object.fromEntries(registry.list().map((p) => [p.providerId, p.fastTiers]));
    expect(tiers.openai).toEqual({ 'gpt-6-luna': '2x price', 'gpt-5.5': '2.5x price', 'gpt-6-sol-2026-09-01': '2x price', 'gpt-6.1-sol': '2x price', 'gpt-6.2-sol': '2x price', 'gpt-6.2-astra': '2x price', 'gpt-6.3-astra': '2x price' });
    expect(registry.list().find((p) => p.providerId === 'openai')!.ultrafastTiers).toEqual({ 'gpt-6.1-sol': '6x price', 'gpt-6.2-sol': '6x price', 'gpt-6.2-astra': '6x price' });
    expect(registry.list().find((p) => p.providerId === 'anthropic')!.ultrafastTiers).toBeUndefined();
    expect(tiers.gw).toBeUndefined();
    expect(tiers.anthropic).toEqual({ 'claude-opus-5-5': '2x price' });
  });

  it('OpenAI 发 service_tier "fast";Anthropic 发 speed "fast";不支持的模型 / 没开都不发', async () => {
    expect((await build('openai/gpt-6-luna')).service_tier).toBe('fast');
    expect((await build('openai/gpt-5-nano')).service_tier).toBeUndefined();
    expect((await build('gw/gpt-6-luna')).service_tier).toBeUndefined();
    expect((await build('openai/gpt-6-luna', false)).service_tier).toBeUndefined();
    const opus = await build('anthropic/claude-opus-5-5');
    expect(opus.speed).toBe('fast');
    expect(opus.service_tier).toBeUndefined();
    expect(openaiToAnthropicBody(opus).speed).toBe('fast');
    expect((await build('anthropic/claude-opus-5')).speed).toBeUndefined();
    expect((await build('anthropic/claude-sonnet-5-5')).speed).toBeUndefined();
    expect(openaiToAnthropicBody(await build('anthropic/claude-opus-5-5', false)).speed).toBeUndefined();
  });

  it('极速档:有极速档的模型发 ultrafast 并改道 Responses;没有的按 Fast;Anthropic 按 Fast', async () => {
    const sol = await build('openai/gpt-6.1-sol', 'ultra');
    expect(sol.service_tier).toBe('ultrafast');
    expect(sol.__tangu_protocol).toBe('openai-responses');
    expect((await build('openai/gpt-6-luna', 'ultra')).service_tier).toBe('fast');
    expect((await build('openai/gpt-6.1-sol', true)).service_tier).toBe('fast');
    expect((await build('anthropic/claude-opus-5-5', 'ultra')).speed).toBe('fast');
  });

  it('降档顺序:极速 → 快速 → 标准;Anthropic fast → 标准', () => {
    const p: any = { service_tier: 'ultrafast' };
    expect(downgradeSpeedTier(p)).toBe(true); expect(p.service_tier).toBe('fast');
    expect(downgradeSpeedTier(p)).toBe(true); expect(p.service_tier).toBeUndefined();
    expect(downgradeSpeedTier(p)).toBe(false);
    const a: any = { speed: 'fast' };
    expect(downgradeSpeedTier(a)).toBe(true); expect(a.speed).toBeUndefined();
  });

  describe('快档被限流(429)就降一档重发', () => {
    const err = (status: number, message: string) => new Response(JSON.stringify({ error: { type: 'rate_limit_error', message } }), { status, headers: { 'content-type': 'application/json' } });
    const sse = () => new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const send = async (modelId: string) => {
      const brain = createMultiBrain({ llm: {}, assets: {} } as any, registry);
      const r = registry.resolve(modelId)!;
      const payload = await brain.llm.buildProviderPayload({ model: r.model, apiModelId: r.apiModelId, messages: [{ role: 'user', content: 'hi' }], thinkingLevel: 'off', fast: true });
      return brain.llm.streamProviderCompletion({ apiKey: r.apiKey, baseUrl: r.baseUrl, payload, provider: 'x', onToken() {} } as any);
    };
    const bodies = (f: any) => f.mock.calls.map((c: any[]) => JSON.parse(c[1].body));
    afterEach(() => vi.unstubAllGlobals());

    it('OpenAI fast 429 → 去掉 service_tier 再发一次', async () => {
      const f = vi.fn().mockResolvedValueOnce(err(429, 'Rate limit reached for fast tier')).mockResolvedValueOnce(sse());
      vi.stubGlobal('fetch', f);
      expect((await send('openai/gpt-6-luna')).content).toBe('ok');
      expect(bodies(f).map((b: any) => b.service_tier)).toEqual(['fast', undefined]);
    });

    it('Anthropic fast 429 → 去掉 speed 再发一次', async () => {
      const f = vi.fn().mockResolvedValueOnce(err(429, 'exceed your rate limit of 0 fast mode input tokens per minute')).mockResolvedValueOnce(err(400, 'stop here'));
      vi.stubGlobal('fetch', f);
      await expect(send('anthropic/claude-opus-5-5')).rejects.toThrow('stop here');
      expect(bodies(f).map((b: any) => b.speed)).toEqual(['fast', undefined]);
    });

    it('429 带 Retry-After:那是快档自己的容量,降到标准档当场重发,不按它等', async () => {
      const ra = (sec: string) => new Response(JSON.stringify({ error: { type: 'rate_limit_error', message: 'Rate limit reached for fast tier' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': sec } });
      const f = vi.fn().mockResolvedValueOnce(ra('120')).mockResolvedValueOnce(sse());
      vi.stubGlobal('fetch', f);
      expect((await send('openai/gpt-6-luna')).content).toBe('ok');
      expect(bodies(f).map((b: any) => b.service_tier)).toEqual(['fast', undefined]);
    });

    it('额度用完的 429 不降档(那是账单问题,降了也没用)', async () => {
      const f = vi.fn().mockResolvedValueOnce(err(429, 'You exceeded your current quota'));
      vi.stubGlobal('fetch', f);
      await expect(send('openai/gpt-6-luna')).rejects.toThrow();
      expect(f).toHaveBeenCalledTimes(1);
    });
  });
});

describe('dashScopeDefaultVoice', () => {
  it('qwen3-tts 没传音色兜 Cherry(上游不带音色 400);复刻 / 设计模型不兜', () => {
    expect(dashScopeDefaultVoice('qwen3-tts-flash')).toBe('Cherry')
    expect(dashScopeDefaultVoice('qwen3-tts-vc-2026-01-22')).toBeUndefined()
    expect(dashScopeDefaultVoice('qwen3-tts-vd-2026-01-26')).toBeUndefined()
  })
})
