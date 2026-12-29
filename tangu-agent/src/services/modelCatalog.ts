/**
 * 模型目录(单源):云端托管(按应用过滤)+ 本机直连 / 订阅 provider,合并去重。
 *
 * 原先整段逻辑长在 GET /agent/models 里,TUI 的 /model 另起炉灶只调 listGlobalModels(看不到 `codex/*` 这类
 * 直连 / 订阅模型,也不按应用过滤),通道干脆没有 /model。现在路由、TUI、通道、session_settings 工具共用这里。
 * 路由独有的部分(users/me 探针区分 empty / error、contextWindowCap、modelOverridesWritable)仍留在路由。
 */
import { deps } from '../seams/runtime.js';
import type { VideoModel } from '../contracts/videoTickets.js';
import type { AppProfile } from '../seams/appProfile.js';
import { defaultContextWindowCap, effectiveContextWindowInfo, type CtxWindowSource } from './contextBudget.js';
import { clampThinkingLevel, modelSupportsVision, resolveModelCapability, supportedThinkingLevels, type ModelCapability, type ThinkingLevel } from '../llm/modelCapabilities.js';
import { DIRECT_MARK, PROTOCOL_MARK } from '../llm/openaiCompat.js';

export interface CatalogModel {
  id: string;
  name: string;
  provider: string;
  source: 'forsion' | 'direct';
  modelType: 'llm' | 'image_gen' | 'asr';
  contextWindow: number;
  contextWindowSource: CtxWindowSource;
  maxContextWindow?: number;
  /** 不手动覆盖时的缺省窗口(11-06:1M 级 512k,其余 272k,不超过模型自身)。 */
  defaultContextWindow?: number;
  supportsVision: boolean;
  thinkingLevels?: ThinkingLevel[];
  thinkingAliases?: Partial<Record<ThinkingLevel, ThinkingLevel>>;
  thinkingMode?: 'native' | 'prefix' | 'none';
  thinkingControl?: 'toggle' | 'fixed';
  /** Fast 档说明原文(只有 Codex 订阅目录给);缺席 = 没有 Fast 档。 */
  fastTier?: string;
  groupId?: string | null;
  groupName?: string | null;
  groupSortOrder?: number;
  sortOrder?: number;
  tags?: Array<{ text: string; color: string }>;
  multiplier?: number | null;
}

export interface ModelCatalog {
  models: CatalogModel[];
  directProviders: any[];
  defaultModelId: string | null;
  backgroundModelId: string | null;
  imageModelId: string | null;
  /** 视频模型(云端的 + 自带 Key 的;不进 models:它们不能聊天)。没接视频服务 / 没登录 / 老云端 = 空。 */
  videoModels: Array<{ id: string; name: string; provider: string; own?: boolean }>;
  videoModelId: string | null;
  asrModelId: string | null;
  fileTranscriptionModelId: string | null;
  visionModelId: string | null;
  /** Forsion 云端的实时语音通话模型(不进 models;没有 = 云端没开通话 / 老云端 / 没登录)。 */
  realtimeModel: { id: string; name: string; apiModelId?: string | null; defaultVoice?: string } | null;
  ttsModelId: string | null;
  ttsVoice: string | null;
  /** Forsion 云端的机器翻译模型(不进 models:它们不能聊天;客户端的「翻译」模型槽列它们)。老云端 / 没登录 = 空。 */
  translateModels: Array<{ id: string; name: string; provider?: string; apiModelId?: string | null }>;
  /** Forsion 云端的朗读模型(不进 models;桌面「语音朗读」的模型框列它们)。老云端 / 没登录 = 空。 */
  ttsModels: Array<{ id: string; name: string; apiModelId?: string | null }>;
  /** Forsion 云端的补全(FIM)模型(客户端「补全」模型槽列它们;只做补全的不进 models)。老云端 / 没登录 = 空。 */
  fimModels: Array<{ id: string; name: string; provider?: string; apiModelId?: string | null }>;
  /** 云端托管面:ok / error(拉取抛错)。「可达但为空」的判定要 users/me 探针,由路由补。 */
  forsion: { status: 'ok' | 'empty' | 'error'; detail: string | null };
}

