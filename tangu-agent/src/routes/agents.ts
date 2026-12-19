import { protectedPersona } from '../contracts/personaMigration.js';
import { pluginSourceTag } from '../contracts/modeProvenance.js';
import { query } from '../core/db.js';
import { PLUGIN_SOURCE } from '../contracts/entryMark.js';
import { parsePluginMode } from '../core/modeTable.js';
import { consumeCandidates, readCandidates } from '../services/memoryCandidates.js';
import { forgetPluginSourceEntries, pluginSourceCounts } from '../services/agentMemoryLayers.js';
import { personaPlan, confirmPersonas } from '../agents/personaMigration.js';
import { collectAgentHealth } from '../agents/agentHealth.js';
import { suggestAgentName } from '../contracts/agentNames.js';
/**
 * Normal Agent CRUD。handler 自带 authMiddleware。
 *   GET    /agent/agents                列出全部 agent 定义
 *   POST   /agent/agents { name | nameZh | nameEn, systemPrompt, ... }   新建（slug 显式给或由英文名推;只有中文名 → 400）
 *   PATCH  /agent/agents/:slug          更新(只改提交了的字段;按 slug 串行化、被并发删掉 → 404)
 *   DELETE /agent/agents/:slug          删除
 *
 * 存储按 profile 分流：本地（hostExec=true）= 进程级 ~/.tangu/agents 文件夹（agentRegistry）；
 * 云端多租户（hostExec=false 且注入了 brain.agentFiles）= per-user tangu_agent_files（cloudAgentStore，
 * 定义 CRUD / 头像 / meta 已云端化，web 新会话选 agent 靠它）。memory/log/library/user-profile 仍是
 * 本地文件特性（云端等价物是 brain.memory 另一套语义），云端继续 404。
 */
import { Router } from 'express';
import { authMiddleware, AuthRequest } from '../core/http.js';
import { deps } from '../seams/runtime.js';
import { listAgents, getAgent, saveAgent, patchAgent, AgentNotFoundError, AgentExistsError, type AgentPatch, saveAgentAvatar, readAgentAvatar, deleteAgentAvatar, readAgentsMeta, writeAgentsMeta, restoreBuiltinDefaultOnce, resolveMemorySlug, listLibraryFiles, readLibraryFile, writeLibraryFile, deleteLibraryFile, MUSE_AGENT_SLUG, slugFromNames, isValidSlug, AGENT_MAX_ITERATIONS_MIN, agentUndeletableReason, listStandIns, getBuiltinUpdate, resolveBuiltinUpdate, BuiltinUpdateStaleError } from '../agents/agentRegistry.js';
import {
  cloudAgentsEnabled, cloudListAgents, cloudGetAgent, cloudSaveAgent, cloudPatchAgent, cloudDeleteAgent,
  cloudSaveAgentAvatar, cloudReadAgentAvatar, cloudDeleteAgentAvatar, cloudReadAgentsMeta, cloudWriteAgentsMeta,
  cloudReadMemory, cloudWriteMemory, cloudMutateMemory, cloudLogDates, cloudReadLog, cloudReadHarness,
} from '../agents/cloudAgentStore.js';
import path from 'node:path';
import { agentsDir, ensureHumanFolder, readUserMd } from '../core/tanguHome.js';
import { mirrorLegacyHuman } from '../agents/humanFolder.js';
import { readHuman, writeHuman } from '../agents/humanStore.js';
import { listLoadoutTools } from '../tools/toolRegistry.js';
import { createMemoryRepository, MemoryRepositoryError } from '../services/memoryRepository.js';
import { createLocalMemoryStore } from '../adapters/standalone/localMemoryBrain.js';
import { scheduleAgentFilesSync } from '../services/agentFileSync.js';
import { agentUninstallPreview, uninstallAgent } from '../services/agentUninstall.js';
import { trashDir } from '../services/trash.js';
import { AGENT_SYNC_SEALED, agentSyncPermission, agentSyncScope, setAgentSyncPermission } from '../services/cloudSyncAccount.js';
import { loadHarness, readJournal, applyHarnessEdit, peekHarnessCandidates, resolveHarnessCandidate, candidateNeedsUser, candidateAdoptable, HarnessConflict, HarnessCandidateError } from '../agents/harnessStore.js';
import { renameAgent, AgentRenameError } from '../agents/agentRename.js';
import { deviceTagContext, factWithScope } from '../services/deviceTagContext.js';
import type { DeviceTagContext } from '../contracts/deviceTags.js';
import { parseRemoteOrigin, clampApprovalMode, remoteApprovalCap, remoteRole, type CapMode } from '../services/remoteOrigin.js';
import { noteUserDocumentEdit, noteUserEntryEdit, noteUserRestore } from '../services/memoryTelemetry.js';
import { channelHub } from '../channels/hub.js';

const router = Router();

/** 本地闸门：非 host-exec profile（云端）拒绝。定义 CRUD/头像/meta 在各 handler 里先走
 *  cloudAgentsEnabled() 云端分支,到这说明是旧云端(未注入 agentFiles)或本地深特性 → 404。 */
function ensureLocal(res: any): boolean {
  if (!deps().profile.capabilities.hostExec) {
    res.status(404).json({ detail: 'Normal Agents 仅在本地（桌面/TUI）可用' });
    return false;
  }
  return true;
}

/**
 * `GET /agent/agents` 对远程来源(unitWeb 盖了 x-forsion-remote:手机 / 设备页)的投影(P1 · M1A,K10b openIssues)。
 * 远端要这份名册做的事:聊天面选 Agent、盖身份(slug / name / description / avatar / model / thinkingLevel / createdBy / apps …)、
 * 输入区审批药丸的缺省档(Composer2:会话没设档时显示 Agent 定义的档)、私聊入口(libraryDir 在场 = 本机 Agent,可开私聊)。
 * 不回:systemPrompt(developer_instructions)与 soul(SOUL.md)—— 远端的读者只有 Agent 编辑器,而改 Agent 远端本就 deny-remote;
 * systemPrompt 置空串(类型是必填 string,渲染层有 .trim() 读者)、soul 省略。
 * approvalMode 按远程上限钳后回(C3:远程 run 真正生效的就是钳后的档 —— 回原值会让手机上的药丸显示「完全通行」而实际是「自动编辑」);
 * 未设('')原样。remote:true 与 GET /agent/special/config 的投影同一口径。
 * ⚠️ 新增 / 放回字段先找到远端真用它的调用点,再改 test/remoteProjectionRoutes.test.ts 的断言。
 */
function remoteAgentView<T extends { systemPrompt?: string; soul?: string; approvalMode?: string }>(a: T, cap: ReturnType<typeof remoteApprovalCap>) {
  const { soul: _soul, systemPrompt: _sp, ...rest } = a;
  return { ...rest, systemPrompt: '', ...(a.approvalMode ? { approvalMode: clampApprovalMode(a.approvalMode, cap) } : {}) };
}

/** 委托管理员(remoteRole):管 Agent 的人要看到并编辑人设,所以 systemPrompt / soul 原样回;审批档仍按远程上限钳后回(与它能写的一致)。 */
function delegatedAgentView<T extends { approvalMode?: string }>(a: T, cap: CapMode) {
  return { ...a, ...(a.approvalMode ? { approvalMode: clampApprovalMode(a.approvalMode, cap) } : {}) };
}

