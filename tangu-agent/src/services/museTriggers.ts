import { isMultiAccount } from '../core/accountScope.js';
import { validZone, wallError, wallInstants, wallMinute, uniqueInstant } from '../contracts/requestZone.js';
/**
 * Muse 触发规则(watch)—— `~/.tangu/agents/muse/triggers.json`。
 *
 * 「帮我盯着 xxx.md 写满 100 字」「明早 9 点提醒我」由任意本地 agent 经 manage_automation 工具写成结构化规则;
 * muse.ts 的 supervisor tick(已有 5min 轮询)零 token 评估,命中才起 Muse 周期(kickoff 带触发说明)。
 * 五种条件:
 *   file_chars_gte —— 文件非空白字符数 ≥ n(粗粒度"写满 X 字");
 *   event_seen     —— lastFiredAt(或创建)之后的活动日志行含子串(数据源=userActivity);
 *   daily_at       —— 每天过 HH:MM **钉锚**触发(今天过点+今天未触+规则在锚点前已存在;停机跨天恢复补当天的);
 *   at / every     —— 一次性本地时刻 / 锚点算术滚动间隔(只补最近一次)。定时类不吃 cooldown gate。
 * lastFiredAt 只在 Muse 周期真正启动后写回——被预算/让位闸挡住不烧 cooldown。
 * 该文件不进云同步(agentFileSync 白名单不含它)、不影响 agent 名册缓存(dirStamp 只看 config/SOUL)。
 * 「当…」的校验 / 求值 / 摘要 / 下次时刻都查 triggerRegistry;老七种注册在本文件末尾,新源在 triggerSources.ts。
 */
import { constants, promises as fs } from 'node:fs';
import { AUTOMATION_MESSAGE_LIMIT, AUTOMATION_MESSAGE_PROMPT_LIMIT, type SendMessageAction } from '../contracts/automationMessage.js';
import { randomUUID, createHash } from 'node:crypto';
import path, { join } from 'node:path';
import os from 'node:os';
import { agentsDir } from '../core/tanguHome.js';
import { MUSE_AGENT_SLUG, isValidSlug } from '../agents/agentRegistry.js';
import { dropCursors, CURSOR_V, type DbCursor } from './dbCursors.js';
import type { CellValue, DbColumn, DbFile, DbRow } from './amadeusDb.js';
import { computeRowLookups, isBackLookup } from './dbLookup.js';
import { evalRowFormulas } from './dbFormula.js';
import { chSignalsVersion, computerHistoryOn, readChSignals, readComputerHistoryState, type ChSignal } from './computerHistory.js';
import { getTriggerSource, listTriggerSources, NOTICE_COMPUTER_HISTORY_OFF, NOTICE_SOURCE_MISSING, registerTriggerSource, type ParsedCond, type TriggerEvalIo } from './triggerRegistry.js';
import { CH_LOOKBACK_MS, registerLocalTriggerSources, type CalendarEventHit } from './triggerSources.js';
import { ledger } from './telemetryLedger.js';

export type MuseTriggerCond =
  | { type: 'file_chars_gte'; path: string; n: number }
  | { type: 'event_seen'; match: string }
  | { type: 'daily_at'; time: string; timeZone?: string }
  /** 一次性定时(本地 'YYYY-MM-DDTHH:mm');触发后 markTriggersFired 自动 enabled=false,改期再启用即复用。 */
  | { type: 'at'; datetime: string; timeZone?: string }
  /** 周期定时(`\d+[mhd]`,锚=createdAt,复用日程「只补最近一次」语义;首触=锚+1 个间隔)。 */
  | { type: 'every'; interval: string }
  /**
   * 手动:**永不自动触发**,只能被 fire 端点点起来(Amadeus 按钮块 / 面板试跑)。
   * 存在的意义是信任模型:笔记里的按钮块只存 triggerId,不存可执行的动作——
   * 内联 actions 等于「一篇同步来的笔记可以凭内容发明一个 full-auto agent 的启动权」。
   * 规则本体必须先经人工在构建器里保存(=预批准),按钮只能引用它。
   */
  | { type: 'manual' }
  /**
   * Amadeus 多维表变化(对标 Notion 的 database automation)。
   * `vault` 是**当时那个 vault 的绝对路径**:规则文件是全局的,而 `path` 是库内相对路径,
   * 不钉住 vault 的话切库之后同一条规则会静默作用到另一个库里同名的表(codex 抓的)。
   * `columnId` 存**列 id 不存列名** —— 列名既不唯一也随时能改。
   * 语义诚实:靠巡检比对快照,所以「加完又删」「改走又改回」这两种在两次检查之间自己抵消掉的变化,
   * 是看不见的。要真正的逐次变更需要结构化变更流水,那是另一件事。
   */
  | {
      type: 'db_changed';
      /** vault 相对路径,如 `任务.db`。 */
      path: string;
      /** 建规则时的 vault 根绝对路径;与当前 vault 不符 → 不评估(见 evaluate)。 */
      vault: string;
      event: 'row_added' | 'cell_changed';
      /** cell_changed 必填:被盯那列的 id(多列时 = columnIds[0],老读端仍能拿到一列)。 */
      columnId?: string;
      /** cell_changed 可选:同时盯多列,**任一列变化即命中**(飞书一条规则盯两列的对齐项)。
       *  校验层归一:去重、排序、≥2 列才落此键(单列只落 columnId,存量规则与游标零迁移);
       *  读端一律经 watchedCols() 取 columnIds ∪ columnId,别直接读任一键。 */
      columnIds?: string[];
      /** cell_changed 可选:只有变成这个值才算数(空=任意变化都算)。 */
      equals?: string;
      /** 附加条件(与 equals AND;row_added / cell_changed 都可用),比的是**物化后**的模板字符串值(rowVars)。 */
      where?: DbWhere[];
    }
  /** 新触发源(电脑上 / 日历 / 插件):参数按注册表的 params 走,id 带点或 `plugin:` 前缀,和上面七种不相交。 */
  | { type: `${string}.${string}` | `plugin:${string}`; params: Record<string, string | number> };

/** db_changed 的附加条件一条:column = 列 id 或列名;eq/ne 要 value,empty/notempty 不要。
 *  比对的是行的模板字符串图(rowVars):数组列(多选/多选关联)是 `'a, b'` 形,eq 要按这个写。
 *  评估前 column 先按当前 schema 解析成列 id(resolveLikeColumn:先 id,再列名 trim+lowercase;两列同名=二义=错),
 *  解析不到 → 规则错误,本轮整条跳过、不推游标(否则 empty/ne 失败开放、eq/notempty 静默拒绝并吞掉事件)。 */
export interface DbWhere {
  column: string;
  op: 'eq' | 'ne' | 'empty' | 'notempty';
  value?: string;
}
export const DB_WHERE_OPS: DbWhere['op'][] = ['eq', 'ne', 'empty', 'notempty'];
/** 一条 where 对一行(物化后的字符串图,列 id 与列名两种键都在)是否成立。 */
export function whereHolds(w: DbWhere, vars: Record<string, string>): boolean {
  const v = Object.hasOwn(vars, w.column) ? vars[w.column] : '';
  switch (w.op) {
    case 'eq': return v === String(w.value ?? '');
    case 'ne': return v !== String(w.value ?? '');
    case 'empty': return v.trim() === '';
    case 'notempty': return v.trim() !== '';
    default: return false;
  }
}

/** vault 相对路径归一:反斜杠→斜杠、去首尾斜杠、压掉 `./` 与重复斜杠。
 *  自激防线按路径**字符串**比对规则与动作,`Tasks.db` 与 `./Tasks.db` 指同一文件却比不上 → 防线失效。 */
export function normalizeVaultRel(raw: string): string {
  const parts = String(raw || '').trim().replace(/\\/g, '/').split('/');
  return parts.filter((seg) => seg !== '' && seg !== '.').join('/');
}

/**
 * 两个 vault 根路径算不算同一个库(H3,2026-09-02)。
 * 只做**温和归一**:trim、反斜杠→正斜杠、去掉尾部斜杠,然后逐字比。
 * ⚠️ 刻意**不做** realpath / stat 这类 IO —— 它会阻塞、会抛、在网络盘/权限异常时把「评估」变成「可能失败的 IO」,
 * 而这是每 tick 每规则都要过的闸。软链、`/tmp` vs `/private/tmp`、大小写不敏感文件系统这些仍然认不出来 ——
 * 那正是 H3 要求「不符时给可见信号而不是静默 continue」的原因:认不出来时,至少让用户看见「钉的是 X、当前是 Y」。
 */
export function sameVault(a: string | undefined, b: string | undefined): boolean {
  const norm = (x: string | undefined): string => String(x || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return norm(a) === norm(b);
}

const EVERY_RE = /^(\d+)([mhd])$/;
const EVERY_UNIT_MS = { m: 60_000, h: 3600_000, d: 86_400_000 } as const;
/** every 间隔毫秒;<15min 或 >365d → null。 */
export function parseEveryInterval(s: string): number | null {
  const m = EVERY_RE.exec(s);
  if (!m) return null;
  const ms = Number(m[1]) * EVERY_UNIT_MS[m[2] as 'm' | 'h' | 'd'];
  return ms >= 15 * 60_000 && ms <= 365 * 86_400_000 ? ms : null;
}

/** 'YYYY-MM-DD HH:mm' / 'YYYY-MM-DDTHH:mm' → 本地 Date(手工拆分量,勿 Date.parse——UTC 午夜坑)。 */
export function parseLocalMinute(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * 动作链步骤(services/automation.ts runActions 顺序执行,失败即停):
 *   notify    —— 直插收件箱(inbox_send 投递内核,0 token,享频控+通道转发);
 *   agent_run —— 现原语,无人值守 run(launchUnattendedRun);
 *   tool_call —— executeTool 定参直执行(0 token)。**只允许桌面构建器创建**(保存即人工预批;
 *                agent 经 manage_automation 只能建 notify/agent_run,堵"聊天 agent 自建 run_bash 自动化"提权链)。
 */
export type ActionSpec =
  | { type: 'notify'; title: string; body?: string }
  /** 直接提醒:不叫模型,弹系统通知 + Muse 私聊写一行;不转发到通道(「什么都不离开这台电脑」);Muse 运行时段外跳过、不补发。 */
  | { type: 'remind'; title: string; body?: string }
  | { type: 'agent_run'; agentSlug: string; prompt: string }
  | SendMessageAction
  | { type: 'tool_call'; tool: string; args: Record<string, unknown> }
  /**
   * Amadeus 多维表写入(对标 Notion 的 Add page to… / Edit property…)。
   * `cells` 的键 = 列 id(优先)或列名,值 = 模板字符串(`{{row.X}}` 允许插值 —— 白名单里只有
   * notify 文本与这里的单元格值)。`rowId` 缺省 = 触发上下文里那一行(cell_changed/row_added 命中的行)。
   * 列找不到 = **失败即停**,绝不"报成功但什么也没改"(setNamedProps 那种静默跳过在自动化里是数据事故)。
   * `skipIfEmpty` = cells 里的一个键:该值展开后为空 → 本步跳过(记 skipped,不算失败)。
   *   // ponytail: 代替飞书「先建 16 行再清理」的两条规则
   * `db_row_edit` 目标行的三档(互斥优先级 rowId > rowFrom > match > 触发行):
   *   rowFrom —— 触发行的关联列(列 id 或列名),cell 为 string = 一行、string[] = 逐行,每行各自 `{{target.X}}`;
   *   match   —— `{ column, value }`:目标表里 column == value(value 可模板,典型 `{{row.id}}`)的**全部**行。
   * 与 automationTemplate.ts 头部不变量一致:目标由**列**(schema)定,数据只决定指向哪几行,路径永远不插值。
   */
  | { type: 'db_row_add'; path: string; cells: Record<string, string>; skipIfEmpty?: string }
  | {
      type: 'db_row_edit';
      path: string;
      rowId?: string;
      rowFrom?: string;
      match?: { column: string; value: string };
      cells: Record<string, string>;
    };

export function actionRunsAgent(a: ActionSpec): boolean {
  return a.type === 'agent_run' || a.type === 'send_message' && a.source === 'agent';
}

/** 动作链步数上限。10 → 24:ERP 捆绑包「订单 row_added → 出库 db_row_add × 16 槽位」一条链要 16 步。 */
export const MAX_ACTIONS = 24;

function parseActionsInput(raw: unknown, allowToolCall: boolean):
  | { ok: true; value: ActionSpec[] | null | undefined }
  | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined }; // 缺席=更新时保留旧值(防旧客户端整量 upsert 抹链)
  if (raw === null) return { ok: true, value: null }; // 显式清空(回到 agentSlug/Muse 旧语义)
  if (!Array.isArray(raw) || !raw.length) return { ok: false, error: 'actions 须为非空数组、null(清空)或省略(保留旧值)' };
  if (raw.length > MAX_ACTIONS) return { ok: false, error: `动作链最多 ${MAX_ACTIONS} 步` };
  const out: ActionSpec[] = [];
  for (const a of raw as any[]) {
    const type = String(a?.type || '');
    if (type === 'notify') {
      const title = String(a.title || '').trim().slice(0, 200);
      if (!title) return { ok: false, error: 'notify 步骤需要 title' };
      const body = String(a.body || '').trim().slice(0, 4000);
      out.push({ type: 'notify', title, body: body || undefined });
    } else if (type === 'remind') {
      const title = String(a.title || '').trim().slice(0, 200);
      if (!title) return { ok: false, error: 'remind needs a title' };
      const body = String(a.body || '').trim().slice(0, 1000);
      out.push({ type: 'remind', title, ...(body ? { body } : {}) });
    } else if (type === 'agent_run') {
      const slug = String(a.agentSlug || a.agent_slug || '').trim();
      const prompt = String(a.prompt || '').trim().slice(0, 500);
      if (!slug || !prompt) return { ok: false, error: 'agent_run 步骤需要 agentSlug 和 prompt' };
      if (slug === MUSE_AGENT_SLUG) return { ok: false, error: 'agent_run 不能指向 muse(full-auto 会绕穿其 planMode 安全设计)' };
      out.push({ type: 'agent_run', agentSlug: slug, prompt });
    } else if (type === 'send_message') {
      const agentSlug = typeof a.agentSlug === 'string' ? a.agentSlug.trim() : '';
      const delivery: unknown = a.delivery;
      const source: unknown = a.source;
      if (!isValidSlug(agentSlug)) return { ok: false, error: 'send_message needs a valid agentSlug' };
      if (delivery !== 'inbox' && delivery !== 'solo') return { ok: false, error: 'send_message delivery must be inbox or solo' };
      if (source === 'fixed') {
        const body = typeof a.body === 'string' ? a.body.trim() : '';
        if (!body || body.length > AUTOMATION_MESSAGE_LIMIT[delivery]) {
          return { ok: false, error: `send_message needs a body of 1–${AUTOMATION_MESSAGE_LIMIT[delivery]} characters` };
        }
        out.push({ type, agentSlug, delivery, source, body });
      } else if (source === 'agent') {
        const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : '';
        if (!prompt || prompt.length > AUTOMATION_MESSAGE_PROMPT_LIMIT) {
          return { ok: false, error: `send_message needs a prompt of 1–${AUTOMATION_MESSAGE_PROMPT_LIMIT} characters` };
        }
        out.push({ type, agentSlug, delivery, source, prompt });
      } else {
        return { ok: false, error: 'send_message source must be fixed or agent' };
      }
    } else if (type === 'tool_call') {
      if (!allowToolCall) return { ok: false, error: 'tool_call 步骤只能在桌面自动化构建器里创建(需人工授权)' };
      const tool = String(a.tool || '').trim();
      if (!tool) return { ok: false, error: 'tool_call 步骤需要 tool' };
      const args = a.args && typeof a.args === 'object' && !Array.isArray(a.args) ? (a.args as Record<string, unknown>) : {};
      let size = 0;
      try { size = JSON.stringify(args).length; } catch { return { ok: false, error: 'tool_call 参数必须可 JSON 序列化' }; }
      if (size > 4096) return { ok: false, error: 'tool_call 参数过大(≤4KB)' };
      out.push({ type: 'tool_call', tool, args });
    } else if (type === 'db_row_add' || type === 'db_row_edit') {
      const p = normalizeVaultRel(String(a.path || ''));
      if (!p || !/\.db$/i.test(p) || p.split('/').includes('..')) return { ok: false, error: `${type} 需要 path(vault 相对的 .db 文件)` };
      const raw = a.cells;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: `${type} 需要 cells 对象(列 id/列名 → 值)` };
      const cells: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const key = String(k).trim();
        if (!key) continue;
        cells[key] = String(v ?? '').slice(0, 2000);
      }
      if (!Object.keys(cells).length) return { ok: false, error: `${type} 的 cells 不能为空` };
      const short = (v: unknown): string => String(v ?? '').trim().slice(0, 200);
      if (type === 'db_row_add') {
        const skipIfEmpty = short(a.skipIfEmpty) || undefined;
        // 键必须真的在 cells 里:写错键名会让每一行都被静默跳过,那比 400 糟得多。
        if (skipIfEmpty && !Object.hasOwn(cells, skipIfEmpty)) return { ok: false, error: `skipIfEmpty 的键 "${skipIfEmpty}" 不在 cells 里` };
        out.push({ type: 'db_row_add', path: p, cells, ...(skipIfEmpty ? { skipIfEmpty } : {}) });
      } else {
        const rowFrom = short(a.rowFrom) || undefined;
        let match: { column: string; value: string } | undefined;
        if (a.match !== undefined && a.match !== null) {
          const m = a.match;
          const column = m && typeof m === 'object' ? short(m.column) : '';
          if (!column) return { ok: false, error: 'db_row_edit 的 match 需要 column(列 id/列名)' };
          match = { column, value: String(m.value ?? '').slice(0, 2000) };
        }
        out.push({
          type: 'db_row_edit', path: p, rowId: String(a.rowId || '').trim() || undefined,
          ...(rowFrom ? { rowFrom } : {}), ...(match ? { match } : {}), cells,
        });
      }
    } else {
      return { ok: false, error: 'action.type 须为 notify/remind/send_message/agent_run/tool_call/db_row_add/db_row_edit' };
    }
  }
  return { ok: true, value: out };
}