/**
 * 托管模型的 supportsVision 标注 → 传给黑名单表的 override。**只有显式 false 算标注**:
 * `supports_vision` 列默认 TRUE,拿 TRUE 当「admin 说了能看」会把硬编码黑名单整片架空。
 * 与真正决定要不要走辅助识图的 mainModelSupportsVision(visionService)同一口径。
 */
export const visionOverrideOf = (v: unknown): false | undefined => (v === false ? false : undefined);

// ⚠️ baseUrl 必须带上:能力表大半规则按 host 键(xai/dashscope/moonshot…),丢了它会退到
// provider/model 兜底,标灰方向两头都能错(评审实证:grok off 不该亮/qwen off 不该灰)。
export function thinkingCatalog(cap: ModelCapability): Pick<CatalogModel, 'thinkingLevels' | 'thinkingAliases' | 'thinkingControl'> {
  const thinkingLevels = supportedThinkingLevels(cap);
  // A prefix uses different prompts even when the capability table only stores booleans.
  // Plugins own their semantics. Never infer equivalence from their transport format.
  if (cap.format === 'prefix' || cap.rule === 'plugin') return { thinkingLevels };
  if (cap.format === 'none') return { thinkingLevels, thinkingControl: 'fixed' };
  const aliases: Partial<Record<ThinkingLevel, ThinkingLevel>> = {};
  const groups = new Map<unknown, ThinkingLevel[]>();
  for (const level of thinkingLevels) {
    const key = cap.levels[level];
    const group = groups.get(key) ?? [];
    group.push(level);
    groups.set(key, group);
  }
  if (groups.size <= 1) return { thinkingLevels, thinkingControl: 'fixed' };
  const toggle = groups.size === 2 && groups.has(true) && groups.has(false);
  for (const [wire, group] of groups) {
    // Some protocols spell "disabled" as minimal. Keep Off for that group.
    const canonical = group.includes('off') ? 'off' : toggle ? 'medium' : group.find(l => l === wire) ?? group[0];
    for (const level of group) if (level !== canonical) aliases[level] = canonical;
  }
  return { thinkingLevels, ...(Object.keys(aliases).length ? { thinkingAliases: aliases } : {}),
    ...(toggle ? { thinkingControl: 'toggle' as const } : {}) };
}

const thinkingFields = (provider: string | undefined, modelId: string, baseUrl?: string, hosted?: boolean) =>
  thinkingCatalog(resolveModelCapability({ provider, modelId, baseUrl, hosted }));

/** Transport-neutral options only. Never copy arbitrary remote model keys. */
export function hostedOptions(m: any) {
  const o = m.thinkingOptions;
  if (!Array.isArray(o?.thinkingLevels) || !o.thinkingLevels.length) {
    return thinkingFields(m.provider, m.apiModelId || m.id, m.defaultBaseUrl ?? m.default_base_url, true);
  }
  return { thinkingLevels: o.thinkingLevels, thinkingAliases: o.thinkingAliases,
    thinkingControl: o.thinkingControl, thinkingMode: o.thinkingMode };
}

export const isUsableVideoModel = (m: VideoModel): boolean => !m.priced || m.priced.length > 0;