/** 远端写 Agent 定义(POST / PATCH;今天只有委托管理员档够得着,unitWeb 对其余远端来路整条拒)不收的字段:
 *  cloudSync / shareDefaultMemory —— 同步与共享记忆;activityAccess —— 电脑历史;standIn* —— 通道分身(本机才有)。存值照留。 */
const REMOTE_AGENT_WRITE_STRIPPED = ['cloudSync', 'shareDefaultMemory', 'activityAccess', 'standInOff', 'standInLibrary', 'standInAgentMd', 'engine'] as const;
/** 「由谁来跑」只收本机设置页的:它决定这个 Agent 之后的每一轮交给哪个本机程序跑(那边的工具不经 Forsion 的路径策略),
 *  远端(上面那张表)和云端名册(没有本机引擎)都不收,存值照留。manage_agent 不经这里,它自己的入参里没有这一项。 */
const engineFieldsOf = (b: Record<string, any>, local: boolean): { engine?: string; engineModel?: string } => ({
  ...(local && b.engine != null ? { engine: String(b.engine) } : {}),
  ...(b.engineModel != null ? { engineModel: String(b.engineModel) } : {}),
});
const THREE_MODES = new Set(['readonly', 'auto-edit', 'full-auto']);

/**
 * 远端写 Agent 定义时的审批档(照远端上限钳,不新增放宽的能力):
 *   · 只收三档之一,'custom' 与其它值一律不收(存值照留);
 *   · 存值是 custom → 永不改写(custom 的规则是本机写死的约束);
 *   · 提交的值等于「存值按上限钳后」(远端名册里看到的就是它,整表回存时会原样带回)→ 不动存值,免得悄悄把本机设的更宽档压下来;
 *   · 其余 → 钳到上限后写。新建(stored 为 undefined)同样钳到上限。
 * 返回 undefined = 这次不改审批档。
 */
export function remoteAgentApprovalMode(want: unknown, stored: string | undefined, cap: CapMode): CapMode | undefined {
  // 新建:没给 / 给了不收的值 → 落上限本身(留空 = 跟随会话,本机会话的缺省档可能比上限宽)
  if (stored === undefined && (typeof want !== 'string' || !THREE_MODES.has(want))) return cap;
  if (typeof want !== 'string' || !THREE_MODES.has(want)) return undefined;
  if (stored === 'custom') return undefined;
  if (stored && THREE_MODES.has(stored) && clampApprovalMode(stored, cap) === want) return undefined;
  return clampApprovalMode(want, cap) as CapMode;
}

/** 剥掉远端不收的字段;审批档只在新建时就地定(PATCH 的审批档在 patchAgent 的锁内按现读的存值定,见 PATCH 路由)。 */
function remoteAgentBody(b: Record<string, any>, create: boolean): Record<string, any> {
  const out: Record<string, any> = { ...b };
  for (const k of REMOTE_AGENT_WRITE_STRIPPED) delete out[k];
  delete out.approvalMode;
  if (create) out.approvalMode = remoteAgentApprovalMode(b.approvalMode, undefined, remoteApprovalCap());
  return out;
}

/** Agents 同步封着(AGENT_SYNC_SEALED,11-27 智库同步统一方案第 0 步):本机保存 Agent 时 cloudSync 一律不收 ——
 *  不写授权、不往 config.toml 写 cloud_sync(它还挡着改名),也不因为没登录回 400。回包里的 cloudSync 照实读存着的授权。 */
function sealedLocalBody(b: Record<string, any>, cloud: boolean): Record<string, any> {
  if (cloud || !AGENT_SYNC_SEALED || !('cloudSync' in b)) return b;
  const { cloudSync: _ignored, ...rest } = b;
  return rest;
}

router.get('/agent/persona-migration', authMiddleware, async (req: AuthRequest, res) => {
  if (parseRemoteOrigin(req.headers) || cloudAgentsEnabled()) return res.json({ plan: null });
  if (!ensureLocal(res)) return;
  try { return res.set('Cache-Control', 'no-store').json({ plan: await personaPlan({ preview: true }) }); }
  catch { return res.status(409).json({ detail: 'Could not read local agents' }); }
});

// 本机 Agent 健康检测(只读,形状见 contracts/agentHealth.ts):桌面宿主转给 Forsion Extend 上报。云端 / 远程调用没有本机目录。
router.get('/agent/agent-health', authMiddleware, async (req: AuthRequest, res) => {
  if (parseRemoteOrigin(req.headers) || cloudAgentsEnabled()) return res.json({ report: null });
  if (!ensureLocal(res)) return;
  try { return res.set('Cache-Control', 'no-store').json({ report: await collectAgentHealth() }); }
  catch { return res.status(500).json({ detail: 'Could not check local agents' }); }
});

router.post('/agent/persona-migration', authMiddleware, async (req: AuthRequest, res) => {
  if (parseRemoteOrigin(req.headers) || cloudAgentsEnabled()) return res.sendStatus(403);
  if (!ensureLocal(res)) return;
  try {
    const moved = await confirmPersonas(req.body?.token, req.body?.choices);
    return res.json({ ok: true, moved });
  } catch { return res.status(409).json({ detail: 'Migration pending. Check the agents and retry.' }); }
});

router.get('/agent/agents', authMiddleware, async (req: AuthRequest, res) => {
  try {
    if (cloudAgentsEnabled()) return void res.json({ agents: await cloudListAgents(req.user!.userId) });
    if (!ensureLocal(res)) return;
    const scope = agentSyncScope(deps().brain.agentFiles, req.user!.userId);
    const agents = (await listAgents()).map((a) => ({ ...a, cloudSync: agentSyncPermission(a.slug, scope).enabled }));
    // 头在就按远程(值不在契约内也算 —— 同 parseRemoteOrigin 的 fail-closed:标记只会收紧)
    if (parseRemoteOrigin(req.headers)) {
      const cap = remoteApprovalCap();
      const delegated = remoteRole(req.headers) === 'delegated-admin';
      // approvalCap:委托管理员的编辑器据它收起超过上限的审批档(写也按它钳,见 remoteAgentApprovalMode)。别的来路回包不变。
      return void res.json({ agents: agents.map((a) => (delegated ? delegatedAgentView(a, cap) : remoteAgentView(a, cap))), remote: true, ...(delegated ? { approvalCap: cap } : {}) });
    }
    res.json({ agents });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list agents failed' });
  }
});

/** 分身(11-09):挂在这个本体下的分身(名册嵌套行、配置页「分身」一节)。/agent/agents 不列它们 —— 选择器 / 缺省 Agent 都不该看见。
 *  memoryEntries = 分身自己记了几条(界面上「N 条自己的记忆」)。本机才有(分身只留本机)。 */
/** 分身清单(11-09,agents/standIn.ts):本体页「分身」一段与名册里挂在本体下的那几行。分身不进 /agent/agents。
 *  不带 slug = 本机全部分身(名册一次取完);带 slug = 只要这个本体的。 */