/** event_seen 消费游标:上次命中行的 12 位时间戳+内容 hash(分钟级时间戳区分不了同分钟的旧行)。 */
export interface EventCursor { ts: string; hash: string }

/** 停用来源(见 MuseTrigger.disabledBy)。 */
export type TriggerDisabledBy = 'engine' | 'user';
/** upsert 的调用来源:'user'=人/agent 显式操作;'plugin-ensure'=插件 ctx.automation.ensure 的幂等重放。
 *  缺省(老客户端 / pluginStore 的插件生命周期停用)= 既不算显式也不算重放。
 *
 *  ⚠️ **边界声明(第四轮)**:这是 HTTP body 里的**自报**字段,不是从鉴权主体推导出来的能力 —— 任何拿得到
 *  引擎 token 的渲染进程代码都能发 `actor:'user'` 来松开断环刹车。它防的是「插件生命周期的幂等重放」这条
 *  **机器**路径(桌面侧 pluginAutomation.ts 重建 payload 时统一打 'plugin-ensure'),不是恶意调用方;
 *  真要强制,得让引擎按 token 的来源(插件 host 通道 vs 用户面板)自己判定,那是另一轮的活。
 *  缺省值刻意选「不算重放」= 放行:老客户端与 pluginStore 的逐条停用都不带 actor,若缺省按 'plugin-ensure'
 *  处理,「用户重新启用插件 → 规则复活」这条既有生命周期会当场断掉。宁可默认放行,也不默认冻死。 */
export type UpsertActor = 'user' | 'plugin-ensure';

export interface MuseTrigger {
  scheduleStamp?: string;
  id: string;
  /** Hash of the creating tool run and normalized rule. Never shared between independent runs. */
  creationKey?: string;
  /** 人话描述(面板/列表展示)。 */
  desc: string;
  cond: MuseTriggerCond;
  /** 命中时给 Muse 的附加指令(可空;英文最佳)。 */
  prompt?: string;
  /** 触发后的冷却(小时);期间不复触。 */
  cooldownHours: number;
  /** 上次真正触发 Muse 周期的时刻(ISO);null=从未。 */
  lastFiredAt: string | null;
  enabled: boolean;
  /** 被执行器自动停用的原因(自动化环 / tool_call 目标不可用);用户重新启用时清掉。 */
  disabledReason?: string;
  /**
   * **谁**把它关的(H1,2026-09-02)。
   *   'engine' —— 引擎自动停用:排空封顶断环、评估侧配置性错误、tool_call 目标不可用。
   *   'user'   —— 用户/agent **显式**停用(面板开关、构建器保存、manage_automation)。
   *   缺席     —— 没人认领:插件生命周期停用(pluginStore 禁用插件时逐条关,靠该插件下次 ensure 开回来)、
   *               `at` 规则触发自灭。
   *               ⚠️ **升级前的存量停用不算「没人认领」**:那时没有这一位,但引擎停用会留下 disabledReason,
   *               判据统一走 `effectiveDisabledBy()`(P1-2)—— 直接读裸 `disabledBy` 会把存量刹车判成可松开。
   * 存在的意义:插件每次 setup 都 `ctx.automation.ensure` **幂等重放**全部规则,从前那条重放无条件写
   * `enabled:true` —— 引擎按排空封顶拉下的断环刹车(原因写着「请检查规则后手动启用」)下次开 App 就自己松了,
   * `disabledReason` 还被顺手抹掉、游标一并重播种,证据与信号一起没。有了这一位,ensure 的重放只开
   * 「没人认领」的那种(= 插件自己关的),`engine`/`user` 的停用**只有用户显式启用才松**。
   */
  disabledBy?: TriggerDisabledBy;
  createdAt: string;
  /** 命中后由哪个 agent 执行(services/automation.ts 无人值守 run);缺省/'muse'=老路唤醒 Muse 周期。 */
  agentSlug?: string;
  /** event_seen 上次消费到的行游标(markTriggersFired 随 lastFiredAt 一并写回)。 */
  lastEventCursor?: EventCursor;
  /** 动作链(有则取代 agentSlug/Muse 旧语义;undefined=老路,兼容零迁移)。 */
  actions?: ActionSpec[];
  /** 「只在」:时段 / 星期(可选,老规则没有)。 */
  only?: TriggerOnly;
  /** 每天最多触发几次(可选);firedDay 是当天计数,markTriggersFired 写。 */
  maxPerDay?: number;
  firedDay?: { day: string; n: number };
  /**
   * 观察:规则开着时照常判定、照常走冷却和游标,命中只记「本应执行」,动作一律不做(automation.recordObserved)。
   * 和 enabled 是两位:enabled=false 时这一位留着,恢复后还是观察。一次性 / 手动规则没有观察(canObserve)。
   * 只有用户能把观察改成启用,引擎绝不自动转正。
   */
  observe?: boolean;
  /** 这一段观察从何时算(结果卡的 7 天、面板的累计)。 */
  observeSince?: string;
  /** Muse 建的规则才发结果卡:用户自己写的规则,写下来就是授权,不催。 */
  observeBy?: 'muse';
  /** 这一段观察的结果卡发过了;「再看 7 天」清掉。 */
  observeReportedAt?: string;
  /**
   * 从插件随包模板(`<插件目录>/automations/<key>.json`)建出来的实例:哪个插件的哪个模板、建时的模板版本、代入的参数。
   * 老规则没有这一位(零迁移)。**不进任何给模型看的文本**(规则摘要、manage_automation 列表、Muse kickoff)。
   */
  origin?: TriggerOrigin;
  /** 插件规则被用户改过内容(见 upsertTrigger):插件 ensure 与模板同步都不再写回内容。同样不给模型看。 */
  edited?: true;
  /**
   * 这条模板实例是被「插件停用」关掉的(2026-12-19,见 pluginPauses):插件启用(resume)只开回带这一位的,并清掉它;
   * 任何别的保存(用户启停、构建器保存,含「保存为暂停」)都清掉它 = 用户接管了开关。老规则没有这一位(零迁移)。不给模型看。
   */
  pausedByPlugin?: true;
}

/** 模板实例的来源(落盘形状写死,见 plugins/automationTemplates.ts)。 */
export interface PluginTemplateOrigin {
  kind: 'plugin-template';
  plugin: string;
  key: string;
  rev: string;
  params?: Record<string, string | number>;
  /** 建出来时各参数的类型:模板新版改了类型 / 加了参数就不自动跟(要用户确认)。 */
  paramTypes?: Record<string, string>;
  /** 建出来时的库根:同步 / 重置重建时用它,不用「当前库」(两库同名表不会被悄悄改绑)。 */
  vault?: string;
}
/**
 * 从商店自动化条目添加的规则(2026-12-19):哪个条目、哪一版、模板 rev、代入的参数。只落在用户存的 w- 规则上,
 * **不赋予任何权限**(规则照普通用户规则判;plugin: 规则照旧拒 agent_run / send_message)。不进给模型看的文本。
 */
export interface MarketOrigin {
  kind: 'market';
  itemId: string;
  version: string;
  rev: string;
  params?: Record<string, string | number>;
  paramTypes?: Record<string, string>;
}
export type TriggerOrigin = PluginTemplateOrigin | MarketOrigin;

/** 时段是本地小时 [start, end),start > end = 跨夜;weekdays 0=周日(Date.getDay 口径)。 */
export interface TriggerOnly {
  hours?: { start: number; end: number };
  weekdays?: number[];
}

export const triggersFile = (): string => join(agentsDir(), MUSE_AGENT_SLUG, 'triggers.json');

/**
 * 缺文件返回空列表，其他读取失败记录警告并抛错。单账号遇到坏内容时保留原件并尝试另存副本。
 * 留底失败也会抛出规则读取错误，调用方不能按空列表继续。
 */
export async function loadTriggers(): Promise<MuseTrigger[]> {
  return loadTriggersStrict({ keepBadCopy: true });
}

// 只核对落盘类型。插件可能尚未加载，不能按当前注册的触发源筛掉规则。
function isStoredTrigger(value: unknown): value is MuseTrigger {
  if (!value || typeof value !== 'object') return false;
  const t = value as Partial<MuseTrigger>;
  return typeof t.id === 'string' && !!t.id.trim() && typeof t.desc === 'string'
    && typeof t.cond?.type === 'string' && !!t.cond.type.trim()
    && typeof t.enabled === 'boolean' && (t.observe === undefined || typeof t.observe === 'boolean')
    && Number.isFinite(t.cooldownHours) && typeof t.createdAt === 'string'
    && (t.lastFiredAt === null || typeof t.lastFiredAt === 'string')
    && (t.actions === undefined || (Array.isArray(t.actions) && t.actions.length > 0
      && t.actions.every((a) => typeof a?.type === 'string' && !!a.type.trim())));
}

async function keepBadTriggerCopy(file: string, raw: Buffer): Promise<void> {
  const bad = `${file}.bad-${createHash('sha256').update(raw).digest('hex')}`;
  // 同名文件可能只写了一部分。保留它，完整副本用另一个固定名字，避免每次巡检都追加。
  for (const dest of [bad, `${bad}.complete`]) {
    const existing = await fs.lstat(dest).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!existing) {
      const tmp = join(path.dirname(file), `.triggers.json.tmp-${randomUUID()}`);
      const handle = await fs.open(tmp, 'wx', 0o600);
      try {
        await fs.writeFile(handle, raw).finally(() => handle.close());
        // 只发布完整副本。并发读取时不能覆盖另一个进程已经留下的文件。
        await fs.link(tmp, dest);
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      } finally {
        await fs.unlink(tmp);
      }
    }
    // 检查后或发布冲突时，路径可能已被替换成管道或软链接。只信打开的同一个句柄。
    if (existing && (!existing.isFile() || existing.size !== raw.length)) continue;
    if (!constants.O_NONBLOCK || !constants.O_NOFOLLOW) continue;
    const copy = await fs.open(dest, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(() => null);
    if (!copy) continue;
    try {
      const stat = await copy.stat();
      if (stat.isFile() && stat.size === raw.length && (await copy.readFile()).equals(raw)) return;
    } finally {
      await copy.close();
    }
  }
  throw new Error('Automation rule backup contents differ');
}

const unreadableWarning = '[muse] Cannot read triggers.json. Automation rule state is unknown.';

/** 缺文件返回空列表，其他失败记录警告并抛错。读盘错误原样抛出，只有单账号的 keepBadCopy 会尝试留底。 */
export async function loadTriggersStrict({ keepBadCopy = false } = {}): Promise<MuseTrigger[]> {
  const file = triggersFile();
  let raw: Buffer;
  try {
    raw = await fs.readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    console.warn(unreadableWarning);
    throw error;
  }
  let arr: unknown;
  try {
    arr = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw));
  } catch {
    // 原生解析错误可能带有规则正文，不能交给日志或接口。
  }
  if (Array.isArray(arr) && arr.every(isStoredTrigger)) return arr;
  console.warn(unreadableWarning);
  if (keepBadCopy) {
    if (isMultiAccount()) throw new Error('Invalid rule storage');
    try {
      await keepBadTriggerCopy(file, raw);
    } catch {
      console.warn('[muse] Cannot back up unreadable triggers.json.');
    }
  }
  throw new Error('Automation rules file is unreadable');
}

/** 无副作用的读(HTTP 前置读用):解析不了也不改名备份,返回 undefined = 不知道。 */
export async function peekTriggers(): Promise<MuseTrigger[] | undefined> {
  try { return await loadTriggersStrict(); } catch { return undefined; }
}

/** 带模板来源的规则,插件代码(ensure 重放 / 引擎插件 SDK 的 save、remove)一律不许动。 */
export const TEMPLATE_RULE_LOCKED = "This rule was turned on from a plugin template; the plugin's code can't change or remove it";
export const sameTemplate = (a: TriggerOrigin | undefined, b: TriggerOrigin | undefined): boolean =>
  !!a && !!b && a.kind === 'plugin-template' && b.kind === 'plugin-template' && a.plugin === b.plugin && a.key === b.key;
/** 同一个来源:同一份插件模板,或同一个商店条目(一个来源只落一条规则)。 */
export const sameOrigin = (a: TriggerOrigin | undefined, b: TriggerOrigin | undefined): boolean =>
  sameTemplate(a, b) || (!!a && !!b && a.kind === 'market' && b.kind === 'market' && a.itemId === b.itemId);

// 全部 read-modify-write 走同一条 promise 链:upsert/remove/markFired 都是整文件回写,
// 进程内并发交错(tick 评估写回 × HTTP/工具保存)会互相丢更新。
let writeChain: Promise<unknown> = Promise.resolve();
function withTriggersLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeChain.then(fn, fn);
  writeChain = next.then(() => undefined, () => undefined);
  return next;
}

export async function saveTriggers(list: MuseTrigger[]): Promise<void> {
  const dir = join(agentsDir(), MUSE_AGENT_SLUG);
  await fs.mkdir(dir, { recursive: true });
  // tmp+rename 原子落位:进程中途死掉不会留下半截 JSON。
  const tmp = join(dir, `.triggers.json.tmp-${process.pid}`);
  await fs.writeFile(tmp, JSON.stringify(list, null, 2), 'utf8');
  await fs.rename(tmp, triggersFile());
}

export async function removeTrigger(id: string, opts: { refuseTemplate?: boolean } = {}): Promise<boolean> {
  return withTriggersLock(async () => {
    const list = opts.refuseTemplate ? await loadTriggersStrict() : await loadTriggers();
    if (opts.refuseTemplate && list.find((t) => t.id === id)?.origin) throw new Error(TEMPLATE_RULE_LOCKED);
    const next = list.filter((t) => t.id !== id);
    if (next.length === list.length) return false;
    await saveTriggers(next);
    return true;
  });
}

/** 触发后写回 lastFiredAt(仅在动作真正执行后调用);event_seen 规则一并写回消费游标。 */
export const triggerEpoch = (t: MuseTrigger): string => JSON.stringify([t.createdAt, t.cond]);

export async function markTriggersFired(ids: string[], at = new Date(), cursors?: Record<string, EventCursor>, epochs?: ReadonlyMap<string, string>): Promise<void> {
  if (!ids.length) return;
  await withTriggersLock(async () => {
    const list = await loadTriggers();
    const iso = at.toISOString();
    let changed = false;
    for (const t of list) {
      // A long drafting step can finish after the user has replaced the schedule on this id.
      if (!ids.includes(t.id) || (epochs?.has(t.id) && epochs.get(t.id) !== triggerEpoch(t))) continue;
      changed = true;
      t.lastFiredAt = iso;
      if (cursors?.[t.id]) t.lastEventCursor = cursors[t.id];
      if (t.maxPerDay) {
        const day = localDayKey(at);
        t.firedDay = { day, n: t.firedDay?.day === day ? t.firedDay.n + 1 : 1 };
      }
      if (t.cond?.type === 'at') t.enabled = false; // 一次性:触发即熄(留痕;改期+启用即复用)
    }
    if (changed) await saveTriggers(list);
  });
}