/** 列出 profile 可用的全部模型(字段口径见 routes/models.ts 头注)。云端出错不抛,记进 forsion.status。 */
export async function listModelCatalog(profile: AppProfile, { includeVideo = true } = {}): Promise<ModelCatalog> {
  const models: CatalogModel[] = [];
  let forsion: ModelCatalog['forsion'] = { status: 'ok', detail: null };
  let cloud: any[] = [];
  let defaultModelId: string | null = null;
  let backgroundModelId: string | null = null;
  let imageModelId: string | null = null;
  let asrModelId: string | null = null;
  let fileTranscriptionModelId: string | null = null;
  let visionModelId: string | null = null;
  let realtimeModel: ModelCatalog['realtimeModel'] = null;
  let translateModels: ModelCatalog['translateModels'] = [];
  let ttsModels: ModelCatalog['ttsModels'] = [];
  let ttsModelId: string | null = null;
  let ttsVoice: string | null = null;
  let fimModels: ModelCatalog['fimModels'] = [];
  const videos = includeVideo ? deps().brain.videos?.models(AbortSignal.timeout(8_000)).catch(() => null) : null;
  try {
    // 优先按应用过滤(admin 的 project_model_configs);brain 未实现该可选方法 → 回退全局列表。
    const listForProject = deps().brain.models.listModelsForProject;
    if (listForProject) {
      const r = await listForProject(profile.appId);
      // A failed catalog read is not an empty catalog, even if the account probe succeeds.
      if (r?.reachable === false) forsion = { status: 'error', detail: 'Cloud model catalog unavailable' };
      cloud = r?.models || [];
      defaultModelId = r?.defaultModelId ?? null;
      backgroundModelId = r?.backgroundModelId ?? null;
      imageModelId = r?.imageModelId ?? null;
      asrModelId = r?.asrModelId ?? null;
      fileTranscriptionModelId = r?.fileTranscriptionModelId ?? null;
      visionModelId = r?.visionModelId ?? null;
      realtimeModel = r?.realtimeModel ?? null;
      translateModels = r?.translateModels ?? [];
      ttsModels = r?.ttsModels ?? [];
      ttsModelId = r?.ttsModelId ?? null;
      ttsVoice = r?.ttsVoice ?? null;
      fimModels = r?.fimModels ?? [];
    } else {
      cloud = (await deps().brain.models.listGlobalModels()) || [];
    }
  } catch (e: any) {
    forsion = { status: 'error', detail: e?.message || String(e) };
    cloud = [];
  }
  for (const m of cloud) {
    if (!m?.id) continue;
    // 只做补全的模型(modelType 'fim')不能聊天:就算老 / 新云端把它混进了 models,也别让下面的兜底把它当 llm 放进聊天菜单。
    if (m.modelType === 'fim' || m.modelType === 'video_gen') continue;
    // 已知类型(生图/语音识别)透传,未知归 llm。旧版只透传 image_gen,把 asr 静默拍成 llm。
    const mType = m.modelType === 'image_gen' || m.modelType === 'asr' ? m.modelType : 'llm';
    const win = effectiveContextWindowInfo(m.id, m);
    // 思考档能力表按上游模型名匹配(目录导入的 id 是 pr-<hash>);与 agentLoop 里 clamp 用的 `apiModelId || modelId` 同口径。
    models.push({ id: m.id, name: m.name || m.id, provider: m.provider || 'forsion', source: 'forsion', modelType: mType, groupId: m.groupId, groupName: m.groupName, groupSortOrder: m.groupSortOrder, sortOrder: m.sortOrder, tags: m.tags, multiplier: m.multiplier, contextWindow: win.tokens, contextWindowSource: win.source, maxContextWindow: win.max, defaultContextWindow: Math.min(win.max, defaultContextWindowCap(win.max)), supportsVision: modelSupportsVision(m.id, visionOverrideOf(m.supportsVision)), ...(mType === 'llm' ? hostedOptions(m) : {}) });
  }

  // 直连模型暴露为 `<providerId>/<模型>`:裸模型名与云端托管同名时曾被下方去重吞掉 —— 前缀化后永不相撞;
  // 旧会话存的裸 id 仍由 registry 形式 2(modelIds 精确命中)照常解析。name 保留裸名供展示。
  const directProviders = deps().brain.models.listDirectProviders?.() ?? [];
  for (const p of directProviders) {
    const noVision = new Set(p.noVisionModelIds ?? []);
    for (const mid of p.modelIds ?? []) {
      const id = `${p.providerId}/${mid}`;
      const win = effectiveContextWindowInfo(id);
      const cap = resolveModelCapability({ provider: p.providerId, modelId: mid, baseUrl: p.baseUrl, protocol: p.protocol });
      models.push({ id, name: mid, provider: p.providerId, source: 'direct', modelType: 'llm', contextWindow: win.tokens, contextWindowSource: win.source, maxContextWindow: win.max, defaultContextWindow: Math.min(win.max, defaultContextWindowCap(win.max)), supportsVision: modelSupportsVision(mid, noVision.has(mid) ? false : undefined), ...thinkingCatalog(cap), ...(cap.format === 'prefix' ? { thinkingMode: 'prefix' as const } : {}), ...(p.fastTiers?.[mid] ? { fastTier: p.fastTiers[mid] } : {}), ...(p.ultrafastTiers?.[mid] ? { ultrafastTier: p.ultrafastTiers[mid] } : {}) });
    }
    for (const mid of p.imageModelIds ?? []) {
      models.push({ id: `${p.providerId}/${mid}`, name: mid, provider: p.providerId, source: 'direct', modelType: 'image_gen', contextWindow: 0, contextWindowSource: 'default', supportsVision: false });
    }
  }

  for (const m of await deps().brain.models.listPluginModels?.() ?? []) {
    const win = effectiveContextWindowInfo(m.id, m);
    models.push({ id: m.id, name: m.name, provider: m.provider, source: 'direct', modelType: 'llm',
      contextWindow: win.tokens, contextWindowSource: win.source, maxContextWindow: win.max, defaultContextWindow: Math.min(win.max, defaultContextWindowCap(win.max)),
      supportsVision: m.supportsVision === true,
      thinkingLevels: m.pluginThinkingLevels ?? thinkingFields(m.provider, m.apiModelId || m.id).thinkingLevels,
    });
  }

  const video = await videos;
  // 没定价的拍不了,不列出来让人选
  const videoModels = (video?.models ?? []).filter(isUsableVideoModel).map((m) => ({ id: m.id, name: m.name, provider: m.provider, ...(m.priced ? {} : { own: true }) }));

  // 选择器按 id 选用 → 按 id 去重兜底(direct 已前缀化,正常不会撞)。
  const seen = new Set<string>();
  const unique = models.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  return {
    models: unique,
    directProviders,
    defaultModelId: defaultModelId || profile.defaultModelId || null,
    backgroundModelId,
    imageModelId,
    videoModels,
    videoModelId: video?.defaultModelId ?? null,
    asrModelId,
    fileTranscriptionModelId,
    visionModelId,
    realtimeModel,
    translateModels,
    ttsModels,
    ttsModelId,
    ttsVoice,
    fimModels,
    forsion,
  };
}