async function standInRows(bodySlug?: string) {
  return (await listStandIns(bodySlug)).map((a) => {
    let memoryEntries = 0;
    try { memoryEntries = createMemoryRepository(path.join(agentsDir(), a.slug)).snapshot().entries.length; } catch { /* 还没有记忆 */ }
    return { slug: a.slug, name: a.name, nameZh: a.nameZh, nameEn: a.nameEn, standInOf: a.standInOf, standInChannel: a.standInChannel ?? null, standInPeer: a.standInPeer ?? null,
      channelName: a.standInChannel ? channelHub.channelName(a.standInChannel) : null, createdAt: a.createdAt, memoryEntries };
  });
}
const sendStandIns = async (res: any, bodySlug?: string): Promise<void> => {
  if (cloudAgentsEnabled()) return void res.json({ standIns: [] });
  if (!ensureLocal(res)) return;
  try { res.json({ standIns: await standInRows(bodySlug) }); }
  catch (e: any) { res.status(500).json({ detail: e?.message || 'list stand-ins failed' }); }
};
router.get('/agent/stand-ins', authMiddleware, (_req: AuthRequest, res) => sendStandIns(res));
router.get('/agent/agents/:slug/stand-ins', authMiddleware, (req: AuthRequest, res) => sendStandIns(res, req.params.slug));

/** 工具目录:agent 编辑 UI「工具黑白名单」的可勾选项(=名单能约束的无门禁内置工具)。
 *  纯静态内存注册表,无本地依赖 → 全模式放行。 */
router.get('/agent/tool-catalog', authMiddleware, (_req: AuthRequest, res) => {
  res.json({ tools: listLoadoutTools() });
});

router.post('/agent/agents', authMiddleware, async (req: AuthRequest, res) => {
  const cloud = cloudAgentsEnabled();
  if (!cloud && !ensureLocal(res)) return;
  try {
    const b = sealedLocalBody(parseRemoteOrigin(req.headers) ? remoteAgentBody(req.body || {}, true) : (req.body || {}), cloud);
    const uid = req.user!.userId;
    if (!b.systemPrompt) return res.status(400).json({ detail: 'systemPrompt required' });
    let name = [b.name, b.nameZh, b.nameEn].map(n => String(n ?? '').trim()).find(Boolean);
    if (!name) {
      const picked = suggestAgentName(cloud ? await cloudListAgents(uid) : await listAgents());
      b.nameZh = picked.nameZh;
      b.nameEn = picked.nameEn;
      name = picked.nameZh;
    }
    const scope = cloud ? null : agentSyncScope(deps().brain.agentFiles, uid);
    if (!cloud && b.cloudSync && !scope) return res.status(400).json({ detail: 'Sign in to a Forsion account before enabling cloud sync' });
    const getDef = (s: string): Promise<unknown> => (cloud ? cloudGetAgent(uid, s) : getAgent(s));
    // id = 文件夹名,用户填的要合法、不能撞;没填才由名字推(推出来的撞了递增后缀,saveAgent 是按 slug 的 upsert,
    // 不唯一化会**静默覆盖**既有 agent)。全中文推不出来:让用户填,不转拼音。想更新请走 PATCH /agent/agents/:slug。
    const explicit = b.slug != null && b.slug !== '';
    if (explicit && (typeof b.slug !== 'string' || !isValidSlug(b.slug))) return res.status(400).json({ detail: 'Invalid agent id', error: 'invalid_slug' });
    if (explicit && (protectedPersona(b.slug) || await getDef(b.slug))) return res.status(409).json({ detail: 'An agent with this id already exists', error: 'exists' });
    let slug: string = explicit ? b.slug : slugFromNames(b.nameEn, name);
    if (!slug) return res.status(400).json({ detail: 'A Chinese-only name needs an explicit agent id', error: 'slug_required' });
    if (!explicit && (protectedPersona(slug) || await getDef(slug))) {
      const base = slug.slice(0, 60);
      let n = 2;
      while (await getDef(`${base}-${n}`)) n++;
      slug = `${base}-${n}`;
    }
    // Agent 级轮数下限(与 agentActivation / manage_agent 同口径):低于下限显式 400,别让 buildAgentDef 静默清空。
    if (Number(b.maxIterations) > 0 && Number(b.maxIterations) < AGENT_MAX_ITERATIONS_MIN) return res.status(400).json({ detail: `max_iterations must be at least ${AGENT_MAX_ITERATIONS_MIN}` });
    const input = {
      slug,
      name,
      nameZh: b.nameZh != null ? String(b.nameZh) : undefined,
      nameEn: b.nameEn != null ? String(b.nameEn) : undefined,
      namePref: b.namePref != null ? b.namePref : undefined,
      description: b.description,
      model: b.model,
      tools: Array.isArray(b.tools) ? b.tools : undefined,
      enabledSkillIds: Array.isArray(b.enabledSkillIds) ? b.enabledSkillIds : undefined,
      enabledMcpServers: Array.isArray(b.enabledMcpServers) ? b.enabledMcpServers : undefined,
      thinkingLevel: b.thinkingLevel,
      maxIterations: b.maxIterations,
      approvalMode: b.approvalMode,
      systemPrompt: String(b.systemPrompt),
      soul: b.soul != null ? String(b.soul) : undefined,
      shareDefaultMemory: b.shareDefaultMemory != null ? !!b.shareDefaultMemory : undefined,
      cloudSync: b.cloudSync != null ? !!b.cloudSync : undefined,
      activityAccess: b.activityAccess != null ? !!b.activityAccess : undefined,
      toolsMode: b.toolsMode !== undefined ? b.toolsMode : undefined,
      toolsList: b.toolsList !== undefined ? b.toolsList : undefined,
      ...engineFieldsOf(b, !cloud && !parseRemoteOrigin(req.headers)),
      createdBy: 'user' as const,
      // 上面的唯一化是锁外预读:查完到落盘之间冒出同 slug 的(连点两次提交 / manage_agent create 同名)→ 锁内现读报错、
      // 什么都不写(回 409),不把刚建好的那个连同它的审批档悄悄盖掉。
      mustNotExist: true,
    };
    const agent = cloud ? await cloudSaveAgent(uid, slug, input) : await saveAgent(input);
    // 封着:授权文件一个字节不动。shared 位也不动 —— 它决定 human/(我的资料与默认日历)的同意,封着期间不变宽也不变窄;
    // 「共享默认记忆」本身照常存进定义,放开后下一次保存按定义写回授权
    if (!cloud && !AGENT_SYNC_SEALED && scope && (b.cloudSync != null || b.shareDefaultMemory != null)) {
      const enabled = b.cloudSync != null ? !!b.cloudSync : agentSyncPermission(slug, scope).enabled;
      setAgentSyncPermission(slug, scope, enabled, agent.shareDefaultMemory === true);
    }
    if (!cloud) agent.cloudSync = agentSyncPermission(slug, scope).enabled;
    res.json({ agent });
  } catch (e: any) {
    if (e instanceof AgentExistsError) return void res.status(409).json({ detail: 'An agent with this slug was just created. Nothing was saved; reload and try again.' });
    res.status(400).json({ detail: e?.message || 'create agent failed' });
  }
});