/** markTriggersFired 会改掉的几格,标记之前的样子。 */
export interface TriggerMark { epoch: string; enabled: boolean; lastFiredAt: string | null; lastEventCursor?: EventCursor; firedDay?: { day: string; n: number } }
/** 把一次触发退回(额度用完、什么都没做的那一轮,museQuota.ts):只动触发条件没改过、标记还是那一次写的规则。
 *  一次性规则触发即熄,一并开回来;用户或引擎停用过的(有 disabledBy / disabledReason)不开。 */
export async function restoreTriggers(marks: Record<string, TriggerMark>, firedAt: string): Promise<void> {
  if (!Object.keys(marks).length) return;
  await withTriggersLock(async () => {
    const list = await loadTriggersStrict(); // 读不出 = 不知道:抛,留着下次再退
    let changed = false;
    for (const t of list) {
      const was = Object.hasOwn(marks, t.id) ? marks[t.id] : undefined;
      if (!was || was.epoch !== triggerEpoch(t) || t.lastFiredAt !== firedAt) continue;
      changed = true;
      t.lastFiredAt = was.lastFiredAt;
      if (was.lastEventCursor) t.lastEventCursor = was.lastEventCursor; else delete t.lastEventCursor;
      if (was.firedDay) t.firedDay = was.firedDay; else delete t.firedDay;
      if (t.cond?.type === 'at' && was.enabled && !effectiveDisabledBy(t)) t.enabled = true;
    }
    if (changed) await saveTriggers(list);
  });
}

export const MAX_TRIGGERS = 50;

function resolveTriggerPath(raw: string, cwd?: string): string {
  let p = raw.trim();
  if (p.startsWith('~/') || p === '~') p = path.join(os.homedir(), p.slice(1));
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(cwd || process.cwd(), p);
}

/** 校验入参(manage_automation 工具与 HTTP 路由共用;snake_case 键对齐工具参数)。 */
export interface TriggerInput {
  id?: unknown;
  desc?: unknown;
  cond_type?: unknown;
  path?: unknown;
  n?: unknown;
  match?: unknown;
  time?: unknown;
  datetime?: unknown;
  time_zone?: unknown;
  interval?: unknown;
  event?: unknown;
  vault?: unknown;
  column_id?: unknown;
  /** db_changed + cell_changed:多列监听(与 column_id 取并集;任一变化即命中)。 */
  column_ids?: unknown;
  equals?: unknown;
  /** db_changed:附加条件数组(见 DbWhere);snake_case 入参里本键无需改名。 */
  where?: unknown;
  prompt?: unknown;
  cooldown_hours?: unknown;
  agent_slug?: unknown;
  enabled?: unknown;
  actions?: unknown;
  /** 新触发源的参数(按注册表校验)。 */
  params?: unknown;
  only?: unknown;
  max_per_day?: unknown;
  observe?: unknown;
}

export interface ValidatedTrigger {
  desc: string;
  cond: MuseTriggerCond;
  prompt?: string;
  cooldownHours: number;
  agentSlug?: string;
  enabled: boolean;
  /** undefined=未提交(更新时保留旧值);null=显式清空;数组=设置。 */
  actions?: ActionSpec[] | null;
  /** 同 actions:undefined=保留,null=清空(老客户端的整量 upsert 不带这两个键,不能抹掉)。 */
  only?: TriggerOnly | null;
  maxPerDay?: number | null;
  /** undefined=保留(启停开关和插件 ensure 的重放都不带这个键)。 */
  observe?: boolean;
}

/** 一次性和手动规则没有观察:前者命中一次就结束,后者本来就要人点。 */
export const canObserve = (cond: Pick<MuseTriggerCond, 'type'>): boolean => cond.type !== 'at' && cond.type !== 'manual';

const MAX_WHERE = 10;
/** where 入参:缺席/null → 无;数组 → 逐条校验(≤10 条,column 非空 ≤200,op 白名单,eq/ne 的 value ≤200)。 */
function parseWhereInput(raw: unknown): { ok: true; value: DbWhere[] | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) return { ok: false, error: 'where 须为数组' };
  if (!raw.length) return { ok: true, value: undefined }; // 空数组视同没有(否则 cond 每次「变化」重置游标)
  if (raw.length > MAX_WHERE) return { ok: false, error: `where 最多 ${MAX_WHERE} 条` };
  const out: DbWhere[] = [];
  for (const w of raw as any[]) {
    const column = String(w?.column ?? '').trim().slice(0, 200);
    const op = String(w?.op ?? '') as DbWhere['op'];
    if (!column) return { ok: false, error: 'where 每条需要 column(列 id/列名)' };
    if (!DB_WHERE_OPS.includes(op)) return { ok: false, error: `where 的 op 须为 ${DB_WHERE_OPS.join('/')}` };
    if (op === 'eq' || op === 'ne') out.push({ column, op, value: String(w?.value ?? '').slice(0, 200) });
    else out.push({ column, op });
  }
  return { ok: true, value: out };
}

/** cell_changed 监听列上限(与 where 同档;一条规则盯整张表不是「监听」是「轮询」)。 */
export const MAX_WATCH_COLS = 10;
/** column_id + column_ids → 归一列 id 列表:trim、去空、去重、**排序**(upsert/路由按 JSON 比对 cond,
 *  桌面勾选顺序不同的同一集合若不排序会被当成 cond 变了 → 平白丢游标重播种)。 */
function parseColumnIds(single: unknown, multi: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  if (multi !== undefined && multi !== null && !Array.isArray(multi)) return { ok: false, error: 'column_ids 须为列 id 数组' };
  const raw = [single, ...((multi as unknown[] | null | undefined) ?? [])];
  const out: string[] = [];
  for (const x of raw) {
    const id = String(x ?? '').trim().slice(0, 200);
    if (id && !out.includes(id)) out.push(id);
  }
  if (!out.length) return { ok: false, error: 'cell_changed 需要 column_id 或 column_ids(列 id,不是列名——列随时能改名)' };
  if (out.length > MAX_WATCH_COLS) return { ok: false, error: `column_ids 最多 ${MAX_WATCH_COLS} 列` };
  out.sort();
  return { ok: true, value: out };
}

/**
 * 纯校验(不查 agent 名册——slug 存在性由调用方各自验,避免此模块依赖注册表加载)。
 * agentSlug 规则 cooldown 下限 1h:agent 自动运行会写 agent.edit 活动行,event_seen 匹配到
 * 自己改的文件会形成自激回路,冷却是唯一护栏。
 */
export function validateTriggerInput(input: TriggerInput, opts: { cwd?: string; allowToolCall?: boolean; vaultPath?: string } = {}):
  | { ok: true; value: ValidatedTrigger }
  | { ok: false; error: string } {
  const desc = String(input.desc || '').trim().slice(0, 200);
  if (!desc) return { ok: false, error: 'desc 必填(一句人话描述盯什么)' };
  const condType = String(input.cond_type || '');
  const src = getTriggerSource(condType);
  let cond: MuseTriggerCond;
  if (src) {
    const pc = src.parse(input, opts);
    if (!pc.ok) return pc;
    cond = pc.cond;
  } else if (/^plugin:/.test(condType) && input.params && typeof input.params === 'object') {
    // 插件卸载后规则还在:启停是整量 upsert,校验不许挡(关规则永远不许被挡住),原样留着,插件回来即恢复。
    cond = { type: condType as `plugin:${string}`, params: input.params as Record<string, string | number> };
  } else {
    return { ok: false, error: `cond_type 须为 ${listTriggerSources().map((x) => x.id).join('/')}` };
  }
  let agentSlug = String(input.agent_slug || '').trim() || undefined;
  if (agentSlug === MUSE_AGENT_SLUG) agentSlug = undefined; // 'muse' 归一为缺省=老路
  const pa = parseActionsInput(input.actions, !!opts.allowToolCall);
  if (!pa.ok) return pa;
  const actions = pa.value;
  if (actions?.length && agentSlug) return { ok: false, error: 'actions 与 agent_slug 互斥(动作链里用 agent_run 步骤指定执行者)' };
  // 含 LLM run 的规则(动作链 agent_run 或旧式 agentSlug)冷却下限 1h——自激回路唯一硬护栏;
  // 纯直执链(notify/tool_call)0 token,放宽到 15min。
  const hasLLM = !!agentSlug || !!actions?.some(actionRunsAgent);
  const rawCd = Number(input.cooldown_hours);
  // db_changed 纯动作链(0 token,逐行事件):默认 0、下限 0(与 manual 同档)——它是按行触发的,
  // 冷却只会把「加了 3 行」吞成「每天处理 1 行」。显式传 0 必须认(`>= 0`,否则回落 24)。
  const pureDbChain = cond.type === 'db_changed' && !hasLLM && !!actions?.length;
  let cooldownHours = pureDbChain
    ? (Number.isFinite(rawCd) && rawCd >= 0 ? Math.min(24 * 30, rawCd) : 0)
    : (Number.isFinite(rawCd) && rawCd > 0 ? Math.min(24 * 30, rawCd) : src?.defaultCooldownHours ?? 24);
  if (hasLLM) cooldownHours = Math.max(1, cooldownHours);
  else if (actions?.length && !pureDbChain) cooldownHours = Math.max(0.25, cooldownHours);
  if (cond.type === 'manual') {
    // 用户点一次跑一次;冷却会把第二次点击静默吞成「没反应」。防重入由服务端单飞锁负责,不是冷却。
    cooldownHours = 0;
  } else if (src?.timed) {
    // 定时类自带节奏(at 一次性/every 锚点算术/daily_at 每日钉锚),cooldown 反而会吞触发
    // (如 every 30m × cooldown 24h;daily_at × 24h 会把"每天"吞成隔天)。evaluate 侧同款豁免兜存量。
    cooldownHours = 0;
    if (hasLLM && cond.type === 'every' && (parseEveryInterval(cond.interval) ?? 0) < 3600_000) {
      return { ok: false, error: 'agent 动作的 every 下限 1h(无人值守自激护栏)' };
    }
  }
  const po = parseOnlyInput(input.only);
  if (!po.ok) return po;
  const pm = parseMaxPerDay(input.max_per_day);
  if (!pm.ok) return pm;
  // 模型传来的字符串不能被读成 false:那会把本该观察的规则直接转成启用。
  if (input.observe != null && typeof input.observe !== 'boolean') return { ok: false, error: 'observe must be true or false' };
  if (input.observe === true && !canObserve(cond)) return { ok: false, error: 'observe is not available for one-time (at) or manual rules' };
  return {
    ok: true,
    value: {
      desc,
      cond,
      prompt: String(input.prompt || '').trim().slice(0, 500) || undefined,
      cooldownHours,
      agentSlug,
      enabled: input.enabled === undefined ? true : !!input.enabled,
      actions,
      ...(po.value !== undefined ? { only: po.value } : {}),
      ...(pm.value !== undefined ? { maxPerDay: pm.value } : {}),
      ...(typeof input.observe === 'boolean' ? { observe: input.observe } : {}),
    },
  };
}

/** only 入参:缺席 → 保留;null / 空 → 清空。小时 0–24 整数,星期 0–6 去重排序(排序让整量 upsert 的 JSON 稳定)。 */
function parseOnlyInput(raw: unknown): { ok: true; value: TriggerOnly | null | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'only must be an object' };
  const o = raw as { hours?: any; weekdays?: any };
  const out: TriggerOnly = {};
  if (o.hours !== undefined && o.hours !== null) {
    const [start, end] = [Number(o.hours.start), Number(o.hours.end)];
    const ok = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 24;
    if (!ok(start) || !ok(end)) return { ok: false, error: 'only.hours needs start and end (integers 0-24)' };
    out.hours = { start, end };
  }
  if (o.weekdays !== undefined && o.weekdays !== null) {
    if (!Array.isArray(o.weekdays) || o.weekdays.some((d: unknown) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6)) {
      return { ok: false, error: 'only.weekdays must be integers 0-6 (0=Sunday)' };
    }
    if (o.weekdays.length) out.weekdays = [...new Set<number>(o.weekdays)].sort((a, b) => a - b);
  }
  return { ok: true, value: Object.keys(out).length ? out : null };
}

function parseMaxPerDay(raw: unknown): { ok: true; value: number | null | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null || raw === 0) return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 50) return { ok: false, error: 'max_per_day must be an integer 1-50' };
  return { ok: true, value: n };
}

/**
 * 「谁把它关的」的**有效**取值:`disabledBy` 缺席但 `disabledReason` 有值 = 升级前(2026-09-02 之前)
 * 由引擎停用的存量规则 —— 那时还没有 disabledBy 这一位,但 disabledReason 只有引擎写得出来。
 * 判据写在这里而不是内联,是因为读端(blockedEnable)与将来任何「这条刹车谁能松」的判断必须同一口径。
 * 只读推导,**不回填字段**:回填要整文件落盘一次,而存量形状本来就该在用户显式启用时被清掉。
 */
export function effectiveDisabledBy(t: Pick<MuseTrigger, 'disabledBy' | 'disabledReason'>): TriggerDisabledBy | undefined {
  return t.disabledBy ?? (t.disabledReason ? 'engine' : undefined);
}

/** 插件种子规则的 id 形态:`plugin:<插件id>:<key>`,两段都只许 [a-z0-9-]。 */
export const PLUGIN_TRIGGER_ID_RE = /^plugin:[a-z0-9-]+:[a-z0-9-]+$/;
export const isPluginTriggerId = (id: string): boolean => id.startsWith('plugin:');

const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  : JSON.stringify(v ?? null);

/**
 * 规则内容的版本指纹(D28):构建器打开时拿到、保存时带回,这期间 Muse、引擎自动停用或另一个窗口改过就对不上。
 * 只算可编辑的内容和启停状态;lastFiredAt、游标、观察计数这类运行时簿记不算 —— 规则照常触发不会让编辑器报冲突。
 */
export function triggerRev(t: MuseTrigger): string {
  const { desc, cond, prompt, cooldownHours, enabled, observe, agentSlug, actions, only, maxPerDay, disabledReason } = t;
  return createHash('sha1').update(canonical({ desc, cond, prompt, cooldownHours, enabled, observe: !!observe, agentSlug, actions, only, maxPerDay, disabledReason })).digest('hex').slice(0, 16);
}

/** 「内容」八项(desc / cond / prompt / cooldownHours / agentSlug / actions / only / maxPerDay)的规范串;null 与缺席同义。
 *  「用户改过」(edited)按它比:只翻开关、观察、运行时簿记都不算改。 */
export type TriggerContent = Pick<MuseTrigger, 'desc' | 'cond' | 'prompt' | 'cooldownHours' | 'agentSlug'> & { actions?: ActionSpec[] | null; only?: TriggerOnly | null; maxPerDay?: number | null };
export function triggerContentKey(t: TriggerContent): string {
  const { desc, cond, prompt, cooldownHours, agentSlug, actions, only, maxPerDay } = t;
  return canonical({ desc, cond, prompt: prompt || undefined, cooldownHours, agentSlug, actions: actions ?? undefined, only: only ?? undefined, maxPerDay: maxPerDay ?? undefined });
}

/** 把内容写到 cur 上(upsert 与模板同步 / 重置共用)。actions / only / maxPerDay:undefined = 保留,null = 清空。 */
function assignContent(cur: MuseTrigger, v: TriggerContent): void {
  cur.desc = v.desc;
  cur.cond = v.cond;
  cur.prompt = v.prompt;
  cur.cooldownHours = v.cooldownHours;
  cur.agentSlug = v.agentSlug;
  // actions 缺席=保留(旧客户端启停翻转是整量 upsert,不带此键——不加保留会把动作链抹掉,saveAgent 同款教训);
  // null=显式清空;数组=覆写。
  if (v.actions !== undefined) cur.actions = v.actions ?? undefined;
  if (v.only !== undefined) cur.only = v.only ?? undefined;
  if (v.maxPerDay !== undefined) {
    cur.maxPerDay = v.maxPerDay ?? undefined;
    if (!cur.maxPerDay) delete cur.firedDay;
  }
}