/** 能拿来聊天的模型(排除生图 / 语音识别)。命令面的 /model 列表只列这些。 */
export const chatModels = (models: CatalogModel[]): CatalogModel[] => models.filter((m) => m.modelType === 'llm');

export type ModelMatch =
  | { kind: 'hit'; model: CatalogModel }
  | { kind: 'ambiguous'; candidates: CatalogModel[] }
  | { kind: 'none' };

const norm = (s: string): string => s.toLowerCase().replace(/[\s_]+/g, '-');

/**
 * 用户 / 模型随手写的模型名 → 目录里的一条。依次:原样 id 精确(区分大小写,含 `<provider>:<model>` 写法)→
 * 归一后 id 精确 → name 精确 → 唯一子串命中(id 或 name)。归一后 id / name 精确或子串命中多条 → ambiguous
 * (调用方列候选,绝不猜);零命中 → none。
 * 只有**原样** id 唯一(目录按原始 id 去重):归一(小写、空格 / 下划线折成连字符)之后云端的 `Qwen/Qwen3-235B` 与直连的
 * `qwen/qwen3-235b` 是同一个串,旧口径 find 取目录第一项 = 静默切到另一家(09-25 #6)。name 同理不唯一:两个直连 provider
 * 都叫「gpt-5」时 /model 与 update_session_settings 会静默切 provider(Codex 09-25 P2)。
 * 归一让「opus 5.5」「claude_opus」都能命中。
 */