router.patch('/agent/agents/:slug', authMiddleware, async (req: AuthRequest, res) => {
  const cloud = cloudAgentsEnabled();
  if (!cloud && !ensureLocal(res)) return;
  try {
    const slug = req.params.slug;
    // 预读:不存在 → 404 先于下面的 400 校验(旧行为)。合并**不用**它 —— 见下面的 patchAgent / cloudPatchAgent。
    const cur = cloud ? await cloudGetAgent(req.user!.userId, slug) : await getAgent(slug);
    if (!cur) return res.status(404).json({ detail: 'Agent not found' });
    const remote = !!parseRemoteOrigin(req.headers);
    const b = sealedLocalBody(remote ? remoteAgentBody(req.body || {}, false) : (req.body || {}), cloud);
    if (protectedPersona(slug)) {
      for (const key of ['name','nameZh','nameEn','description','systemPrompt','soul'] as const) {
        if (b[key] != null && b[key] !== (cur[key] ?? '')) return res.status(409).json({ detail: 'Built-in identity is read-only', error: 'builtin' });
        delete b[key]; // a stale editor must never restore an older version
      }
    }
    const scope = cloud ? null : agentSyncScope(deps().brain.agentFiles, req.user!.userId);
    if (!cloud && b.cloudSync && !scope) return res.status(400).json({ detail: 'Sign in to a Forsion account before enabling cloud sync' });
    if (Number(b.maxIterations) > 0 && Number(b.maxIterations) < AGENT_MAX_ITERATIONS_MIN) return res.status(400).json({ detail: `max_iterations must be at least ${AGENT_MAX_ITERATIONS_MIN}` });
    // 停用:默认 Agent 不许(同「删不掉」那条规则);Muse 由后台 Agent 开关管,不在这里停
    if (b.disabled === true) {
      if (slug === MUSE_AGENT_SLUG) return res.status(400).json({ detail: 'Turn Muse off in the background agent settings instead' });
      if (!cloud && readAgentsMeta().defaultSlug === slug) return res.status(400).json({ detail: 'The default agent cannot be disabled' });
    }
    // 只放**提交了的**字段(undefined = 未提交 → 保留现值)。「算不算提交」逐字段沿用旧口径:
    // name / nameZh / nameEn / namePref / description / model / thinkingLevel / approvalMode / systemPrompt / soul 与三个开关按 != null(传 null = 没提交);
    // maxIterations / toolsMode / toolsList 按 !== undefined(null = 显式清除);两份名单 null 或数组才算;
    // 本地 cloudSync 只能经这里打开(旧口径 `!!b.cloudSync || cur.cloudSync`),关同步走同步权限那条。
    const fields: AgentPatch = {
      name: b.name != null ? String(b.name) : undefined,
      nameZh: b.nameZh != null ? String(b.nameZh) : undefined,
      nameEn: b.nameEn != null ? String(b.nameEn) : undefined,
      namePref: b.namePref != null ? b.namePref : undefined,
      description: b.description != null ? b.description : undefined,
      model: b.model != null ? b.model : undefined,
      tools: Array.isArray(b.tools) ? b.tools : undefined,
      enabledSkillIds: b.enabledSkillIds === null || Array.isArray(b.enabledSkillIds) ? b.enabledSkillIds : undefined,
      enabledMcpServers: b.enabledMcpServers === null || Array.isArray(b.enabledMcpServers) ? b.enabledMcpServers : undefined,
      thinkingLevel: b.thinkingLevel != null ? b.thinkingLevel : undefined,
      maxIterations: b.maxIterations,
      // 设置页就是用户改审批档的地方:提交了就照写(可收紧也可放宽,这是用户本人);没提交 → patchAgent 锁内现读现留。
      approvalMode: b.approvalMode != null ? b.approvalMode : undefined,
      systemPrompt: b.systemPrompt != null ? String(b.systemPrompt) : undefined,
      soul: b.soul != null ? String(b.soul) : undefined,
      shareDefaultMemory: b.shareDefaultMemory != null ? !!b.shareDefaultMemory : undefined,
      cloudSync: cloud ? (b.cloudSync != null ? !!b.cloudSync : undefined) : (b.cloudSync ? true : undefined),
      activityAccess: b.activityAccess != null ? !!b.activityAccess : undefined,
      disabled: b.disabled != null ? !!b.disabled : undefined,
      // null=显式清除(saveAgent 收 null → undefined 落盘);缺省保留现值
      toolsMode: b.toolsMode,
      toolsList: b.toolsList,
      // 分身那一节(11-09,本体这边):哪几组通道不换分身、勾给分身的 Library 文件、读不读 human/AGENT.md;缺省保留现值
      standInOff: Array.isArray(b.standInOff) ? b.standInOff.map(String) : undefined,
      standInLibrary: Array.isArray(b.standInLibrary) ? b.standInLibrary.map(String) : undefined,
      standInAgentMd: b.standInAgentMd != null ? !!b.standInAgentMd : undefined,
      ...engineFieldsOf(b, !cloud && !remote),
    };
    // 分身本身的设置跟着本体走,这一节只在本体上改
    if (cur.standInOf && (fields.standInOff || fields.standInLibrary || fields.standInAgentMd !== undefined)) return res.status(400).json({ detail: 'Stand-in settings belong to the agent it stands in for' });
    // 本地 patchAgent / 云端 cloudPatchAgent 同一口径:在按 slug(云端按 user+slug)串行化的保存里现读 cur、只改提交了的字段、
    // 审批档没提交就 KEEP、恒 mustExist。旧口径用上面锁外预读的 cur 补齐全部未提交字段(含审批档)再整份保存 ——
    // 并发的用户收紧(另一个窗口 / 另一台设备)被这份旧快照盖回去;并发的 DELETE 被这次保存建回来(复活)。
    // 现在被删了 → AgentNotFoundError → 404(云端墓碑过的预设也算删了:预读按预设兜底放行,锁内现读认墓碑)。
    // 远端改审批档:在按 slug 串行化的保存里对**锁内现读**的存值判(本机刚改成 custom / 更严的档不会被锁外快照盖回去)。
    const wantMode = remote ? req.body?.approvalMode : undefined;
    const remoteCap = remote ? remoteApprovalCap() : undefined;
    const agent = cloud ? await cloudPatchAgent(req.user!.userId, slug, fields)
      : remote ? await patchAgent(slug, (locked) => ({ ...fields, approvalMode: remoteAgentApprovalMode(wantMode, locked.approvalMode || '', remoteCap!) }))
      : await patchAgent(slug, fields);
    if (!cloud && !AGENT_SYNC_SEALED && scope && (b.cloudSync != null || b.shareDefaultMemory != null)) { // 封着不写授权,见上
      const enabled = b.cloudSync != null ? !!b.cloudSync : agentSyncPermission(slug, scope).enabled;
      setAgentSyncPermission(slug, scope, enabled, agent.shareDefaultMemory === true);
    }
    if (!cloud) agent.cloudSync = agentSyncPermission(slug, scope).enabled;
    res.json({ agent });
  } catch (e: any) {
    if (e instanceof AgentNotFoundError) return void res.status(404).json({ detail: 'Agent not found' });
    res.status(400).json({ detail: e?.message || 'update agent failed' });
  }
});

/** 内置指令有新版本、而用户改过(builtinBaseline.ts):配置页上方的「内置指令改了什么」。没有 = { update: null }。
 *  只给本机的配置页:云端名册不覆盖内置(没有升级这回事);远端(手机 / 设备页 / 委托管理员)拿不到指令正文,也改不了。 */