/** cond 实质变化 = 触发语义换了:重置触发状态(见 upsertTrigger 头注释)。 */
function resetFireState(cur: MuseTrigger): void {
  cur.createdAt = new Date().toISOString();
  cur.lastFiredAt = null;
  cur.lastEventCursor = undefined;
}

/** 插件 ensure 不写回内容的规则:用户改过的(模板实例 ensure 根本碰不到,见 upsertTrigger)。 */
const ensureKeepsContent = (cur: MuseTrigger): boolean => !!cur.edited;

/**
 * 模板同步 / 重置:一次锁内读-改-写。`pick` 在锁内对每条带 origin 的实例调用,返回要写的新内容与新 origin,
 * null = 这条不动(用户改过、参数对不上、模板没了…… 都由调用方判)。启停、停用来源、观察、触发簿记一概不碰;
 * cond 变了照 upsert 的口径重置触发状态、先清游标再存。规则文件读不出来 → 抛错,不写。一条都没变 → 不写。
 */
export async function rewriteTemplateInstances(
  pick: (t: MuseTrigger & { origin: PluginTemplateOrigin }) => { content: TriggerContent; origin: PluginTemplateOrigin; clearEdited?: boolean } | null,
): Promise<MuseTrigger[]> {
  return withTriggersLock(async () => {
    const list = await loadTriggersStrict();
    const changed: MuseTrigger[] = [];
    const condChangedIds: string[] = [];
    for (const t of list) {
      if (!t.origin || t.origin.kind !== 'plugin-template') continue;
      const r = pick(t as MuseTrigger & { origin: PluginTemplateOrigin });
      if (!r) continue;
      // 观察中的规则换成不能观察的条件 = 等于替用户转正;引擎绝不自动转正,这条不动。
      if (t.observe && !canObserve(r.content.cond)) continue;
      const condChanged = JSON.stringify(t.cond) !== JSON.stringify(r.content.cond);
      if (condChanged) { resetFireState(t); condChangedIds.push(t.id); }
      assignContent(t, r.content);
      t.origin = r.origin;
      if (r.clearEdited) delete t.edited;
      changed.push(t);
    }
    if (!changed.length) return [];
    if (condChangedIds.length) await dropCursors(condChangedIds).catch(() => {});
    await saveTriggers(list);
    return changed;
  });
}