export function resolveModelQuery(query: string, models: CatalogModel[]): ModelMatch {
  const trimmed = String(query || '').trim();
  if (!trimmed) return { kind: 'none' };
  // `vendor:model` 当 `vendor/model` 再试一次;原样那次在前 —— ollama 的 `qwen3.5:4b` 本身就是 id,不能被改写吞掉。
  const variants = (q: string): string[] => [...new Set([q, q.replace(/^([\w.-]+):(?!\/)/, '$1/')])];
  for (const q of variants(trimmed)) {
    const exact = models.find((m) => m.id === q);
    if (exact) return { kind: 'hit', model: exact };
  }
  const qs = variants(norm(trimmed));
  for (const q of qs) {
    const byId = models.filter((m) => norm(m.id) === q);
    if (byId.length === 1) return { kind: 'hit', model: byId[0] };
    if (byId.length > 1) return { kind: 'ambiguous', candidates: byId };
  }
  for (const q of qs) {
    const byName = models.filter((m) => norm(m.name) === q);
    if (byName.length === 1) return { kind: 'hit', model: byName[0] };
    if (byName.length > 1) return { kind: 'ambiguous', candidates: byName };
  }
  const q = qs[qs.length - 1];
  const partial = models.filter((m) => norm(m.id).includes(q) || norm(m.name).includes(q));
  if (partial.length === 1) return { kind: 'hit', model: partial[0] };
  if (partial.length > 1) return { kind: 'ambiguous', candidates: partial };
  return { kind: 'none' };
}

/**
 * 目录里的 thinkingLevels(该模型真支持的档)→ 请求档实际会落到哪一档。复用能力表的 clampThinkingLevel
 * (先往下、再往上、都没有落 off),命令面据此如实说「你要 max,这个模型按 high 跑」。
 * 目录没给档位表(生图 / 老后端)→ 原样返回,不瞎猜。
 */
export function effectiveThinkingOn(level: ThinkingLevel, supported: ThinkingLevel[] | undefined): ThinkingLevel {
  if (!supported?.length) return level;
  const levels = Object.fromEntries(supported.map((l) => [l, 1])) as unknown as ModelCapability['levels'];
  return clampThinkingLevel({ levels } as ModelCapability, level);
}

/**
 * 请求档在这个已解析的模型上实际按哪一档发(和 payload 构建同一张能力表)。undefined = 档位固定,没有可说的。
 * 托管模型的 baseUrl 是网关占位,匹配不到 host 规则;真实思考在服务端按 vendor 的 defaultBaseUrl 应用,优先用它。
 * protocol 必须带上:anthropic-messages 直连的 legacy claude 少了它会报 off 生效,实际却发了预算。
 */
export function wireThinkingLevel(level: ThinkingLevel, model: any, at: { baseUrl?: string; modelId: string }): ThinkingLevel | undefined {
  const hosted = !model?.[DIRECT_MARK];
  const o = hosted && model?.thinkingOptions;
  if (o?.thinkingControl === 'fixed') return undefined;
  if (o?.thinkingLevels?.length) { const mapped = effectiveThinkingOn(level, o.thinkingLevels); return o.thinkingAliases?.[mapped] ?? mapped; }
  return clampThinkingLevel(resolveModelCapability({
    thinkingLevels: model?.pluginThinkingLevels, hosted, baseUrl: model?.defaultBaseUrl || at.baseUrl, provider: model?.provider, modelId: at.modelId,
    protocol: typeof model?.[PROTOCOL_MARK] === 'string' ? model[PROTOCOL_MARK] : undefined,
  }), level);
}