router.get('/agent/agents/:slug/builtin-update', authMiddleware, async (req: AuthRequest, res) => {
  if (cloudAgentsEnabled() || parseRemoteOrigin(req.headers)) return void res.json({ update: null });
  if (!ensureLocal(res)) return;
  try { res.json({ update: await getBuiltinUpdate(req.params.slug) }); }
  catch (e: any) { res.status(500).json({ detail: e?.message || 'read built-in update failed' }); }
});

/** 用户拍板:{ action: 'keep' | 'adopt', token }(token = GET 回的那份,核对用户看到的就是现在的样子)。
 *  200 { agent } / 409 { detail, update }(现状变了,带上现在的提示)/ 404 / 403 远端 / 400 云端或参数不对。 */
router.post('/agent/agents/:slug/builtin-update', authMiddleware, async (req: AuthRequest, res) => {
  if (protectedPersona(req.params.slug)) return res.status(409).json({ detail: 'Built-in identity is read-only', error: 'builtin' });
  if (cloudAgentsEnabled()) return void res.status(400).json({ detail: 'Cloud agents have no built-in updates' });
  if (parseRemoteOrigin(req.headers)) return void res.status(403).json({ detail: 'Built-in instructions can only be changed on this computer' });
  if (!ensureLocal(res)) return;
  const action = req.body?.action;
  const token = req.body?.token;
  if ((action !== 'keep' && action !== 'adopt') || typeof token !== 'string' || !token) return void res.status(400).json({ detail: 'action must be keep or adopt, with the token from GET' });
  try {
    const slug = req.params.slug;
    const agent = await resolveBuiltinUpdate(slug, action, token);
    if (agent) agent.cloudSync = agentSyncPermission(slug, agentSyncScope(deps().brain.agentFiles, req.user!.userId)).enabled;
    res.json({ agent });
  } catch (e: any) {
    if (e instanceof AgentNotFoundError) return void res.status(404).json({ detail: 'Agent not found' });
    if (e instanceof BuiltinUpdateStaleError) return void res.status(409).json({ detail: e.message, update: e.update });
    res.status(500).json({ detail: e?.message || 'resolve built-in update failed' });
  }
});

router.delete('/agent/agents/:slug', authMiddleware, async (req: AuthRequest, res) => {
  if (cloudAgentsEnabled()) {
    try {
      return void res.json({ ok: await cloudDeleteAgent(req.user!.userId, req.params.slug) });
    } catch (e: any) {
      return void res.status(500).json({ detail: e?.message || 'delete agent failed' });
    }
  }
  if (!ensureLocal(res)) return;
  try {
    // 进回收站(services/agentUninstall):?deleteChats=1 连私聊一起删,缺省归档。
    // ?keepFiles=1 是旧版桌面的参数:照旧回 keptAt(回收站里那份目录),它勾了「同时删除相关文件」会再移进系统废纸篓。
    // 远端删 Agent 不连带删私聊(会话与消息不归远端管),也不回本机回收站路径。
    const remote = !!parseRemoteOrigin(req.headers);
    const r = await uninstallAgent(req.user!.userId, deps().profile.appId, req.params.slug, { deleteChats: !remote && req.query.deleteChats === '1' });
    if (r.busy) return res.status(409).json({ detail: 'run_active' }); // 一起解散的团队还在跑(同删团队)
    if (!r.ok && req.params.slug === MUSE_AGENT_SLUG) {
      return res.status(400).json({ detail: 'Muse 正在启用中,请先在 设置·后台智能体 关闭 Muse 再删除' });
    }
    const dir = r.entry?.items.find((i) => i.role === 'dir');
    res.json({ ok: r.ok, ...(r.entry ? { trashId: r.entry.id } : {}), ...(!remote && req.query.keepFiles === '1' && dir ? { keptAt: path.join(trashDir(), r.entry!.id, dir.stored) } : {}) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'delete agent failed' });
  }
});

/** 卸载确认框要列的东西:大小、私聊数、云端副本、团队(会不会一起解散)、用到它的自动化;blocked 有值 = 不给删。 */
router.get('/agent/agents/:slug/uninstall-preview', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const preview = await agentUninstallPreview(req.user!.userId, deps().profile.appId, req.params.slug);
    if (!preview) return res.status(404).json({ detail: 'Agent not found' });
    res.json(preview);
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'uninstall preview failed' });
  }
});

/** 改 slug(= 文件夹名)。只对本地、用户自建、从未云同步、非插件播种的 agent 开放,拒绝原因见 body.error(agentRename.ts 的 code;桌面 request() 按 error 字段本地化)。 */
router.post('/agent/agents/:slug/rename', authMiddleware, async (req: AuthRequest, res) => {
  if (cloudAgentsEnabled()) return res.status(400).json({ detail: 'Renaming is not available for cloud agents', error: 'cloud_agents' });
  if (!ensureLocal(res)) return;
  try {
    const { agent, warnings } = await renameAgent(req.params.slug, String(req.body?.slug || ''));
    res.json({ agent, warnings });
  } catch (e: any) {
    if (e instanceof AgentRenameError) return res.status(e.status).json({ detail: e.message, error: e.code });
    res.status(500).json({ detail: e?.message || 'rename agent failed' });
  }
});

// 头像:base64 上传(≤1MB,写进该 agent 的 Library/ 并由 config.avatar 引用)/ 二进制读取。
router.post('/agent/agents/:slug/avatar', authMiddleware, async (req: AuthRequest, res) => {
  if (protectedPersona(req.params.slug)) return res.status(409).json({ detail: 'Built-in identity is read-only', error: 'builtin' });
  const cloud = cloudAgentsEnabled();
  if (!cloud && !ensureLocal(res)) return;
  try {
    const b = req.body || {};
    if (!b.data || !b.mimeType) return res.status(400).json({ detail: 'data 与 mimeType 必填' });
    const avatar = cloud
      ? await cloudSaveAgentAvatar(req.user!.userId, req.params.slug, String(b.data), String(b.mimeType))
      : await saveAgentAvatar(req.params.slug, String(b.data), String(b.mimeType));
    res.json({ ok: true, avatar });
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'upload avatar failed' });
  }
});

router.get('/agent/agents/:slug/avatar', authMiddleware, async (req: AuthRequest, res) => {
  const cloud = cloudAgentsEnabled();
  if (!cloud && !ensureLocal(res)) return;
  try {
    const av = cloud ? await cloudReadAgentAvatar(req.user!.userId, req.params.slug) : await readAgentAvatar(req.params.slug);
    if (!av) return res.status(404).json({ detail: 'no avatar' });
    res.setHeader('Content-Type', av.mimeType);
    res.setHeader('Cache-Control', 'no-cache');
    res.send(av.data);
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'read avatar failed' });
  }
});

router.delete('/agent/agents/:slug/avatar', authMiddleware, async (req: AuthRequest, res) => {
  if (protectedPersona(req.params.slug)) return res.status(409).json({ detail: 'Built-in identity is read-only', error: 'builtin' });
  const cloud = cloudAgentsEnabled();
  if (!cloud && !ensureLocal(res)) return;
  try {
    if (cloud) await cloudDeleteAgentAvatar(req.user!.userId, req.params.slug);
    else await deleteAgentAvatar(req.params.slug);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'delete avatar failed' });
  }
});