// ── 插件暂停账(2026-12-19):哪些插件此刻被停用、每个插件见过的最大操作代次 seq。和 triggers.json 同目录的小文件。
// 读不出来(坏 JSON / 读错)= 不知道:抛错,调用方失败、不写回;文件不存在 = 没有插件被停用。
// 每项 { plugin, seq, paused }:resume 把 paused 置 false 但留着 seq(高水位),这样之后到达的旧 pause 照样认得出是旧的。
export interface PluginPauseEntry { plugin: string; seq: number; paused: boolean }
export const pluginPausesFile = (): string => join(agentsDir(), MUSE_AGENT_SLUG, 'plugin-pauses.json');
export async function loadPluginPausesStrict(): Promise<PluginPauseEntry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(pluginPausesFile(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const arr: unknown = JSON.parse(raw);
  if (!Array.isArray(arr) || arr.some((e) => !e || typeof e.plugin !== 'string' || typeof e.seq !== 'number' || !Number.isFinite(e.seq) || typeof e.paused !== 'boolean')) {
    throw new Error('Plugin pause list is unreadable');
  }
  return arr as PluginPauseEntry[];
}
async function savePluginPauses(list: PluginPauseEntry[]): Promise<void> {
  const dir = join(agentsDir(), MUSE_AGENT_SLUG);
  await fs.mkdir(dir, { recursive: true });
  const tmp = join(dir, `.plugin-pauses.json.tmp-${process.pid}`);
  await fs.writeFile(tmp, JSON.stringify(list, null, 2), 'utf8');
  await fs.rename(tmp, pluginPausesFile());
}
/** 此刻被停用的插件(严格读;读不出抛错)。 */
export async function pausedPlugins(): Promise<Set<string>> {
  return new Set((await loadPluginPausesStrict()).filter((e) => e.paused).map((e) => e.plugin));
}
export class StalePluginSeq extends Error { constructor() { super('stale-seq'); } }

/**
 * 插件停用 / 启用时只翻模板实例的开关(按 origin.plugin,含 w- id 的),一次锁内先记账再改规则:
 * pause:暂停账里记上 { plugin, seq, paused:true },把**此刻开着的**实例关掉并记 pausedByPlugin(不记 disabledBy);
 * resume:账上置 paused:false,只开回带 pausedByPlugin、没被引擎 / 用户认领停用的,清掉这一位,先清游标(停用期间攒的不一次打出去)。
 * seq 小于这个插件见过的最大值 → 抛 StalePluginSeq,什么都不写(界面按「旧操作」销账)。相等 = 同一次操作重放,照做。
 * 账写成了、规则没写成(中途失败):界面留墓碑重放同一 seq,再做一遍。不整量重存规则内容。
 */
export async function setTemplateInstancesEnabled(plugin: string, on: boolean, seq: number = Date.now()): Promise<string[]> {
  return withTriggersLock(async () => {
    const pauses = await loadPluginPausesStrict();
    const list = await loadTriggersStrict();
    const prev = pauses.find((e) => e.plugin === plugin);
    if (prev && seq < prev.seq) throw new StalePluginSeq();
    const nextPauses = [...pauses.filter((e) => e.plugin !== plugin), { plugin, seq, paused: !on }];
    if (!prev || prev.seq !== seq || prev.paused !== !on) await savePluginPauses(nextPauses);
    const mine = (t: MuseTrigger): boolean => t.origin?.kind === 'plugin-template' && t.origin.plugin === plugin;
    const hit = list.filter((t) => mine(t) && (on ? !!t.pausedByPlugin : t.enabled));
    if (!hit.length) return [];
    const reopen = on ? hit.filter((t) => !t.enabled && !effectiveDisabledBy(t)) : [];
    if (reopen.length) await dropCursors(reopen.map((t) => t.id)).catch(() => {});
    for (const t of hit) {
      if (on) {
        if (reopen.includes(t)) t.enabled = true;
        delete t.pausedByPlugin;
      } else {
        t.enabled = false;
        t.pausedByPlugin = true;
        delete t.disabledBy;
      }
    }
    await saveTriggers(list);
    return (on ? reopen : hit).map((t) => t.id);
  });
}

/**
 * 只改一条模板实例的开关(设置页「自动化」组的开关;actor:'user' 语义):锁内核对规则在、来源是这个插件的这份模板,
 * 只动 enabled 与停用归属,不碰内容、不记 edited;规则不在了 / 对不上 → { ok:false, gone|mismatch },不重建。
 * 插件此刻被停用时「打开」落成 enabled:false + pausedByPlugin(插件启用后生效)。
 */
export async function setTemplateInstanceEnabled(id: string, plugin: string, key: string, on: boolean):
  Promise<{ ok: true; trigger: MuseTrigger } | { ok: false; error: 'gone' | 'mismatch' }> {
  return withTriggersLock(async () => {
    const list = await loadTriggersStrict();
    const t = list.find((x) => x.id === id);
    if (!t) return { ok: false as const, error: 'gone' as const };
    if (t.origin?.kind !== 'plugin-template' || t.origin.plugin !== plugin || t.origin.key !== key) return { ok: false as const, error: 'mismatch' as const };
    const paused = on && (await pausedPlugins()).has(plugin);
    if (on && !paused) {
      if (!t.enabled) await dropCursors([t.id]).catch(() => {});
      t.enabled = true;
      delete t.disabledBy;
      delete t.disabledReason;
      delete t.pausedByPlugin;
    } else if (paused) {
      // 用户要它开着(显式打开 = 已检查过,停用原因与来源一并作废),只是插件还停着:交给插件启用时开回
      t.enabled = false;
      t.pausedByPlugin = true;
      delete t.disabledBy;
      delete t.disabledReason;
    } else {
      if (t.enabled) t.disabledBy = 'user';
      t.enabled = false;
      delete t.pausedByPlugin;
    }
    await saveTriggers(list);
    return { ok: true as const, trigger: t };
  });
}

/**
 * upsert:带 id=更新(**保留 lastFiredAt/createdAt**,否则改个描述就重置 cooldown);无 id=新建(50 条帽)。
 * 例外:cond 实质变化=触发语义换了 → 重置触发状态(createdAt=now/lastFiredAt=null/游标清)——
 * 否则把长期规则的 daily_at 改到已过时刻会按旧 createdAt 立即补发;every 改间隔也应从改动时刻重新起算。
 *
 * `allowPluginCreate`:带 id 但不存在时,id 合乎 PLUGIN_TRIGGER_ID_RE 就按该 id 新建(插件 ensure 的幂等种子)。
 * **只有 HTTP 路由传 true**;manage_automation 工具不传——否则聊天 agent 能凭空造出伪装成插件的规则,
 * 还绕过 50 条帽(这条路照样过 MAX_TRIGGERS)。
 *
 * 插件规则的「用户改过」(edited,2026-12-18 随包自动化模板):id 以 `plugin:` 开头的已有规则,这次 upsert 不是插件 ensure 的
 * 重放(actor 'plugin-ensure')、也不是插件自己存(`pluginSave`:引擎插件 SDK automation.save),且内容八项变了 → 记 edited。
 * ensure 遇到 edited → 内容一项都不写回,启停那套(blockedEnable)照旧;遇到模板实例(有 origin)→ ensure 与 SDK save 一律
 * TEMPLATE_RULE_LOCKED,不写。
 * `origin`:只是出处记录,不放行任何动作。新建时落 origin(同一模板已有实例 → instance-exists;`createEdited` 记建出来时内容已和模板不同);
 * 更新时只认同一份模板的实例,rev / params 跟上、edited 按 `createEdited` 重记、库沿用原来的。该 id 已被**没有 origin** 的规则占着,拒绝;
 * `createOnly` 时已有实例也拒绝(模板 enable 不覆盖)。带 origin 的路径一律严格读规则文件(坏文件抛错,不改名、不新建)。
 */
export async function upsertTrigger(v: ValidatedTrigger, id?: string, opts: { scheduleStamp?: string; allowPluginCreate?: boolean; actor?: UpsertActor; observeBy?: 'muse'; expectedRev?: string; originRunId?: string; pluginSave?: boolean; origin?: TriggerOrigin; createEdited?: boolean; createOnly?: boolean } = {}):
  Promise<{ ok: true; trigger: MuseTrigger; created: boolean } | { ok: false; error: string; conflict?: MuseTrigger; gone?: true; cap?: true }> {
  return withTriggersLock(async () => {
    const list = opts.origin ? await loadTriggersStrict() : await loadTriggers();
    const creationKey = !id && opts.originRunId
      ? createHash('sha256').update(canonical([opts.originRunId, v])).digest('hex') : undefined;
    const prior = creationKey && list.find(t => t.creationKey === creationKey);
    if (prior) {
      const expected: MuseTrigger = { ...v, id: prior.id, createdAt: prior.createdAt, lastFiredAt: prior.lastFiredAt,
        actions: v.actions ?? undefined, only: v.only ?? undefined, maxPerDay: v.maxPerDay ?? undefined };
      if (triggerRev(prior) !== triggerRev(expected)) return { ok: false as const, error: 'The previously created rule changed. List it before retrying.' };
      return { ok: true as const, trigger: prior, created: false };
    }
    const cur = id ? list.find((t) => t.id === id) : undefined;
    // 构建器带回的版本对不上 = 编辑期间别人改过:整条拒掉,把现在那份交回去让用户决定(比对在锁内,和写盘同一步)
    if (cur && opts.expectedRev && triggerRev(cur) !== opts.expectedRev) return { ok: false as const, error: 'trigger:conflict', conflict: cur };
    if (id && !cur) {
      if (!opts.allowPluginCreate || !isPluginTriggerId(id)) return { ok: false as const, error: `未找到规则 ${id}` };
      if (!PLUGIN_TRIGGER_ID_RE.test(id)) return { ok: false as const, error: `插件规则 id 形态须为 plugin:<插件id>:<key>(小写字母/数字/连字符):${id}` };
    }
    // 版本化更新(带 expectedRev)遇到规则已经没了:冲突,不按 id 重建(插件 id 有 allowPluginCreate 也一样)
    if (id && !cur && opts.expectedRev) return { ok: false as const, error: 'trigger:gone', gone: true };
    // 模板来源双向互斥:带 origin 的规则插件代码(ensure 重放 / SDK save)一律不许动;带 origin 来的请求只认同一份模板的实例
    if (cur?.origin && (opts.actor === 'plugin-ensure' || opts.pluginSave)) return { ok: false as const, error: TEMPLATE_RULE_LOCKED };
    if (cur && opts.origin && !cur.origin) {
      return { ok: false as const, error: isPluginTriggerId(cur.id) && opts.origin.kind === 'plugin-template' ? `The key "${opts.origin.key}" is already used by a rule the plugin's code creates` : 'This rule did not come from a plugin template' };
    }
    if (cur && opts.origin && !sameOrigin(cur.origin, opts.origin)) return { ok: false as const, error: 'This rule came from a different template' };
    // 商店来源只落在用户规则上(w-);解析处也拦,这里是锁内的最后一道
    if (opts.origin?.kind === 'market' && id && !id.startsWith('w-')) return { ok: false as const, error: 'A store automation can only be saved as a user rule (w- id)' };
    if (cur && opts.createOnly) return { ok: false as const, error: 'instance-exists', conflict: cur };
    if (!cur && opts.origin) {
      const other = list.find((t) => sameOrigin(t.origin, opts.origin));
      if (other) return { ok: false as const, error: 'instance-exists', conflict: other };
    }
    if (cur) {
      // 插件 ensure 的重放遇到用户改过的 / 模板实例:内容(连带「cond 变了」的触发状态重置与游标作废)一项都不动。
      const keepContent = opts.actor === 'plugin-ensure' && ensureKeepsContent(cur);
      const nextCond = keepContent ? cur.cond : v.cond;
      const condChanged = JSON.stringify(cur.cond) !== JSON.stringify(nextCond);
      // 停用 → 启用:停用期间攒下的全部变更**不能**在重新启用后的第一个 tick 一次引爆动作链。
      // **与规则来源无关**(从前只保护插件规则,而用户规则、以及 drain 排空封顶自动停用的规则都没保护:
      // 撞顶被停 → 用户手动启用 → 同一批积压重新跑满 → 再次撞顶 → 再次停用 = 「启用即再爆」的循环)。
      // H1(2026-09-02):插件 ensure 是**幂等重放**(每次开 App / 重载插件都把全部规则原样再发一遍),
      // 不是一次用户意图。引擎自动停用(disabledBy='engine':排空封顶断环 / 配置错误)与用户显式停用
      // (disabledBy='user')都不许被这种重放开回来 —— 否则安全闸是摆设:撞顶被停 → 下次启动开回 →
      // 再撞顶 → 再停,且 disabledReason 每次都被抹掉,用户永远看不见它曾被停、为什么停。
      // 「没人认领」的停用(disabledBy 缺席 = pluginStore 禁用插件时逐条关的)照旧开回来 ——
      // 那正是「用户重新启用插件 → 它的 setup 再 ensure 一次 → 规则复活」这条既有生命周期。
      // ⚠️ P1-2(第四轮,2026-09-02):判据不能只看 `disabledBy` —— **升级前**被引擎停用的规则形状是
      // 「enabled:false + disabledReason 有值 + disabledBy 缺席」,按上一版判据算「没人认领」,第一次插件
      // ensure 幂等重放就把断环刹车松开、disabledReason 一并抹掉:H1 要防的那件事对**每个既有安装**仍成立一次。
      // `disabledReason` 全仓只有引擎的三个入口写(disableTrigger / disableTriggers / disableTriggersWithReasons),
      // 所以「有 disabledReason 而无 disabledBy」是可靠的「升级前引擎停用」签名 —— 见 effectiveDisabledBy。
      const blockedEnable = opts.actor === 'plugin-ensure' && v.enabled && !cur.enabled && !!effectiveDisabledBy(cur);
      const wasEnabled = cur.enabled;
      const reEnabled = !cur.enabled && v.enabled && !blockedEnable;
      if (condChanged) resetFireState(cur);
      // db 快照游标作废,**真源在这儿**(从前 enabled 那条分支在 HTTP 路由里、且跑在 saveTriggers 之后:
      // 规则先上线、游标后清,中间任何一次 evaluate 都会把积压打出去)。
      // 归一已排序(parseColumnIds),勾选顺序不同不算 cond 变化,不会平白丢游标。
      // 落盘不进 triggers.json 事务:dropCursors 走 dbCursors 自己的锁链(两条链互不嵌套,不会死锁);
      // **先清游标再存规则** —— 反过来的话中途崩溃会留下「新 cond + 旧游标」这一种最坏组合。
      // 这一步只是快速路径:真正与时序无关的防线是读端的 cursorMismatch(drain 的 setCursors 会把
      // 刚删掉的键合并写回,这里删不干净;换表那类身份变化由游标自证兜住)。
      const goesLive = !!cur.observe && (v.observe === false || !canObserve(nextCond));
      if (condChanged || reEnabled || goesLive) await dropCursors([cur.id]).catch(() => {});
      const contentBefore = triggerContentKey(cur);
      if (!keepContent) assignContent(cur, v);
      if (cur.origin && opts.origin) {
        // 「换成新版」的提交(同一份模板 / 同一个商店条目,已在上面核过):rev / params 跟上,edited 按这次内容是否偏离模板重记;库沿用实例原来的
        if (cur.origin.kind === 'plugin-template' && opts.origin.kind === 'plugin-template') {
          const vault = cur.origin.vault ?? opts.origin.vault;
          cur.origin = { ...opts.origin, ...(vault ? { vault } : {}) };
        } else cur.origin = opts.origin;
        if (opts.createEdited) cur.edited = true; else delete cur.edited;
      } else if ((isPluginTriggerId(cur.id) || cur.origin?.kind === 'plugin-template') && opts.actor !== 'plugin-ensure' && !opts.pluginSave && triggerContentKey(cur) !== contentBefore) cur.edited = true;
      // ⚠️ blockedEnable:enabled / disabledReason / disabledBy **一个都不动**(证据要稳定可见);
      // desc/cond/actions/cooldown 照常更新 —— 插件升级、改规则仍然生效,只是不会自己把闸推上去。
      if (!blockedEnable) {
        cur.enabled = v.enabled;
        if (v.enabled) {
          delete cur.disabledReason; // 显式启用 = 已检查过,停用原因与来源一并作废
          delete cur.disabledBy;
        } else if (wasEnabled) {
          // 只在**真的从启用翻成停用**时记来源:已停用的规则被整量重存(构建器保存 editing.enabled=false)
          // 不许把先前的 'engine' 覆盖掉,否则一次无意义的保存就把断环刹车降级成「没人认领」。
          if (opts.actor === 'user') cur.disabledBy = 'user';
          else delete cur.disabledBy;
        }
      }
      // 插件暂停账(2026-12-19):任何这条路上的保存都不是「插件停用」→ 清掉 pausedByPlugin(用户接管开关);
      // 插件此刻停用中而这次保存要把模板实例落成开着 → 落成 enabled:false + pausedByPlugin(内容照存,插件启用后生效)
      delete cur.pausedByPlugin;
      if (cur.origin?.kind === 'plugin-template' && cur.enabled && (await pausedPlugins()).has(cur.origin.plugin)) {
        cur.enabled = false;
        cur.pausedByPlugin = true;
      }
      if (goesLive) endObservation(cur);
      else if (v.observe && !cur.observe) startObservation(cur, opts.observeBy);
      if (opts.scheduleStamp) cur.scheduleStamp = opts.scheduleStamp;
      await saveTriggers(list);
      if (goesLive) ledger.inc('daily_muse', 'rulePromoted'); // 面板 / 构建器里把观察中的规则转正
      return { ok: true as const, trigger: cur, created: false };
    }
    if (list.length >= MAX_TRIGGERS) return { ok: false as const, error: `规则已达上限(${MAX_TRIGGERS}),请先删除一些`, cap: true as const };
    const newId = id || `w-${randomUUID().slice(0, 6)}`;
    const holdForPlugin = opts.origin?.kind === 'plugin-template' && v.enabled && (await pausedPlugins()).has(opts.origin.plugin);
    // 新建也清:带 id 新建(插件 ensure 的幂等种子)可能撞上同 id 旧规则留下的游标 —— 同表同事件时
    // 读端自证认不出「换了一条规则」,会拿上一条的基线当自己的,把规则缺席期间的积压一次打出去。
    await dropCursors([newId]).catch(() => {});
    const rule: MuseTrigger = {
      id: newId,
      ...(opts.scheduleStamp && { scheduleStamp: opts.scheduleStamp }),
      ...(creationKey && { creationKey }),
      desc: v.desc,
      cond: v.cond,
      prompt: v.prompt,
      cooldownHours: v.cooldownHours,
      lastFiredAt: null,
      enabled: v.enabled && !holdForPlugin,
      ...(holdForPlugin ? { pausedByPlugin: true as const } : {}),
      createdAt: new Date().toISOString(),
      agentSlug: v.agentSlug,
      actions: v.actions ?? undefined,
      ...(v.only ? { only: v.only } : {}),
      ...(v.maxPerDay ? { maxPerDay: v.maxPerDay } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.origin && opts.createEdited ? { edited: true as const } : {}),
    };
    if (v.observe) startObservation(rule, opts.observeBy);
    list.push(rule);
    await saveTriggers(list);
    return { ok: true as const, trigger: rule, created: true };
  });
}

export class ObservationEnableRefused extends Error {}

function startObservation(t: MuseTrigger, by?: 'muse'): void {
  t.observe = true;
  t.observeSince = new Date().toISOString();
  delete t.observeReportedAt;
  if (by) t.observeBy = by; else delete t.observeBy;
}

/**
 * 转成启用:观察期还没轮到的命中不补做。表的游标由调用方先清(含 agent 的规则一轮只吃一行,余下的行还在游标外),
 * 活动行这里截断(冷却中的行没消费)。
 */
function endObservation(t: MuseTrigger): void {
  t.lastEventCursor = { ts: toActivityTs(new Date()), hash: '' };
  delete t.observe;
  delete t.observeSince;
  delete t.observeBy;
  delete t.observeReportedAt;
}

/**
 * 结果卡的三个按钮和发卡记账。读当前规则再写,放在锁里:卡可能放了好几天,规则也许已经删了或改成启用了。
 * 返回 false = 这条规则已经不在观察或被暂停了。mayEnable 在锁里判,判完到写之间规则改不了。
 */
export async function updateObservation(id: string, op: 'enable' | 'extend' | 'pause' | 'reported', mayEnable?: (t: MuseTrigger) => boolean): Promise<boolean> {
  return withTriggersLock(async () => {
    const list = await loadTriggers();
    const t = list.find((x) => x.id === id);
    if (!t?.observe || !t.enabled) return false;
    if (op === 'enable') {
      if (mayEnable && !mayEnable(t)) throw new ObservationEnableRefused();
      await dropCursors([t.id]).catch(() => {});
      endObservation(t);
    } else if (op === 'extend') startObservation(t, t.observeBy);
    else if (op === 'pause') {
      t.enabled = false;
      t.disabledBy = 'user';
    } else t.observeReportedAt = new Date().toISOString();
    await saveTriggers(list);
    if (op !== 'reported') ledger.inc('daily_muse', op === 'enable' ? 'rulePromoted' : op === 'extend' ? 'ruleExtended' : 'rulePaused');
    return true;
  });
}

/** 关停规则(tool_call 目标不可用 / 自动化环等不可恢复错误时由执行器调用;用户在面板可再启用)。
 *  `reason` 写进 disabledReason(面板展示「为什么停了」;重新启用时 upsertTrigger 清掉)。 */
export async function disableTrigger(id: string, reason?: string): Promise<void> {
  await disableTriggers([id], reason);
}

/** 批量关停(drain cap 命中时一次停一批,整文件只写一次)。 */
export async function disableTriggers(ids: string[], reason?: string): Promise<void> {
  if (!ids.length) return;
  await withTriggersLock(async () => {
    const list = await loadTriggers();
    let hit = false;
    for (const t of list) {
      if (!ids.includes(t.id) || !t.enabled) continue;
      t.enabled = false;
      t.disabledBy = 'engine'; // 引擎拉的刹车:插件 ensure 的幂等重放不许把它松开(H1)
      if (reason) t.disabledReason = reason.slice(0, 500);
      hit = true;
    }
    if (hit) await saveTriggers(list);
  });
}

/** 逐条原因不同的批量停用(评估侧的配置性错误:每条规则错的列不一样);整文件只写一次。
 *  返回真正被停用的 id(本来就停用的不重复写)。 */
export async function disableTriggersWithReasons(reasons: Record<string, string>): Promise<string[]> {
  const ids = Object.keys(reasons);
  if (!ids.length) return [];
  return withTriggersLock(async () => {
    const list = await loadTriggers();
    const done: string[] = [];
    for (const t of list) {
      if (!Object.hasOwn(reasons, t.id) || !t.enabled) continue;
      t.enabled = false;
      t.disabledBy = 'engine'; // 同上:配置错误的停用也只能由用户显式启用来解除
      t.disabledReason = String(reasons[t.id] || '').slice(0, 500);
      done.push(t.id);
    }
    if (done.length) await saveTriggers(list);
    return done;
  });
}

/**
 * 命中时带出的上下文(目前只有 db_changed 产出)。给动作里的模板变量用:
 * `{{row.名称}}` / `{{row.<列 id>}}` —— 两种键都放进 cells,列改名不至于当场失效。
 * **只服务 notify 文本与 db 单元格值**;tool_call 参数与 agent_run 提示词一律不做插值(见 runActions)。
 */
export interface TriggerContext {
  dbPath?: string;
  /** 命中行(**物化后**:lookup/formula 列已算出)。cells=字符串图给 `{{row.X}}`;typed=带类型图给 `{{= }}` 算术。 */
  row?: TriggerRow;
  /** db_row_edit 沿 rowFrom/match 落到的目标行(每个目标各自一份 ctx),给 `{{target.X}}` / `{{= {target.X} }}`。 */
  target?: TriggerRow;
}
export interface TriggerRow {
  id: string;
  cells: Record<string, string>;
  typed?: Record<string, CellValue>;
}

export interface EvaluateEnv {
  now?: Date;
  /** 活动日志行(event_seen 数据源;调用方给近窗口行,规则内再按 lastFiredAt 过滤)。 */
  activityLines?: string[];
  /** 文件非空白字符数;不存在/不可读 → null。测试可注入。 */
  readFileChars?: (path: string) => Promise<number | null>;
  /** 出参:event_seen 命中规则的新消费游标(调用方随 markTriggersFired 写回)。 */
  outCursors?: Record<string, EventCursor>;
  /** db_changed:当前 vault 根(与规则里钉的 vault 不一致就整条跳过)。 */
  currentVault?: string | null;
  /** db_changed:读一张表;**不存在 → null,坏了(JSON/结构/权限)→ 抛**(amadeusDb.readDbOrNull 口径)。测试注入假表。
   *  主表 null = 表没了,静默跳过(面板另有提示);lookup 依赖表 null 或抛 = 依赖失败,该规则本轮跳过、不推游标(见 preloadLookupDbs)。 */
  readDbFile?: (vaultRelPath: string) => Promise<DbLike | null>;
  /** db_changed:入参游标表(triggerId → 游标)。 */
  dbCursors?: Record<string, DbCursor>;
  /** db_changed 出参:**无论是否命中**都要写回的新游标(不写回=下一轮拿旧快照重复比对)。 */
  outDbCursors?: Record<string, DbCursor>;
  /** 出参:命中规则的上下文 —— **该规则最后一次命中**(老消费者/老测试用;逐 hit 的完整列表在 outHits)。 */
  outContexts?: Record<string, TriggerContext>;
  /** 出参:逐命中一条(同一规则多行命中就有多条,顺序与返回的 fired 数组一致;非 db 规则也占一条、ctx 为 {})。 */
  outHits?: Array<{ id: string; ctx: TriggerContext }>;
  /** 公式 today() 的值(测试注入);缺 = 本机当天。 */
  today?: string;
  /** 出参:**配置性**错误(TriggerConfigError)的规则 id → 原因。调用方据此停用 + 写 disabledReason;
   *  暂时性错误(库不符/表读炸/lookup 依赖表缺/where 列按名解析不到)**绝不**进这里。 */
  outIssues?: Record<string, string>;
  /** 出参:**暂时性**状态位(H3)规则 id → 人读原因。**不停用**,只让面板看得出「它为什么不动」。
   *  从前这些情况一律静默 continue / 只进引擎日志:规则显示「已启用」却一次都不评估,用户零信号。 */
  outNotices?: Record<string, string>;
  /** 单规则评估失败的留痕(缺 = 不打)。 */
  log?: (msg: string) => void;
  /** 电脑历史开关(测试注入;缺 = 现读 state.json + 桌面配置两道闸)。 */
  computerHistoryOn?: boolean;
  /** 电脑历史信号(测试注入;缺 = readChSignals)。 */
  readChSignals?: (from: number, to: number) => Promise<ChSignal[] | null>;
  /** 信号的版本(测试注入;缺 = chSignalsVersion)。 */
  chSignalsVersion?: () => string;
  /** 日历事件(测试注入;缺 = 现读本机库)。 */
  calendarEvents?: () => Promise<CalendarEventHit[]>;
}

/** 评估只需要表的这一点结构(避免 museTriggers 依赖引擎的 db 模块,单测好注入)。
 *  列只强制 id/name;计算列物化(materializeRow)会读 type/formula/lookup* 等可选字段,缺=当文本列。 */
export interface DbLike {
  source?: { folder: string };
  columns: DbLikeColumn[];
  rows: { id: string; cells: Record<string, unknown> }[];
}
export type DbLikeColumn = Pick<DbColumn, 'id' | 'name'> & Partial<DbColumn>;

/** 单元格值 → 游标比对串(数组按序 join('');null/undefined 一律空串)。**游标 key 的唯一口径**:cursorFor 播种、评估比对、
 *  自游标合并(automationDbAction 的 touch.edited.key)三处必须同一函数 —— amadeusDb.cellKey 用 \u0001 拼数组,
 *  拿它当游标 key 会让多值列的自写在下一轮被当成别人的改动(自触发一次)。 */
export function cellKeyOf(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.join('');
  return String(v);
}

/** 模板/where 用的单元格字符串:数组按 `', '` 拼(与渲染层展示同形,且 coerceCell 按 `,` 拆回得来——
 *  `{{row.配件}}` 写进多选关联列要能原样回去;cursor 比对用的 cellKeyOf 仍按 '' 拼,两者别混)。 */
function cellTextOf(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.join(', ');
  return String(v);
}

/** 行 → 模板变量可读映射(列 id 与列名两种键都放)。`cells` 应是物化后的(见 materializeRow)。 */
function rowVars(db: DbLike, cells: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of db.columns) {
    const v = cellTextOf(cells?.[c.id]);
    out[c.id] = v;
    if (c.name) out[c.name] = v;
  }
  return out;
}

/** 行 → 带类型图(列 id 与列名两种键;给 `{{= }}` 算术,数字列保持 number)。 */
function rowTyped(db: DbLike, cells: Record<string, unknown>): Record<string, CellValue> {
  const out: Record<string, CellValue> = {};
  for (const c of db.columns) {
    const raw = cells?.[c.id];
    const v: CellValue = raw === undefined ? null : (raw as CellValue);
    out[c.id] = v;
    if (c.name) out[c.name] = v;
  }
  return out;
}

/** DbLike → dbLookup/dbFormula 要的 DbFile 形状(缺 type 当文本列;version/name 只是占位,不落盘)。 */
function asDbFile(db: DbLike): DbFile {
  return { version: 1, name: '', columns: db.columns.map((c) => ({ type: 'text', ...c })), rows: db.rows as DbRow[] };
}

/** 列 id 或列名 → 列(与 amadeusDb.resolveColumn 同口径:先 id 逐字,再列名 trim+lowercase;找不到/两列同名 → 抛)。
 *  where 的 column 与 db_row_edit 的 rowFrom 都经这里解析——两处都是「解析不到就是规则错误」,绝不折成空串。 */
export function resolveLikeColumn(db: DbLike, idOrName: string): DbLikeColumn {
  const byId = db.columns.find((c) => c.id === idOrName);
  if (byId) return byId;
  const want = String(idOrName).trim().toLowerCase();
  const hit = db.columns.filter((c) => String(c.name || '').trim().toLowerCase() === want);
  if (!hit.length) throw new Error(`column "${idOrName}" not found (have: ${db.columns.map((c) => c.name).join(', ')})`);
  if (hit.length > 1) throw new Error(`column name "${idOrName}" is ambiguous (${hit.length} columns share it) — use the column id`);
  return hit[0];
}

/** 一张表的 lookup 列会读到的其它表路径(反向:refDb;正向:lookupRel 指向的 rowlink 列的 refDb)。 */
export function lookupDepPaths(db: DbLike): string[] {
  const out = new Set<string>();
  for (const c of db.columns) {
    if (c.type !== 'lookup') continue;
    if (isBackLookup(c as DbColumn)) { if (c.refDb) out.add(c.refDb); continue; }
    const rel = db.columns.find((x) => x.id === c.lookupRel && x.type === 'rowlink');
    if (rel?.refDb) out.add(rel.refDb);
  }
  return [...out];
}

/**
 * 把 lookup 依赖的表读进缓存(一次评估/一次动作内共用)。**失败即关**:任一依赖读不到(null=不存在)或读炸(抛)
 * → 抛错(消息含路径),调用方整条规则/整步动作跳过。从前折成 null 会让 lookup 全空、公式算成 0、where 据此误判,
 * 然后事件被当成已消费——那是静默丢事件,不是「宽容」。
 */
export async function preloadLookupDbs(
  db: DbLike,
  readDb: (vaultRelPath: string) => Promise<DbLike | null>,
  cache: Map<string, DbLike | null> = new Map(),
): Promise<Map<string, DbLike | null>> {
  for (const p of lookupDepPaths(db)) {
    if (cache.has(p)) continue;
    let dep: DbLike | null;
    try {
      dep = await readDb(p);
    } catch (e: any) {
      throw new Error(`lookup dependency "${p}" failed to load: ${e?.message || e}`);
    }
    if (!dep) throw new Error(`lookup dependency "${p}" not found`);
    cache.set(p, dep);
  }
  return cache;
}

/**
 * 物化一行(同步版):先 lookup(沿关联取值/反向 rollup)后 formula(公式能引用 lookup 结果),
 * 返回「磁盘 cells + 计算列」合并图。`getDb` 由 preloadLookupDbs 的缓存兜(缺 = null → lookup 得空)。
 * 与渲染层 DatabaseEmbed compRows 同一份 contracts/db 下的 lookup 和 formula,两端算出来的必须一致。
 */
export function materializeRowSync(
  db: DbLike,
  row: { id: string; cells: Record<string, unknown> },
  getDb: (vaultRelPath: string) => DbLike | null,
  opts: { today?: string } = {},
): Record<string, CellValue> {
  const file = asDbFile(db);
  const r: DbRow = { id: row.id, cells: (row.cells ?? {}) as Record<string, CellValue> };
  const get = (p: string): DbFile | null => { const d = getDb(p); return d ? asDbFile(d) : null; };
  const lookups = computeRowLookups(file, r, get, opts);
  const merged: Record<string, CellValue> = { ...r.cells, ...lookups };
  const formulas = evalRowFormulas(file.columns, merged, opts);
  return { ...merged, ...formulas };
}

/** 物化一行(异步版:自己读依赖表;依赖表缺/坏 → 抛,见 preloadLookupDbs)。 */
export async function materializeRow(
  db: DbLike,
  row: { id: string; cells: Record<string, unknown> },
  readDb: (vaultRelPath: string) => Promise<DbLike | null>,
  opts: { today?: string } = {},
): Promise<Record<string, CellValue>> {
  const cache = await preloadLookupDbs(db, readDb);
  return materializeRowSync(db, row, (p) => cache.get(p) ?? null, opts);
}

/** 物化后的行 → 触发上下文里的行(cells 字符串图 + typed 带类型图)。 */
export function triggerRowOf(db: DbLike, rowId: string, materialized: Record<string, unknown>): TriggerRow {
  return { id: rowId, cells: rowVars(db, materialized), typed: rowTyped(db, materialized) };
}

type DbChangedCond = Extract<MuseTriggerCond, { type: 'db_changed' }>;