// 列表顺序 + 默认 agent(.meta.json;云端=哨兵 __meta__,桌面同步同一份 → 默认 agent 跨端共享)。
router.get('/agent/agents-meta', authMiddleware, async (req: AuthRequest, res) => {
  const cloud = cloudAgentsEnabled();
  if (!cloud && !ensureLocal(res)) return;
  try {
    // Settle the one-time default repair before answering: desktop caches this response.
    if (!cloud) await restoreBuiltinDefaultOnce().catch(() => {});
    res.json(cloud ? await cloudReadAgentsMeta(req.user!.userId) : readAgentsMeta());
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'read meta failed' });
  }
});

router.put('/agent/agents-meta', authMiddleware, async (req: AuthRequest, res) => {
  const cloud = cloudAgentsEnabled();
  if (!cloud && !ensureLocal(res)) return;
  try {
    const b = req.body || {};
    // 停用的 Agent 不能当默认:默认 Agent 在侧栏 / 选择器里收起就找不回来了(先启用再设)
    if (!cloud && typeof b.defaultSlug === 'string' && b.defaultSlug) {
      const target = await getAgent(b.defaultSlug).catch(() => null);
      if (target?.disabled) return void res.status(400).json({ detail: 'Turn this agent back on before making it the default.' });
    }
    res.json(cloud
      ? await cloudWriteAgentsMeta(req.user!.userId, { order: b.order, defaultSlug: b.defaultSlug })
      : await writeAgentsMeta({ order: b.order, defaultSlug: b.defaultSlug }));
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'update meta failed' });
  }
});

// 某 agent 的 MEMORY/LOG。按 resolveMemorySlug 解析作用域(共用默认的 agent → 读写默认 agent 文件夹,
// 与写入端 agentLoop/subAgent 的 resolveMemorySlug 一致),保证面板看到的就是该 agent 真正读写的那份。
async function storeForAgent(slug: string): Promise<ReturnType<typeof createLocalMemoryStore> | null> {
  if (!isValidSlug(slug)) throw new MemoryRepositoryError('MEMORY_UNSAFE_PATH', 'Invalid agent slug.');
  const def = await getAgent(slug);
  if (!def) return null;
  const memorySlug = resolveMemorySlug(def);
  if (!isValidSlug(memorySlug)) throw new MemoryRepositoryError('MEMORY_UNSAFE_PATH', 'Invalid memory scope.');
  return createLocalMemoryStore(path.join(agentsDir(), resolveMemorySlug(def)));
}

/** 云端(网页 / 手机)读写这几份同步上来的文件(agents/cloudAgentStore);null = 没这个 agent。 */
async function cloudRead(res: any, read: () => Promise<unknown | null>): Promise<void> {
  try {
    const r = await read();
    if (r === null) res.status(404).json({ detail: 'Agent not found' });
    else res.json(r);
  } catch (e: any) {
    const code = e instanceof MemoryRepositoryError ? e.code : undefined;
    res.status(code === 'MEMORY_VERSION_CONFLICT' || code === 'MEMORY_BUSY' ? 409 : code === 'MEMORY_INVALID' ? 400 : 500).json({ detail: e?.message || 'memory request failed', code });
  }
}

/** 记忆快照都带上本机的设备上下文:读和写回的那份一样,界面换了快照标签不会掉回只认系统名(11-06 截图发现写完后 [设备名] 变回原文)。 */
const withDeviceTags = <T extends object>(snapshot: T): T & { deviceTags: DeviceTagContext } => ({ ...snapshot, deviceTags: deviceTagContext() });
/** 本机记忆的回包:快照 + 设备标签 + pluginSources(插件模式记下的条目按来源在常驻、详情、归档里各几条,面板据此给「按插件清」)。
 *  读、写、恢复、按插件清都回这一份,面板拿回包整体替换快照时计数不丢;数不出来就不带。 */
function localMemoryReply<T extends object>(baseDir: string, snapshot: T): T & { deviceTags: DeviceTagContext; pluginSources?: Record<string, number> } {
  let pluginSources: Record<string, number> | undefined;
  try { pluginSources = pluginSourceCounts(baseDir); } catch { pluginSources = undefined; }
  return { ...withDeviceTags(snapshot), ...(pluginSources ? { pluginSources } : {}) };
}
router.get('/agent/agents/:slug/memory', authMiddleware, async (req: AuthRequest, res) => {
  if (cloudAgentsEnabled()) return cloudRead(res, () => cloudReadMemory(req.user!.userId, req.params.slug));
  if (!ensureLocal(res)) return;
  try {
    const store = await storeForAgent(req.params.slug);
    if (!store) return res.status(404).json({ detail: 'Agent not found' });
    // deviceTags:界面给每条记一个适用范围的小标签、给「记一条」的菜单写本机名(contracts/deviceTags.ts,11-06)
    res.json(localMemoryReply(store.baseDir, createMemoryRepository(store.baseDir).snapshot()));
    // 后台同步一次(不阻塞响应):云端 worker 侧写的新记忆 / 日志迟一拍到位,重开视图即最新。
    // 带的是归属(显示)agent 的 slug,不是上面解析出的记忆桶;不带 slug 是空操作。没开云同步的 agent 不发任何请求,
    // 开了的在什么都没变时是 2 个请求(清单 + 墓碑;没变的日志按清单哈希跳过)。
    scheduleAgentFilesSync(req.user!.userId, req.params.slug);
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'read memory failed' });
  }
});

router.put('/agent/agents/:slug/memory', authMiddleware, async (req: AuthRequest, res) => {
  if (cloudAgentsEnabled()) {
    if (typeof req.body?.expectedVersion !== 'string') return res.status(428).json({ detail: 'expectedVersion is required; reload memory before saving.' });
    if (typeof req.body?.content !== 'string') return res.status(400).json({ detail: 'content must be a string' });
    return cloudRead(res, () => cloudWriteMemory(req.user!.userId, req.params.slug, req.body.content, req.body.expectedVersion));
  }
  if (!ensureLocal(res)) return;
  try {
    const store = await storeForAgent(req.params.slug);
    if (!store) return res.status(404).json({ detail: 'Agent not found' });
    if (typeof req.body?.expectedVersion !== 'string') return res.status(428).json({ detail: 'expectedVersion is required; reload memory before saving.' });
    if (typeof req.body?.content !== 'string') return res.status(400).json({ detail: 'content must be a string' });
    const repo = createMemoryRepository(store.baseDir);
    const before = repo.snapshot();
    const after = repo.commit({ expectedVersion: req.body.expectedVersion, content: req.body.content, source: { kind: 'manual' } });
    noteUserDocumentEdit(req.params.slug, before, after);
    res.json(localMemoryReply(store.baseDir, after));
  } catch (e: any) {
    res.status(e?.code === 'MEMORY_VERSION_CONFLICT' ? 409 : 400).json({ detail: e?.message || 'write memory failed', code: e?.code });
  }
});

router.get('/agent/agents/:slug/memory/revisions', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const store = await storeForAgent(req.params.slug);
    if (!store) return res.status(404).json({ detail: 'Agent not found' });
    res.json({ revisions: createMemoryRepository(store.baseDir).revisions() });
  } catch (e: any) { res.status(400).json({ detail: e?.message, code: e?.code }); }
});