/** cell_changed 实际监听的列 id:columnIds ∪ columnId,去重保序(手改过的规则文件可能只带其中一个键)。 */
export function watchedCols(c: DbChangedCond): string[] {
  const out: string[] = [];
  for (const raw of [...(Array.isArray(c.columnIds) ? c.columnIds : []), c.columnId]) {
    const id = String(raw ?? '').trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * **配置性**评估错误(与暂时性错误分开):规则本身写错了,重试多少次都是同一个结果 ——
 * 监听列被删 / 监听列不落盘 / where 引用的列无效。drain 拿到它 → 停用规则 + 写 disabledReason,
 * 用户在面板上看得见(从前只进 env.log,规则永久冻死而用户侧零信号)。
 * ⚠️ 暂时性错误(表读炸、lookup 依赖表缺)**绝不**用这个类:那些下一轮可能自己就好了,停用是误伤。
 * 已知取舍:插件若把「删列 + 加列」拆成两次 mutateDb,恰好夹住一个 tick 会被停用;插件 ensure
 * 下一次会以 enabled:true 重新 upsert(顺带清 disabledReason + 重播种),自愈。
 */
export class TriggerConfigError extends Error {
  constructor(message: string) { super(message); this.name = 'TriggerConfigError'; }
}

/**
 * **暂时性**评估错误(与 TriggerConfigError 相对):这一轮评不了,下一轮可能自己就好了 ——
 * 库不符、表暂时读不到、lookup 依赖表缺、**where 的列按名解析不到或重名歧义**。
 * 一律**不停用**,只经 `env.outNotices` 给一个不停用的可见状态位(面板上能看出「为什么它不动」)。
 *
 * ⚠️ 为什么 where 列在这一档(M7,2026-09-02 订正上一轮):`resolveLikeColumn` 对「两列同名」也抛,
 * 而「先加新名列、灌完数据再删旧列」是最常见的列迁移手法 —— 重名窗口内任意一次 tick 就会把所有按列名
 * 写 where 的规则**永久停用**,迁移做完也不自愈。而工具描述恰恰明说 where 的 column 可以写列名。
 * 对比:**监听列**按 id 缺失仍是永久配置错误(DatabaseEmbed 的 delCol 连 cell 一起删、addCol 生成随机新 id,
 * 被盯的列 id 永远回不来),维持停用。
 */
export class TriggerTransientError extends Error {
  constructor(message: string) { super(message); this.name = 'TriggerTransientError'; }
}

/** 值不落盘的列类型:公式列与引用列(含 W2-A 的可编辑投影列 lookupKind='links')—— 值在物化/渲染时算出来,
 *  磁盘 cells 里恒无此键。游标 cursorFor 读的是**裸 cells**,盯这种列 → key 恒空串 → 游标永不变 → 一次都不触发。 */
export const isVirtualColumn = (col: DbLikeColumn | undefined): boolean =>
  col?.type === 'formula' || col?.type === 'lookup';

/**
 * cell_changed 的监听列体检:全在?全是落盘列?不合格返回人读原因(给 TriggerConfigError),合格返回 null。
 * 桌面构建器已经 `filter(c => c.type !== 'formula' && c.type !== 'lookup')`,引擎侧从前没有对等闸 ——
 * `manage_automation` 能建出「盯公式列」的规则:不抛、不报、零日志、面板一切正常,只是**永远不会触发**。
 * 要盯计算结果,盯它依赖的落盘列(投影列则盯对侧表的 rowlink 列)。
 */
export function invalidWatchCols(c: DbChangedCond, db: DbLike): string | null {
  const cols = watchedCols(c);
  if (!cols.length) return '监听列已不存在:(未设监听列)';
  const missing = cols.filter((id) => !db.columns.some((x) => x.id === id));
  if (missing.length) return `监听列已不存在:${missing.join(', ')}`;
  const virt = virtualWatchCols(c, db);
  return virt.length ? virtualColsMessage(virt) : null;
}

/** 监听列里的计算列(公式/引用/投影)。 */
export function virtualWatchCols(c: DbChangedCond, db: DbLike): DbLikeColumn[] {
  return watchedCols(c)
    .map((id) => db.columns.find((x) => x.id === id))
    .filter((col): col is DbLikeColumn => isVirtualColumn(col));
}
export function virtualColsMessage(cols: DbLikeColumn[]): string {
  return `监听列必须是落盘列:${cols.map((c) => c.name || c.id).join(', ')} 是公式/引用列(值不落盘,永远检测不到变化)`
    + ';请改盯它依赖的落盘列(投影列则盯对侧表的关联列)';
}

/**
 * 建/改规则时的监听列预检(需要读表 → 读端注入)。**只拦计算列**这一种毫无歧义的错:
 * 少列不拦(插件可能先建规则后建列,拦了会挡住幂等种子;评估侧的 TriggerConfigError 会在表回来后给信号)。
 * 表读不到 / 读炸 / 不是当前库 → 一律放行。
 */
/**
 * H2:监听列预检**只挂在「让规则更活跃」的那几条路上** —— 新建 / cond 实质变化 / 本次要置为 enabled:true。
 * **关规则永远不许被预检挡住**:一条监听列后来被改成公式列的规则,若每次 POST 都预检,连「关掉」都被 400 挡回;
 * 更糟的是 pluginStore 禁用插件时逐条 upsert 成 enabled:false 走同一条路由,而那边的待停用重放**刻意不封顶**,
 * 400 会让它无限重试成风暴。判据抽成纯函数,是为了让这条闸有地方写断言(路由里内联 = 只能靠端到端撞)。
 */
export function needsWatchColPrecheck(
  prev: Pick<MuseTrigger, 'cond' | 'enabled'> | undefined,
  next: { cond: MuseTriggerCond; enabled: boolean },
): boolean {
  const condChanged = !prev || JSON.stringify(prev.cond) !== JSON.stringify(next.cond);
  const turningOn = next.enabled && !prev?.enabled;
  return condChanged || turningOn;
}

export async function precheckWatchCols(
  cond: MuseTriggerCond,
  readDb: (vaultRelPath: string) => Promise<DbLike | null>,
  currentVault?: string,
): Promise<string | null> {
  if (cond.type !== 'db_changed' || cond.event !== 'cell_changed') return null;
  if (currentVault && cond.vault && !sameVault(currentVault, cond.vault)) return null; // 归一同 evaluate(H3)
  let db: DbLike | null = null;
  try { db = await readDb(cond.path); } catch { return null; }
  if (!db || db.source) return null;
  const virt = virtualWatchCols(cond, db);
  return virt.length ? virtualColsMessage(virt) : null;
}

/** 多列复合 key 的分隔符(单元格值里出现 U+001F 的概率按零算;单列不拼,key 就是裸 cellKey)。 */
const COL_KEY_SEP = '\u001f';
/** 一行在监听列上的游标 key:单列 = cellKeyOf(与旧游标逐字同);多列 = 各列 key 按 cols 顺序拼。 */
function rowKeyOf(cells: Record<string, unknown> | undefined, cols: string[]): string {
  if (cols.length === 1) return cellKeyOf(cells?.[cols[0]]);
  return cols.map((id) => cellKeyOf(cells?.[id])).join(COL_KEY_SEP);
}
/** 游标 key → 逐列 key(n=1 原样一格;缺列位补空串)。 */
export function keyParts(key: string, n: number): string[] {
  if (n <= 1) return [String(key ?? '')];
  const parts = String(key ?? '').split(COL_KEY_SEP);
  while (parts.length < n) parts.push('');
  return parts.slice(0, n);
}
/** 把复合 key 的第 slot 格换成 val(advanceSelfCursors 精确因果合并用;n=1 即整格替换)。 */
export function replaceKeyPart(key: string, n: number, slot: number, val: string): string {
  if (n <= 1) return val;
  const parts = keyParts(key, n);
  parts[slot] = val;
  return parts.join(COL_KEY_SEP);
}
/**
 * 游标形状与规则当前监听列是否相符:**任何列数**都须带同序同集的 cols(n=1 也要)。
 * 不符 = 视为未播种(评估侧重播种、自游标推进侧跳过)。**只管 cols 这一维**,身份三件套见 cursorMismatch。
 *
 * 为什么 n=1 也验列(codex 抓的):从前单列只判「没有 cols 键」,于是**任何**单列游标对**任何**单列规则都
 * 「相符」,不看是哪一列。`manage_automation` 改列走 upsertTrigger,历史上不丢游标(丢游标只写在 HTTP 路由),
 * 于是把 columnId A 改成 B 之后:B 的当前值 × A 的历史值逐行比 → 多数行判「变了」→ 纯动作链同 tick 全部执行。
 * 读端自证比写端兜底更硬:游标自己说得清它是哪几列的,拿错就是拿错。
 */
export function cursorFits(cur: DbCursor | undefined, cols: string[]): boolean {
  if (!cur?.cells) return false;
  return Array.isArray(cur.cols) && cur.cols.length === cols.length && cur.cols.every((id, i) => id === cols[i]);
}

/**
 * **读端唯一的游标信任闸**:这份游标是不是「这条规则此刻的 cond」的快照?不是 → 只重播种、绝不拿它比对。
 * 返回不符的原因(给日志),相符返回 null。
 *
 * 为什么必须在读端判(而不是靠写端 dropCursors):写端那道 drop 与 drain 的读-改-写窗口是并发的 ——
 * `automationDrain` 先 `loadCursors()`,评估期间用户在面板换了表(upsertTrigger 内 dropCursors 已把键删掉),
 * 回来 `setCursors(baseline)` 是 `Object.assign` **合并**,把刚删掉的旧表游标原样写回。下一 tick 拿 A 表的
 * rowIds 基线比 B 表 → B 表满表现有行全被当成「刚加的」,纯 DB 动作链同 tick 全表执行(row_added 尤其危险:
 * 它的 cols 维根本不参与判定)。身份自证与时序无关,这才是总闸;dropCursors 降级为快速路径。
 *
 * ⚠️ 一次性代价(**订正上一轮的说法**):不是「≈ 一个 tick 间隔(约 5min)」。重播种吃掉的是
 * **从游标被冻住的那一刻起的全部积压** —— 凡是上次成功评估后游标就不再推进的规则都算:vault 不一致、
 * 表暂时读不到、where/监听列无效抛错、规则被停用期间。最刺的组合:升级前就已停用的存量规则,升级后手动启用,
 * 整个停用期的变更全被算进基线(**一条都不触发**)。选择理由不变:误触发会批量写坏业务数据且不可逆,
 * 漏一窗事件用户重新碰一下行就补回来。别改成「给旧游标补盖当前身份」——那等于假定它本来就是这一张表。
 */
export function cursorMismatch(cur: DbCursor | undefined, c: DbChangedCond): string | null {
  if (!cur) return null; // 无游标 = 首次见到,由调用方按「播种」处理(不是不符)
  if (cur.v !== CURSOR_V) return `旧版本游标(v${cur.v} ≠ v${CURSOR_V})`;
  if (cur.event !== c.event) return `事件变了(${cur.event} → ${c.event})`;
  if (cur.path !== normalizeVaultRel(c.path)) return `换表了(${cur.path} → ${normalizeVaultRel(c.path)})`;
  if (cur.vault !== String(c.vault || '')) return `换库了(${cur.vault} → ${c.vault})`;
  if (c.event === 'row_added') return Array.isArray(cur.rowIds) ? null : '游标缺 rowIds';
  const cols = watchedCols(c);
  return cursorFits(cur, cols) ? null : `监听列变了(${cur.cols?.join(',') ?? '(无标记)'} → ${cols.join(',')})`;
}

/** 一条 db_changed 规则对一张表的「全消费」游标(播种 / 基线跟上 / 自游标推进 三处共用同一算法)。
 *  身份三件套 path/event/vault 与 cols(n=1 也带)一律写全,让 cursorMismatch 能逐字自证。 */
export function cursorFor(c: DbChangedCond, db: DbLike): DbCursor | null {
  const idy = { v: CURSOR_V, path: normalizeVaultRel(c.path), event: c.event, vault: String(c.vault || '') } as const;
  if (c.event === 'row_added') return { ...idy, event: 'row_added', rowIds: db.rows.map((r) => r.id) };
  const cols = watchedCols(c);
  if (!cols.length) return null;
  const cells: Record<string, string> = {};
  for (const r of db.rows) cells[r.id] = rowKeyOf(r.cells, cols);
  return { ...idy, event: 'cell_changed', cols, cells };
}

/** db_changed 的求值(搬自 evaluateTriggers,逻辑不变;`continue` 换成 return)。 */
async function evaluateDbChanged(t: MuseTrigger, io: TriggerEvalIo): Promise<void> {
  const c = t.cond as DbChangedCond;
  const env = io.env;
  // 切库保护:规则文件是全局的,path 却是库内相对路径——不钉 vault 就会静默作用到另一个库
  // 里同名的表。不一致时整条跳过(不评估、不推游标),换回原库即照常工作。
  // ⚠️ H3(2026-09-02):从前是**静默** continue —— 无日志、无状态位,面板照显示「已启用」。
  // 而 vault 取的是配置里的原样字符串:用户把库改名/移动后重开、或换一种写法(多一个尾斜杠)
  // → 全部 db_changed 规则永久冻死且零信号,在面板里编辑或启停都修不好(构建器钉回建规则时的 vault),
  // 只能删了重建。现在:sameVault 做一次温和归一(尾斜杠/反斜杠),仍不符则给**不停用**的可见状态位。
  if (env.currentVault && c.vault && !sameVault(env.currentVault, c.vault)) {
    if (env.outNotices) env.outNotices[t.id] = `本规则钉的库是「${c.vault}」,当前打开的是「${env.currentVault}」—— 暂停评估(切回该库即恢复)`;
    return;
  }
  const db = env.readDbFile ? await env.readDbFile(c.path) : null; // 坏文件 → 抛 → 下面 catch 留痕、不推游标
  if (!db) { // 表没了(可能只是暂时不在:同步中 / 刚被移走)
    if (env.outNotices) env.outNotices[t.id] = `表「${c.path}」当前读不到 —— 暂停评估(表回来即恢复)`;
    return;
  }
  if (db.source) { // 「笔记视图」(行是笔记不是 JSON 行),不是能盯的多维表
    if (env.outNotices) env.outNotices[t.id] = `「${c.path}」是笔记视图(行来自文件夹),不能作为 db_changed 的数据源`;
    return;
  }
  // where 的列先按当前 schema 解析成列 id:解析不到 = **配置性**错误 → 抛(整条跳过、游标冻住)。
  // 从前折成 '' 比对:empty/ne 失败开放、eq/notempty 静默拒绝,两种都把事件当成已消费。
  // where 的 column 允许写列名(工具描述也这么写),所以用户改个列名就会走到这里 —— 冻住的规则由
  // TriggerConfigError 带出去、停用+写 disabledReason,不再只进引擎日志(P3 的不对称由信号覆盖)。
  const where: DbWhere[] = (c.where ?? []).map((w) => {
    try { return { ...w, column: resolveLikeColumn(db, w.column).id }; }
    // ⚠️ M7(2026-09-02 订正上一轮):这里是**暂时性**错误,不是配置性错误 —— 不许自动停用。
    // resolveLikeColumn 对「两列同名」也抛,而「先加新名列、灌完数据再删旧列」是最常见的列迁移手法:
    // 重名窗口内任意一次 tick 就会把所有按列名写 where 的规则永久停用,迁移做完也不自愈。
    // 仍然 fail-closed(整条跳过、游标冻住、绝不误触发),只是改成给可见状态位而非拉闸。
    catch (e: any) { throw new TriggerTransientError(`where 引用的列暂时解析不到:${e?.message || e}`); }
  });
  const cur = env.dbCursors?.[t.id];
  const full = cursorFor(c, db);
  // cell_changed 的监听列必须**全部**还在、且**全是落盘列**(见 invalidWatchCols)。
  // 少一列 = 配置错误(与「where 引用的列无效」同一条教义),抛 → 下面 catch 留痕 + 整条跳过 + **游标冻住**。
  // 从前只要求「至少一列还在」(codex 抓的):盯 [A,B] 删掉 B,游标 cols 没变仍判相符,而所有原先 B 非空的行
  // key 从「a␟b」塌成「a␟」→ 无 equals 时整表成候选,纯 DB 动作链一次跑完全表。
  // ⚠️ **不再是「冻住等列回来」**:DatabaseEmbed 的 delCol 连 cell 一起删、addCol 生成随机新 id,被盯的列 id
  // 永远回不来 —— 上一轮「列是迁移中间态,列回来就续上」的理由被证伪。fail-closed 的方向保留(绝不误触发),
  // 但错误经 env.outIssues 带给 drain → 停用 + disabledReason,用户在面板看得见(不看引擎日志也能发现)。
  if (c.event === 'cell_changed') {
    const bad = invalidWatchCols(c, db);
    if (bad) throw new TriggerConfigError(bad);
  }
  // 游标身份不符(换表/换事件/换库/换列/旧版本)一律只重播种:拿旧快照比新配置,每行都「变了」,
  // 那是满表误触发不是事件。**所有 event 都过这道闸**(row_added 从前只判「有没有 rowIds」)。
  const mismatch = cursorMismatch(cur, c);
  if (mismatch) {
    env.log?.(`规则 ${t.id} 的游标与当前条件不符(${mismatch}),已重播种(本轮不触发)`);
    if (env.outDbCursors && full) env.outDbCursors[t.id] = full;
    return;
  }
  // 候选行 = 相对游标「新增」(row_added)/「那列变了」(cell_changed)的**全部**行;
  // 再按 equals + where(物化后的字符串值)过滤成命中行。
  let candidates: DbLike['rows'];
  if (c.event === 'row_added') {
    if (!cur?.rowIds) {
      // 首次见到这条规则:只播种,绝不把满表现有行当成"刚加的"
      if (env.outDbCursors && full) env.outDbCursors[t.id] = full;
      return;
    }
    const known = new Set(cur.rowIds);
    candidates = db.rows.filter((r) => !known.has(r.id));
  } else {
    const cols = watchedCols(c);
    if (!cur?.cells) { // 首次:只播种
      if (env.outDbCursors && full) env.outDbCursors[t.id] = full;
      return;
    }
    const nowCells = full?.cells ?? {};
    candidates = db.rows.filter((r) => {
      const now2 = nowCells[r.id];
      const was = cur!.cells?.[r.id];
      if (was === undefined) return false; // 新行归 row_added 管,不在这儿重复报
      if (now2 === was) return false;
      if (!c.equals) return true;
      // equals 按**列**比:某个变了的列新值恰等于 equals 才算(复合串整体比 equals 永远不等)。
      const a = keyParts(was, cols.length);
      const b = keyParts(now2, cols.length);
      return b.some((k, i) => k !== a[i] && k === c.equals);
    });
  }
  if (!candidates.length) {
    // 没有候选 = 纯基线推进(已删行掉出游标);推了才不会下一轮拿更旧的快照比。
    if (env.outDbCursors && full) env.outDbCursors[t.id] = full;
    return;
  }
  // 依赖表读进缓存:缺/坏 → 抛 → 本轮**什么都不推、什么都不报**(失败即关),下轮原样重试。
  const cache = await preloadLookupDbs(db, env.readDbFile ?? (async () => null));
  const getDb = (p: string): DbLike | null => cache.get(p) ?? null;
  const today = env.today;
  const hits: TriggerRow[] = [];
  for (const r of candidates) {
    const mat = materializeRowSync(db, r, getDb, today ? { today } : {});
    const trow = triggerRowOf(db, r.id, mat);
    if (where.length && !where.every((w) => whereHolds(w, trow.cells))) continue;
    hits.push(trow);
  }
  // 游标消费:
  //   纯动作链 / Muse 唤醒类 —— 一次消费**全部**候选行(命中与否):没命中的行是「变了但条件不符」,不推的话下一轮
  //   拿更旧的快照比,结论必错;命中的行每行 push 一次,同一 tick 里全部跑动作(E7 单 tick 排空)。
  //   含 LLM 的规则(旧式 agentSlug / 动作链含 agent_run)—— **每 tick 只取一行、游标只消费那一行**:
  //   第一个 hit 起了常驻会话后,余下 hit 会因 isRunning 被拒;若游标已把整表吞了,那 N-1 行就永久丢了。
  //   其余命中行留在游标外(row_added 剔出 rowIds;cell_changed 回填旧值),下一 tick 再成候选。
  // 调用方拿到的游标是 pending 的:动作被接受才提交(muse.ts / automationDrain 的 S0 语义)。
  const hasLLM = (!!t.agentSlug && t.agentSlug !== MUSE_AGENT_SLUG) || !!t.actions?.some(actionRunsAgent);
  const taken = hasLLM ? hits.slice(0, 1) : hits;
  /** 没轮到处理的命中行 id(只可能出自「含 LLM 每 tick 一行」那条闸)—— 必须留在游标外,下个 tick 再成候选。 */
  const restIds = hits.slice(taken.length).map((h) => h.id);
  if (env.outDbCursors && full) {
    let next = full;
    if (restIds.length) {
      const rest = new Set(restIds);
      // ⚠️ 身份三件套(path/event/vault)与 cols 必须原样跟着走:少写一个字段 = 下一轮 cursorMismatch 判不符 → 白重播种。
      if (c.event === 'row_added') next = { ...full, rowIds: (full.rowIds ?? []).filter((id) => !rest.has(id)) };
      else {
        const cells = { ...(full.cells ?? {}) };
        for (const id of rest) cells[id] = cur?.cells?.[id] ?? '';
        next = { ...full, cells };
      }
    }
    env.outDbCursors[t.id] = next;
  }
  // ⚠️ hit 里 push 的必须是同一个 t 对象引用(muse.ts 按 `includes` 引用相等分流 agentFired/museFired)。
  for (const trow of taken) io.hit({ dbPath: c.path, row: trow });
}

/** 行内容 hash(游标用;截 12 位够区分同分钟内的不同行)。 */
function lineHash(line: string): string {
  return createHash('sha1').update(line).digest('hex').slice(0, 12);
}

async function defaultReadFileChars(path: string): Promise<number | null> {
  try {
    const raw = await fs.readFile(path, 'utf8');
    // ponytail: 全文非空白字符数(含 frontmatter/块标记),"写满 X 字"的粗粒度语义够用
    return raw.replace(/\s/g, '').length;
  } catch {
    return null;
  }
}

/** 行首 12 位本地时间戳(userActivity 格式)。 */
function lineTs(line: string): string {
  return line.slice(0, 12);
}

function toActivityTs(d: Date): string {
  const p = (x: number): string => String(x).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`;
}

/** 本地日期键(每天最多几次按它数)。 */
function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 「只在」这道闸:时段(支持跨夜,与 Muse 运行时段同口径)、星期、每天最多几次。没填 = 放行。 */
function onlyAllows(t: MuseTrigger, now: Date): boolean {
  const o = t.only;
  if (o?.weekdays?.length && !o.weekdays.includes(now.getDay())) return false;
  if (o?.hours && o.hours.start !== o.hours.end) {
    const h = now.getHours();
    const { start, end } = o.hours;
    if (!(start < end ? h >= start && h < end : h >= start || h < end)) return false;
  }
  return !(t.maxPerDay && t.firedDay?.day === localDayKey(now) && t.firedDay.n >= t.maxPerDay);
}

/** 规则为什么暂停着(不停用,条件回来自愈):触发源没了 / 电脑历史关了。返回 notice code,没事 = null。
 *  ⚠️ 不走 disableTriggers:那是引擎拉的刹车,要用户手动松;这里开回来就该接着跑。 */
export function triggerUnmet(t: Pick<MuseTrigger, 'cond'>, computerOn?: boolean): string | null {
  const src = getTriggerSource(t.cond?.type);
  if (!src) return NOTICE_SOURCE_MISSING;
  if (src.requires?.includes('computer_history') && !(computerOn ?? computerHistoryOn(readComputerHistoryState()))) return NOTICE_COMPUTER_HISTORY_OFF;
  return null;
}

/** 单次评估内只读一次(同一轮所有电脑 / 日历规则共用)。 */
function once<T>(fn: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | undefined;
  return () => (p ??= fn());
}

async function defaultCalendarEvents(vaultRoot?: string | null): Promise<CalendarEventHit[]> {
  const { localCalendarRows } = await import('../tools/builtin/amadeus.js');
  const out: CalendarEventHit[] = [];
  for (const e of await localCalendarRows(vaultRoot)) {
    const start = e.allDay ? null : parseLocalMinute(e.start);
    if (!start) continue; // 全天事件没有「开始前」
    const row = triggerRowOf({ columns: e.columns, rows: [] }, e.row.id, e.row.cells);
    out.push({ key: `${e.rel}#${e.row.id}`, startMs: start.getTime(), ctx: { dbPath: e.rel, row } });
  }
  return out;
}

/** 评估到期规则(纯读,不写回)。返回本轮命中的规则列表。 */
export async function evaluateTriggers(triggers: MuseTrigger[], env: EvaluateEnv = {}): Promise<MuseTrigger[]> {
  const now = env.now ?? new Date();
  const fired: MuseTrigger[] = [];
  const computerOn = env.computerHistoryOn;
  // 本轮共用一次读取,但清除 / 关闭 / 改排除表之后不许接着用:别的规则读库、读日历的间隙里用户可能刚清完。
  let chRead: { version: string; signals: Promise<ChSignal[] | null> } | null = null;
  const signals = (): Promise<ChSignal[] | null> => {
    const version = (env.chSignalsVersion ?? chSignalsVersion)();
    if (chRead?.version !== version) chRead = { version, signals: (env.readChSignals ?? readChSignals)(now.getTime() - CH_LOOKBACK_MS, now.getTime()) };
    return chRead.signals;
  };
  const calendarEvents = once(env.calendarEvents ?? (() => defaultCalendarEvents(env.currentVault)));
  for (const t of triggers) {
    if (!t.enabled) continue;
    const unmet = triggerUnmet(t, computerOn);
    if (unmet) {
      if (env.outNotices) env.outNotices[t.id] = unmet;
      continue;
    }
    const src = getTriggerSource(t.cond.type)!;
    const lastMs = t.lastFiredAt ? Date.parse(t.lastFiredAt) : 0;
    // cooldown 只约束事件/文件类;定时类自带时刻语义,gate 会吞触发
    // (存量规则可能带 cooldown=24 的 daily_at——validate 已改强制 0,这里兜旧数据)。
    const cooldownMs = Math.max(0, Number(t.cooldownHours) || 0) * 3600_000;
    if (!src.timed && lastMs && now.getTime() - lastMs < cooldownMs) continue;
    if (!onlyAllows(t, now)) continue;
    // 一次命中一条;db 规则逐行 hit(带 ctx)。fired 与 outHits 一一对应。
    // 每日次数按规则写回、一轮记一次,所以设了上限的规则一轮只认第一次命中,否则同轮多行就越过上限了。
    let hits = 0;
    const hit = (ctx?: TriggerContext): void => {
      if (t.maxPerDay && hits++) return;
      fired.push(t);
      if (ctx && env.outContexts) env.outContexts[t.id] = ctx;
      env.outHits?.push({ id: t.id, ctx: ctx ?? {} });
    };
    try {
      await src.evaluate(t, { env, now, lastMs, cooldownMs, hit, signals, calendarEvents });
    } catch (e: any) {
      // 单规则失败不阻断其余;但必须留痕 —— 物化读不到依赖表之类的错会让这条规则**整轮**的命中行静默消失,
      // 游标也不推进,下一轮原样再错,不打日志就永远查不出来。
      env.log?.(`规则 ${t.id} 评估失败:${e?.message || e}`);
      // 配置性错误单独带出去:调用方停用规则并把原因写进 disabledReason(面板可见)。
      // 暂时性错误(表读炸 / lookup 依赖表缺 / where 列按名解析不到)**绝不**进 outIssues —— 停用是误伤;
      // 但也不再只进引擎日志:进 outNotices,面板上给一个不停用的状态位(H3/M7)。
      if (e instanceof TriggerConfigError) { if (env.outIssues) env.outIssues[t.id] = String(e.message || '规则配置错误'); }
      else if (env.outNotices) env.outNotices[t.id] = String(e?.message || '本轮评估失败(暂时性,下轮重试)');
    }
  }
  return fired;
}

/** cond → 人读英文摘要(kickoff/automation message/工具回执共用单源)。 */
export function condSummary(c: MuseTriggerCond): string {
  return getTriggerSource(c.type)?.summary(c) ?? 'unknown condition';
}

/**
 * 下一次应触时刻(服务端权威计算,GET triggers 附给桌面展示;事件/文件类无时刻概念 → null)。
 * 展示语义:at=锚点(过点未触也返回它,下个 tick 就补);every=锚点算术的下一格;daily_at=今天/明天的 HH:MM。
 */
export function nextRunAt(t: MuseTrigger, from: Date = new Date()): string | null {
  if (!t.enabled) return null;
  return getTriggerSource(t.cond?.type)?.nextRunAt?.(t, from) ?? null;
}

/** 命中规则 → Muse kickoff 附加段(英文,进模型)。 */
export function buildTriggerKickoff(fired: MuseTrigger[], max = 5): string {
  if (!fired.length) return '';
  // 按 id 去重:E7 后同一条 db_changed 规则一轮可命中多行(fired 含重复引用),不去重会挤占 slice(0,5) 的名额。
  const uniq = [...new Map(fired.map((t) => [t.id, t])).values()];
  const lines = uniq.slice(0, max).map((t) => `- ${t.desc} (${condSummary(t.cond)})${t.prompt ? ` — ${t.prompt}` : ''}`);
  return (
    // 11-20:add_muse_todo 必填依据。命中的规则本身就是依据 —— 写在这里,免得它漏了依据被拒、收尾时这次命中就丢了(一次性规则起周期时已关;Codex 11-20 P2)。
    '\n\n[Watch triggers fired this cycle — the user explicitly asked to be told about these; handle them FIRST via add_muse_todo, citing the fired rule as evidence (kind "rule", the rule as source, its condition as quote)]\n' +
    lines.join('\n')
  );
}

/** 用到这个 Agent 的规则(旧式 agentSlug 或动作链里的 agent_run)。卸载确认框列它们,卸载时暂停。 */
export const triggerUsesAgent = (t: MuseTrigger, slug: string): boolean =>
  t.agentSlug === slug || !!t.actions?.some((a) => (a.type === 'agent_run' || a.type === 'send_message') && a.agentSlug === slug);

export const AGENT_UNINSTALLED_REASON = 'agent_uninstalled';

/** 卸载 Agent:暂停用到它的、还开着的规则,返回暂停了哪些(记进回收站条目,恢复时只开回这些)。按用户停用算(插件重放不许松开)。 */
export async function pauseAgentTriggers(slug: string): Promise<string[]> {
  return withTriggersLock(async () => {
    const list = await loadTriggers();
    const hit = list.filter((t) => t.enabled && triggerUsesAgent(t, slug));
    for (const t of hit) { t.enabled = false; t.disabledBy = 'user'; t.disabledReason = AGENT_UNINSTALLED_REASON; }
    if (hit.length) await saveTriggers(list);
    return hit.map((t) => t.id);
  });
}

/** 恢复 Agent:开回卸载时暂停的那几条(之后被用户改过停用原因的不动)。 */
export async function resumeAgentTriggers(ids: string[]): Promise<void> {
  if (!ids.length) return;
  await withTriggersLock(async () => {
    const list = await loadTriggers();
    let hit = false;
    for (const t of list) {
      if (!ids.includes(t.id) || t.enabled || t.disabledReason !== AGENT_UNINSTALLED_REASON) continue;
      t.enabled = true; delete t.disabledBy; delete t.disabledReason; hit = true;
    }
    if (hit) await saveTriggers(list);
  });
}

// ── 老七种触发源(存盘形状不变;新源见 triggerSources.ts)────────────────────────────

const flat = (key: string, type: 'number' | 'text', required = true) => ({ key, type, required, name: { zh: key, en: key } });
const typed = <K extends MuseTriggerCond['type']>(t: MuseTrigger): Extract<MuseTriggerCond, { type: K }> => t.cond as Extract<MuseTriggerCond, { type: K }>;

// Daily rules skip a missing wall minute and fire once on a repeated minute.
function dailyInstant(day: Date, time: string, zone: string, advance = 0) {
  if (!validZone(zone)) return null;
  const midnight = Date.parse(wallMinute(day, zone).slice(0, 10) + 'T00:00Z');
  const date = new Date(midnight + advance * 86400000).toISOString().slice(0, 10);
  return wallInstants(date + 'T' + time.padStart(5, '0'), zone)[0] ?? null;
}

registerTriggerSource({
  id: 'daily_at', group: 'time', name: { zh: '每天几点', en: 'Every day at' }, eventSource: 'clock', timed: true,
  params: [flat('time', 'text')],
  parse: (input): ParsedCond => {
    const time = String(input.time || '').trim();
    if (!/^\d{1,2}:\d{2}$/.test(time)) return { ok: false, error: 'daily_at 需要 time "HH:MM"' };
    const timeZone = validZone(input.time_zone);
    if (input.time_zone !== undefined && !timeZone) return { ok: false, error: 'Invalid IANA time zone.' };
    if (timeZone && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, error: 'Invalid local time.' };
    return { ok: true, cond: { type: 'daily_at', time, ...(timeZone && { timeZone }) } };
  },
  evaluate: async (t, io) => {
    const c = typed<'daily_at'>(t);
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(c.time || ''));
    if (!m) return;
    const due = c.timeZone ? dailyInstant(io.now, c.time, c.timeZone) : new Date(io.now);
    if (!due) return;
    if (!c.timeZone) due.setHours(Number(m[1]), Number(m[2]), 0, 0);
    // 钉锚:今天已过点、今天这个锚点还没触过、且规则在锚点前已存在。
    // (旧「距上次>20h」窗会让触发时刻按 lastFired 漂移;createdAt 闸防"晚上建每天早8点"当场补发。)
    const createdMs = Date.parse(t.createdAt || '') || 0;
    if (io.now >= due && io.lastMs < due.getTime() && createdMs < due.getTime()) io.hit();
  },
  summary: (c) => `daily at ${(c as { time: string }).time}${'timeZone' in c && c.timeZone ? ' ' + c.timeZone : ''}`,
  nextRunAt: (t, from) => {
    const c = typed<'daily_at'>(t);
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(c.time || ''));
    if (!m) return null;
    const due = c.timeZone ? dailyInstant(from, c.time, c.timeZone) : new Date(from);
    if (!due) return c.timeZone ? dailyInstant(from, c.time, c.timeZone, 1)?.toISOString() ?? null : null;
    if (!c.timeZone) due.setHours(Number(m[1]), Number(m[2]), 0, 0);
    const lastMs = t.lastFiredAt ? Date.parse(t.lastFiredAt) : 0;
    const createdMs = Date.parse(t.createdAt || '') || 0;
    // 与 evaluate 钉锚同判:今天的锚点还欠着 → 就是"现在";否则明天。
    if (from >= due && lastMs < due.getTime() && createdMs < due.getTime()) return due.toISOString();
    if (from >= due && c.timeZone) return (dailyInstant(from, c.time, c.timeZone, 1) ?? dailyInstant(from, c.time, c.timeZone, 2))?.toISOString() ?? null;
    if (from >= due) due.setDate(due.getDate() + 1);
    return due.toISOString();
  },
});