router.post('/agent/agents/:slug/memory/restore', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const store = await storeForAgent(req.params.slug);
    if (!store) return res.status(404).json({ detail: 'Agent not found' });
    if (typeof req.body?.expectedVersion !== 'string') return res.status(428).json({ detail: 'expectedVersion is required' });
    const repo = createMemoryRepository(store.baseDir);
    const version = String(req.body?.version ?? '');
    const before = repo.snapshot(), revisions = repo.revisions();
    const after = repo.restore(version, req.body.expectedVersion);
    noteUserRestore(req.params.slug, revisions, version, before, after);
    res.json(localMemoryReply(store.baseDir, after));
  } catch (e: any) { res.status(e?.code === 'MEMORY_VERSION_CONFLICT' ? 409 : 400).json({ detail: e?.message, code: e?.code }); }
});

router.post('/agent/agents/:slug/memory/entries', authMiddleware, async (req: AuthRequest, res) => {
  if (cloudAgentsEnabled()) return cloudRead(res, () => cloudMutateMemory(req.user!.userId, req.params.slug, req.body || {}));
  if (!ensureLocal(res)) return;
  try {
    const store = await storeForAgent(req.params.slug);
    if (!store) return res.status(404).json({ detail: 'Agent not found' });
    const { action, id, expectedVersion } = req.body ?? {};
    let { fact } = req.body ?? {};
    if (!['add', 'update', 'forget'].includes(action)) return res.status(400).json({ detail: 'Invalid action' });
    if (typeof expectedVersion !== 'string') return res.status(428).json({ detail: 'expectedVersion is required' });
    const repo = createMemoryRepository(store.baseDir);
    // 适用范围(11-06):appliesTo 给了就换标签;改一条没给 → 沿用旧条目的(界面编辑框里只有正文)
    if (action !== 'forget' && typeof fact === 'string') {
      const old = action === 'update' ? repo.snapshot().entries.find((e) => e.id === id)?.content ?? null : null;
      const scoped = factWithScope(fact.trim(), req.body?.appliesTo, deviceTagContext(), old);
      if (scoped === null) return res.status(400).json({ detail: 'Invalid appliesTo', code: 'MEMORY_INVALID' });
      fact = scoped;
    }
    const prior = action === 'add' ? undefined : repo.snapshot().entries.find((e) => e.id === id);
    const after = repo.mutate({ action, id, fact, expectedVersion, source: { kind: 'manual' } });
    noteUserEntryEdit(req.params.slug, action, prior, action === 'forget' ? req.body?.reason : undefined); // 遗忘理由只是枚举,过表才计数
    res.json(localMemoryReply(store.baseDir, after));
  } catch (e: any) { res.status(e?.code === 'MEMORY_VERSION_CONFLICT' ? 409 : 400).json({ detail: e?.message, code: e?.code }); }
});

// 按插件清:删掉某个插件在这个 Agent 本机记忆里记下的条目。source = 行尾记号里的来源值 p.<插件 id 哈希>(contracts/modeProvenance.ts)。
// 扫常驻(走 forget,进本机墓碑)、详情和归档;待整理候选里来自这个插件的模式会话的一并丢掉。只清本机这份:Agent 同步封着时
// 别的设备上的副本不受影响。共用默认 Agent 记忆的 Agent 不清(那份目录是默认 Agent 的,别的共用 Agent 写的也在里面),回 409。
// 每条单独落盘,可能部分成功:回包带 removed / failed。插件模式只在本机,云端 Agent 不收。
router.post('/agent/agents/:slug/memory/forget-source', authMiddleware, async (req: AuthRequest, res) => {
  // error 和 code 同值:桌面请求层按 error 取错误码,面板据此给共用记忆 / 只在本机各自的文案
  if (cloudAgentsEnabled()) return res.status(409).json({ detail: 'Not available for cloud agents', code: 'LOCAL_ONLY', error: 'LOCAL_ONLY' });
  if (!ensureLocal(res)) return;
  const source = typeof req.body?.source === 'string' ? req.body.source : '';
  if (!PLUGIN_SOURCE.test(source)) return res.status(400).json({ detail: 'Invalid source' });
  try {
    if (!isValidSlug(req.params.slug)) return res.status(400).json({ detail: 'Invalid agent slug.' });
    const def = await getAgent(req.params.slug);
    if (!def) return res.status(404).json({ detail: 'Agent not found' });
    if (resolveMemorySlug(def) !== def.slug) return res.status(409).json({ detail: "This agent shares the default agent's memory; nothing was cleared.", code: 'SHARED_MEMORY', error: 'SHARED_MEMORY' });
    const store = await storeForAgent(req.params.slug);
    if (!store) return res.status(404).json({ detail: 'Agent not found' });
    const { removed, failed } = forgetPluginSourceEntries(store.baseDir, source);
    const candidates = await dropPluginCandidates(req.user!.userId, def.slug, source).catch(() => 0);
    res.json({ removed, failed, candidates, ...localMemoryReply(store.baseDir, createMemoryRepository(store.baseDir).snapshot()) });
  } catch (e: any) { res.status(e?.code === 'MEMORY_VERSION_CONFLICT' ? 409 : 400).json({ detail: e?.message, code: e?.code }); }
});
/** 待整理候选里来自这个插件的模式会话的那几条丢掉(按会话 agent_config.mode 判;会话找不到 / 读不懂的不动)。 */
async function dropPluginCandidates(userId: string, slug: string, source: string): Promise<number> {
  const drop = new Set<string>();
  for (const c of readCandidates(slug)) {
    if (!c.sessionId) continue;
    const rows = await query<any[]>(`SELECT agent_config FROM chat_sessions WHERE user_id = ? AND (id = ? OR id LIKE ?) LIMIT 2`, [userId, c.sessionId, `${c.sessionId}%`]).catch(() => []);
    if (rows.length !== 1) continue;
    let cfg: unknown;
    try { cfg = typeof rows[0].agent_config === 'string' ? JSON.parse(rows[0].agent_config || '{}') : rows[0].agent_config; } catch { continue; }
    const mode = cfg && typeof cfg === 'object' ? parsePluginMode((cfg as Record<string, unknown>).mode) : null;
    if (mode && pluginSourceTag(mode.plugin) === source) drop.add(c.id);
  }
  if (drop.size) consumeCandidates(slug, drop);
  return drop.size;
}

router.get('/agent/agents/:slug/logs', authMiddleware, async (req: AuthRequest, res) => {
  if (cloudAgentsEnabled()) return cloudRead(res, () => cloudLogDates(req.user!.userId, req.params.slug).then((dates) => dates && { dates }));
  if (!ensureLocal(res)) return;
  try {
    const store = await storeForAgent(req.params.slug);
    if (!store) return res.status(404).json({ detail: 'Agent not found' });
    res.json({ dates: store.listLogDates() }); // 这里不再排一次:拉日志的界面都同时拉了 /memory,那一次同步已覆盖 LOG/
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list logs failed' });
  }
});

router.get('/agent/agents/:slug/log', authMiddleware, async (req: AuthRequest, res) => {
  if (cloudAgentsEnabled()) return cloudRead(res, () => cloudReadLog(req.user!.userId, req.params.slug, String(req.query.date || '')));
  if (!ensureLocal(res)) return;
  try {
    const store = await storeForAgent(req.params.slug);
    if (!store) return res.status(404).json({ detail: 'Agent not found' });
    const date = String(req.query.date || '');
    res.json(date ? { date, ...store.readLogSnapshot!(date) } : { date, content: '', version: null });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'read log failed' });
  }
});

// 覆写某日日志正文(设置面板可编辑)。ponytail: 直写本地 LOG/<date>.md;cloudSync agent 下次同步走块合并
router.put('/agent/agents/:slug/log', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const store = await storeForAgent(req.params.slug);
    if (!store) return res.status(404).json({ detail: 'Agent not found' });
    const date = String(req.query.date || '');
    if (!date) return res.status(400).json({ detail: 'date 必填' });
    if (typeof req.body?.expectedVersion !== 'string') return res.status(428).json({ detail: 'expectedVersion is required; reload the log before saving.' });
    store.writeLog(date, String(req.body?.content ?? ''), req.body.expectedVersion);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(e?.code === 'MEMORY_VERSION_CONFLICT' ? 409 : 400).json({ detail: e?.message || 'write log failed', code: e?.code });
  }
});

// ── Library 文件:列表 / 读 / 写 / 删(用 agent 自身 slug,非 resolveMemorySlug)。──
router.get('/agent/agents/:slug/library', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    if (!(await getAgent(req.params.slug))) return res.status(404).json({ detail: 'Agent not found' });
    res.json({ files: await listLibraryFiles(req.params.slug, { remote: !!parseRemoteOrigin(req.headers) }) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'list library failed' });
  }
});

router.get('/agent/agents/:slug/library/file', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const f = await readLibraryFile(req.params.slug, String(req.query.name || ''), { remote: !!parseRemoteOrigin(req.headers) });
    if (!f) return res.status(404).json({ detail: 'file not found' });
    res.json(f);
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'read library file failed' });
  }
});

router.post('/agent/agents/:slug/library/file', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    if (!(await getAgent(req.params.slug))) return res.status(404).json({ detail: 'Agent not found' });
    const b = req.body || {};
    const r = await writeLibraryFile(req.params.slug, String(b.name || ''), { content: b.content, dataBase64: b.dataBase64, isBinary: !!b.isBinary });
    res.json({ ok: true, name: r.name });
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'write library file failed' });
  }
});

router.delete('/agent/agents/:slug/library/file', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    await deleteLibraryFile(req.params.slug, String(req.query.name || ''));
    res.json({ ok: true });
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'delete library file failed' });
  }
});

// ── 工作笔记进化史(P2):当前 HARNESS 条目 + 本机编辑史(journal 是 dot-file 不同步,设备本地视角)。
router.get('/agent/agents/:slug/harness', authMiddleware, async (req: AuthRequest, res) => {
  if (cloudAgentsEnabled()) return cloudRead(res, () => cloudReadHarness(req.user!.userId, req.params.slug).then((entries) => entries && { entries, journal: [], candidates: [], candidateItems: [], readonly: true }));
  if (!ensureLocal(res)) return;
  try {
    if (!(await getAgent(req.params.slug))) return res.status(404).json({ detail: 'Agent not found' });
    // journal 只回尾部 200 行:文件按次追加无上限,整份回传/渲染会随年头无界增长(Codex 评审 Minor)。
    // candidates = Historian 自动档提名的候选(收件箱原始行,只读不消费)——面板上要能看见「有东西等着」。
    // candidateItems(10-04)= 同一批行逐条带上去处:needsUser = 过不了形状闸,只等用户点头(/refine 不取);adoptable = 面板能不能直接采纳。
    // 老桌面只认 candidates,所以两个键都回。
    const slug = req.params.slug;
    const [entries, journal, candidates] = await Promise.all([loadHarness(slug), readJournal(slug), peekHarnessCandidates(slug).catch(() => [])]);
    res.json({ entries, journal: journal.slice(-200), candidates, candidateItems: candidates.map((line) => ({ line, needsUser: candidateNeedsUser(line), adoptable: candidateAdoptable(line) })) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'read harness failed' });
  }
});

// 条目级回滚(恢复该条上一次改动前的状态;走 applyHarnessEdit 唯一写点,journal 照常留快照)。
// expectRev(可选)= 调用方看到的该条最近一次改动的 journal rev:对话里的撤销卡必带 —— 对不上回 409,不撤别人后来的改动、也不把刚撤的再改回去。
router.post('/agent/agents/:slug/harness/rollback', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    if (!(await getAgent(req.params.slug))) return res.status(404).json({ detail: 'Agent not found' });
    const expectRev = typeof req.body?.expectRev === 'string' && req.body.expectRev ? req.body.expectRev : undefined;
    const { entry } = await applyHarnessEdit(req.params.slug, { action: 'rollback', id: String(req.body?.id || ''), expectRev });
    scheduleAgentFilesSync(req.user!.userId, req.params.slug); // 没有 run 在跑时这是唯一的同步时机;不带 slug 是空操作
    res.json({ ok: true, entry });
  } catch (e: any) {
    if (e instanceof HarnessConflict) return res.status(409).json({ error: 'HARNESS_CONFLICT', detail: e.message });
    res.status(400).json({ detail: e?.message || 'rollback failed' }); // 「没有可回滚历史/会超上限」等业务错误原样回给 UI
  }
});

// 候选逐条处理(10-04):用户在「进化」页对一条候选点「采纳 / 丢弃」。line = 面板看到的收件箱原始行(身份);不在了回 404,面板重载。
// 只在主机上(与协作说明、项目记忆同一条「持久配置只在本机改」的边界);写进编辑史的 by 恒为 'user',不从请求体收。
router.post('/agent/agents/:slug/harness/candidate', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    if (parseRemoteOrigin(req.headers)) return res.status(403).json({ detail: 'Open the agent on the host computer to decide on its candidates.' });
    const slug = req.params.slug;
    if (!(await getAgent(slug))) return res.status(404).json({ detail: 'Agent not found' });
    const { line, action } = req.body || {};
    if (typeof line !== 'string' || !line || (action !== 'adopt' && action !== 'dismiss')) return res.status(400).json({ detail: 'line and action ("adopt" or "dismiss") are required' });
    const result = await resolveHarnessCandidate(slug, line, action === 'adopt');
    if (result) scheduleAgentFilesSync(req.user!.userId, slug);
    res.json({ ok: true, entry: result?.entry ?? null });
  } catch (e: any) {
    if (e instanceof HarnessCandidateError) return res.status(e.code === 'gone' ? 404 : 400).json({ error: `HARNESS_CANDIDATE_${e.code.toUpperCase()}`, detail: e.message });
    res.status(400).json({ detail: e?.message || 'candidate action failed' });
  }
});

// 全局用户画像:10-20 起真身是 human/MEMORY.md(设置 › Agents 里那块编辑器仍走这两条);旧位置 USER.md 由镜像跟上,给旧版设备。
router.get('/agent/user-profile', authMiddleware, async (_req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    res.json({ content: readUserMd() });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'read user profile failed' });
  }
});

router.put('/agent/user-profile', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const content = String(req.body?.content ?? '');
    ensureHumanFolder();
    const doc = await readHuman({ kind: 'human', file: 'MEMORY.md' });
    await writeHuman({ kind: 'human', file: 'MEMORY.md' }, { content, expectedVersion: doc.version, summary: 'Edited in Settings' }, 'user');
    try { await mirrorLegacyHuman(); } catch (e) { console.warn('[human mirror]', e instanceof Error ? e.message : e); } // 旧位置 USER.md 跟上(旧版设备还读它)
    res.json({ ok: true });
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'write user profile failed' });
  }
});

export default router;