registerTriggerSource({
  id: 'at', group: 'time', name: { zh: '某个时刻', en: 'At a set time' }, eventSource: 'clock', timed: true,
  params: [flat('datetime', 'text')],
  parse: (input): ParsedCond => {
    const raw = String(input.datetime || '').trim().replace(' ', 'T');
    const timeZone = validZone(input.time_zone);
    if (input.time_zone !== undefined && !timeZone) return { ok: false, error: 'Invalid IANA time zone.' };
    const error = timeZone && wallError(raw, timeZone);
    if (error) return { ok: false, error };
    const d = timeZone ? uniqueInstant(raw, timeZone) : parseLocalMinute(raw);
    if (!d) return { ok: false, error: 'at 需要 datetime "YYYY-MM-DD HH:mm"(本地时区)' };
    if (d.getTime() < Date.now() - 5 * 60_000) return { ok: false, error: 'at 时刻已过去' };
    if (d.getTime() > Date.now() + 366 * 86_400_000) return { ok: false, error: 'at 最远一年内' };
    return { ok: true, cond: { type: 'at', datetime: raw, ...(timeZone && { timeZone }) } };
  },
  evaluate: async (t, io) => {
    const c = typed<'at'>(t);
    const due = c.timeZone ? uniqueInstant(c.datetime, c.timeZone) : parseLocalMinute(c.datetime);
    // 一次性:过点且从未在点后触过(markTriggersFired 会顺手 enabled=false,这里的 lastMs 判断兜双保险)。
    if (due && io.now.getTime() >= due.getTime() && io.lastMs < due.getTime()) io.hit();
  },
  summary: (c) => `at ${(c as { datetime: string }).datetime.replace('T', ' ')}${'timeZone' in c && c.timeZone ? ' ' + c.timeZone : ''}`,
  nextRunAt: (t) => {
    const c = typed<'at'>(t);
    const due = c.timeZone ? uniqueInstant(c.datetime, c.timeZone) : parseLocalMinute(c.datetime);
    return due ? due.toISOString() : null;
  },
});

registerTriggerSource({
  id: 'every', group: 'time', name: { zh: '每隔多久', en: 'Every so often' }, eventSource: 'clock', timed: true,
  params: [flat('interval', 'text')],
  parse: (input): ParsedCond => {
    const interval = String(input.interval || '').trim();
    if (!parseEveryInterval(interval)) return { ok: false, error: 'every 需要 interval 如 "30m"/"2h"/"1d"(≥15m ≤365d)' };
    return { ok: true, cond: { type: 'every', interval } };
  },
  evaluate: async (t, io) => {
    const ivl = parseEveryInterval(typed<'every'>(t).interval);
    const anchor = Date.parse(t.createdAt || '');
    if (!ivl || !Number.isFinite(anchor)) return;
    const k = Math.floor((io.now.getTime() - anchor) / ivl);
    if (k < 1) return; // 首触=锚+1 个间隔(创建当刻不触)
    const latest = anchor + k * ivl;
    // 与日程 repeat 同款:停机再久只补最近一次;时钟回拨时 latest≤last,静默等待。
    if (io.lastMs < latest) io.hit();
  },
  summary: (c) => `every ${(c as { interval: string }).interval}`,
  nextRunAt: (t, from) => {
    const ivl = parseEveryInterval(typed<'every'>(t).interval);
    const anchor = Date.parse(t.createdAt || '');
    if (!ivl || !Number.isFinite(anchor)) return null;
    const k = Math.floor((from.getTime() - anchor) / ivl);
    const latest = anchor + Math.max(1, k) * ivl;
    const lastMs = t.lastFiredAt ? Date.parse(t.lastFiredAt) : 0;
    // 有欠账(latest 未触)→ 下个 tick 就补,报 latest;否则报下一格。
    return new Date(k >= 1 && lastMs < latest ? latest : anchor + (Math.max(0, k) + 1) * ivl).toISOString();
  },
});

registerLocalTriggerSources();

registerTriggerSource({
  id: 'db_changed', group: 'forsion', name: { zh: '数据库变化', en: 'Database changed' }, eventSource: 'poll',
  params: [flat('path', 'text'), flat('event', 'text'), flat('vault', 'text', false), flat('column_id', 'text', false), flat('column_ids', 'text', false), flat('equals', 'text', false), flat('where', 'text', false)],
  parse: (input, opts): ParsedCond => {
    const p = normalizeVaultRel(String(input.path || ''));
    if (!p || !/\.db$/i.test(p)) return { ok: false, error: 'db_changed 需要 path(vault 相对的 .db 文件)' };
    if (p.split('/').includes('..')) return { ok: false, error: 'db_changed 的 path 不能越出 vault' };
    const event = String(input.event || '');
    if (event !== 'row_added' && event !== 'cell_changed') return { ok: false, error: 'db_changed 的 event 须为 row_added/cell_changed' };
    const vault = String(input.vault || '').trim() || opts.vaultPath || '';
    if (!vault) return { ok: false, error: 'db_changed 需要 vault(建规则时的库根路径)' };
    const pw = parseWhereInput(input.where);
    if (!pw.ok) return pw;
    const whereExtra = pw.value ? { where: pw.value } : {};
    if (event !== 'cell_changed') return { ok: true, cond: { type: 'db_changed', path: p, vault, event, ...whereExtra } };
    const pc = parseColumnIds(input.column_id, input.column_ids);
    if (!pc.ok) return pc;
    const ids = pc.value;
    const equals = String(input.equals ?? '').trim().slice(0, 200);
    // 单列只落 columnId(存量形状不变);多列 columnId=首列 + columnIds=全部。
    return {
      ok: true,
      cond: {
        type: 'db_changed', path: p, vault, event, columnId: ids[0],
        ...(ids.length > 1 ? { columnIds: ids } : {}),
        equals: equals || undefined, ...whereExtra,
      },
    };
  },
  evaluate: evaluateDbChanged,
  summary: (raw) => {
    const c = raw as DbChangedCond;
    const cols = watchedCols(c);
    const colText = cols.length > 1 ? `any of columns ${cols.join(', ')}` : `column ${cols[0]}`;
    return (c.event === 'row_added'
      ? `a row was added to ${c.path}`
      : `${colText} changed${c.equals ? ` to "${c.equals}"` : ''} in ${c.path}`) +
      (c.where?.length ? ` where ${c.where.map((w) => `${w.column} ${w.op}${w.value !== undefined ? ` "${w.value}"` : ''}`).join(' and ')}` : '');
  },
});

registerTriggerSource({
  id: 'event_seen', group: 'forsion', name: { zh: '活动日志出现某行', en: 'Activity log line' }, eventSource: 'poll',
  params: [flat('match', 'text')],
  parse: (input): ParsedCond => {
    const match = String(input.match || '').trim().slice(0, 120);
    if (!match) return { ok: false, error: 'event_seen 需要 match 子串' };
    return { ok: true, cond: { type: 'event_seen', match } };
  },
  evaluate: async (t, io) => {
    const c = typed<'event_seen'>(t);
    // 只看「上次触发(或规则创建)之后」的行——不吃存量旧事件。
    const sinceIso = t.lastFiredAt || t.createdAt || '';
    const since = sinceIso ? toActivityTs(new Date(sinceIso)) : '';
    const cur = t.lastEventCursor;
    const hits = (io.env.activityLines ?? []).filter((l) => {
      if (!l.includes(c.match)) return false;
      if (since && lineTs(l) < since) return false;
      // 精确游标:since 是分钟粒度,冷却结束后同分钟旧行会被重复消费——按上次消费行的 ts+hash 排除。
      if (cur && (lineTs(l) < cur.ts || (lineTs(l) === cur.ts && lineHash(l) === cur.hash))) return false;
      // 自激防护:本规则自己的无人值守 run 产生的活动行带 o=<规则id>,不吃。
      if (l.includes(` o=${t.id}`)) return false;
      return true;
    });
    if (hits.length) {
      io.hit();
      const last = hits[hits.length - 1];
      if (io.env.outCursors) io.env.outCursors[t.id] = { ts: lineTs(last), hash: lineHash(last) };
    }
  },
  summary: (c) => `activity matched "${(c as { match: string }).match}"`,
});

registerTriggerSource({
  id: 'file_chars_gte', group: 'forsion', name: { zh: '文件字数够了', en: 'File reaches a length' }, eventSource: 'poll',
  params: [flat('path', 'text'), flat('n', 'number')],
  parse: (input, opts): ParsedCond => {
    const p = String(input.path || '').trim();
    const n = Math.floor(Number(input.n));
    if (!p || !Number.isFinite(n) || n <= 0) return { ok: false, error: 'file_chars_gte 需要 path 和正整数 n' };
    return { ok: true, cond: { type: 'file_chars_gte', path: resolveTriggerPath(p, opts.cwd), n } };
  },
  evaluate: async (t, io) => {
    const c = typed<'file_chars_gte'>(t);
    const chars = await (io.env.readFileChars ?? defaultReadFileChars)(c.path);
    if (chars !== null && chars >= c.n) io.hit();
  },
  summary: (raw) => {
    const c = raw as { path: string; n: number };
    return `file ${c.path} reached ${c.n}+ non-whitespace chars`;
  },
});

registerTriggerSource({
  id: 'manual', group: 'time', name: { zh: '手动', en: 'Manual' }, eventSource: 'manual',
  params: [],
  parse: (): ParsedCond => ({ ok: true, cond: { type: 'manual' } }),
  evaluate: async () => {}, // 手动类只由 fire 端点起跑,巡检永不命中
  summary: () => 'manual (clicked by the user)',
});
