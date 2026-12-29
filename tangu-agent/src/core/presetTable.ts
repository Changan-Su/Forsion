/**
 * 工作预设表(PRESET_TABLE):agentLoop / toolRegistry / sketch / skillLoadout 按 preset 分档时的**唯一真源**,
 * 取代散落的 `if (preset === 'coding')`。加第 N 枚 preset = 加一行,不许在 agentLoop 里为它单开分支
 * (方案 §7.2:任何需要单开 if 的需求,说明它不该是 preset,先问它是不是正交轴)。
 *
 * ⚠️ 本文件零运行时依赖(纯数据):toolTypes/appProfile 只 import type;toolRegistry/sketch 值引用它,
 *    它绝不能反向引用工具/提示词模块,否则成环。提示词侧的分档函数住 profiles/promptSections.ts。
 *
 * preset 是**会话事实**(借 DSH agent-preset-locked):建会话时定、空白会话可改、跑过一轮后锁定——
 * 解析与锁在 agentLoop.runLoop 开头读写会话 agent_config 的那一块(与 agentSlug 写穿同处)。
 */

export type Preset = 'coding' | 'chat';

/** 把任意输入收成合法 preset;非法/缺省 = undefined(= work,行为零变化)。 */
export function parsePreset(v: unknown): Preset | undefined {
  return v === 'coding' || v === 'chat' ? v : undefined;
}

export interface PresetSpec {
  /** 工具面(硬闸,在 toolRegistry.resolveTools 的 add() 里生效;工具根本不进 out map → defs 没有、目录没有、load_tools 解锁不了)。 */
  toolFace: {
    /** 正向常驻+按需集合:非空时不在集合里的工具一律拒(默认拒:明天新加的工具不会自动漏进来)。空 = 不约束。 */
    face: ReadonlySet<string>;
    /** true = `t.mode === 'host'` 整族拒,**不靠名单**(host 侧同名的 read_file/write_file 打真实磁盘)。 */
    rejectHostMode: boolean;
    /** execMode==='host' 时额外拒的 mode:'both' 工具(按 cwd 爬用户真实磁盘的只读工具)。 */
    hostDiskHidden: ReadonlySet<string>;
    /** 情境 deferred:仍列「Additional Tools」目录、load_tools 可解锁,只是不占常驻 defs。 */
    deferred: ReadonlySet<string>;
    /** face 里允许由**官方插件**(签名捆绑包,plugins/official.ts)提供的工具名;其余插件工具同名也拒。空 = 插件工具一律拒。 */
    officialPlugin: ReadonlySet<string>;
  };
  /** 默认 agent 的陪伴人格(systemPrompt/SOUL/HARNESS)是否抑制。 */
  persona: 'keep' | 'suppress';
  /** 是否注入 PERSISTENCE_SECTION(「别停,做完」)。 */
  persistence: boolean;
  /** responseStyleSection 是否关掉进度播报(preamble)。 */
  noPreamble: boolean;
  /** sketch 工具 + SKETCH_SECTION(段与工具同门禁,见 sketch.ts)。 */
  sketch: boolean;
  /** 用户可扩展技能体系(技能目录段 + use_skill)。 */
  skills: boolean;
  /** host 附加段(Personal Folder / Upcoming Schedule)。 */
  hostExtras: boolean;
  /** host execMode 下的工作区上下文注入(项目级 AGENTS.md/CLAUDE.md、cwd 顶层文件清单、git 状态)。
   *  chat 关:D11 形态(ii)下这些读的全是用户真实磁盘(creview 09-07 E3);与 hostExtras 分列,coding 的项目上下文不受影响。 */
  hostWorkspace: boolean;
  /** 计划模式可用(chat 关:exit_plan_mode 不在其工具面,开了就死锁)。 */
  planMode: boolean;
  /** 群聊编排可用(chat 关:runGroupChat 里的参与者拿的是不带 preset 的全量工具面,会绕过 chat 硬闸)。 */
  groupChat: boolean;
  /** 自定义工具(HTTP/JS)与 MCP 工具是否装载(chat 关:外部副作用不可知,照 planMode 的姿势整体跳过)。 */
  externalTools: boolean;
  /** 可见正文 verbosity(仅 Responses 直连上 wire)。 */
  verbosity?: 'low';
}

/** coding 预设下追加转 deferred 的产品面工具(仍在「Additional Tools」目录里,load_tools 可解锁):
 *  WB-Bench 取证——48 工具全暴露时,封闭 bench 里模型调了 107 次 web、80 次 log_event、139 次
 *  use_skill,纯烧迭代/带偏任务。coding 任务的常驻面只留文件/shell/进程/todo/委派。 */
export const CODING_PRESET_DEFERRED: ReadonlySet<string> = new Set([
  'browser_search', 'browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type',
  'browser_scroll', 'browser_back', 'browser_press', 'browser_console', 'browser_screenshot',
  'browser_task', 'browser_tabs', 'web_search', 'web_fetch',
  'amadeus_list_notes', 'amadeus_list_calendars', 'amadeus_list_events',
  'amadeus_create_event', 'amadeus_edit_event', 'amadeus_delete_event',
  'amadeus_list_tables', 'amadeus_query_table', 'amadeus_create_table', 'amadeus_change_table', 'amadeus_add_rows', 'amadeus_edit_rows', 'amadeus_delete_rows',
  'inbox_send', 'agent_mail', 'display_file', 'read_session', 'search_sessions', 'read_document',
  'remember', 'log_event', 'read_log', 'read_computer_history',
  // 10-04 起 manage_harness 在 work 面常驻;coding 面保持按需(与此前逐字节一致):同一份取证里 log_event 被反射式调了 80 次,
  // 且默认 agent 在 coding 预设下不注入工作笔记段(人格抑制),常驻一个写它的工具只会带偏任务。
  'manage_harness',
]);

/** chat 常驻面(方案 §3.2 A 档):10 个 + GUI 端的 sketch。⚠️ 白名单只保证「不被 chat 砍掉」,不保证在场——
 *  run_python/pip_install 另受 profile.features.sandbox 门禁,sketch 另受 ctx.client 门禁,
 *  read_file/write_file/list_files 只认 mode:'sandbox' 的工作区版(host 版被 rejectHostMode 整族拒)。
 *  read_computer_history 另受 computerHistoryGate(电脑历史开着 + 本机客户端)门禁:放常驻不放 deferred ——
 *  「我休息前在做什么」这种问法模型不会先想到 load_tools,关着时它本就不在场,不占 defs。 */
export const CHAT_PRESET_RESIDENT: ReadonlySet<string> = new Set([
  'search_marketplace',
  'recommend_marketplace_plugin',
  'run_python', 'web_fetch', 'web_search', 'read_file', 'read_tool_output', 'display_file', 'pip_install', 'write_file',
  'load_tools', 'list_files', 'get_datetime', 'intelligent_ui_html', 'intelligent_ui', 'list_intelligent_cards', 'remember', 'read_computer_history', 'manage_human',
]);

/** chat 按需面(方案 §3.3 B 档):目录一行,load_tools 可解锁。
 *  calculator / generate_image 是静态 deferred(方案分区时在快照里不可见),纯计算/生图无副作用,一并列入。 */
export const CHAT_PRESET_DEFERRED: ReadonlySet<string> = new Set([
  'search_sessions', 'read_session', 'todo_write', 'todo_read', 'search_files', 'glob_files',
  'amadeus_list_notes', 'amadeus_read_note', 'amadeus_list_calendars', 'amadeus_list_events',
  'amadeus_list_tables', 'amadeus_query_table',
  'calculator', 'generate_image', 'edit_image', 'recover_image', 'read_log', 'log_event',
  'image_search', // 图随消息保存,不碰用户磁盘,所以不进 CHAT_HOST_DISK_HIDDEN
  'read_plugin_settings', // Explicit read-only plugin fields; source capability is checked independently.
  'session_status', // 只读:本会话的上下文占用 / 已花 token / 用时(「上下文还剩多少」多半就是在聊天里问的)
  'forsion_account', 'forsion_account_action', 'publish_web_page', // Forsion 账号:读额度 / 积分 / 套餐;动作每次由用户在卡上确认(approval:'always',聊天会话照样问)
  // 手机操控 T1 / T2(clientCapability 中央闸另管可见性;带能力的工具在 chat 面按能力放行)
  'phone_open', 'phone_navigate', 'phone_compose', 'phone_system', 'phone_control',
  'phone_observe', 'phone_tap', 'phone_type', 'phone_scroll', 'phone_key',
  'get_marketplace_plugin', // 商店条目详情:搜完拿到 ID、用户追问才用(搜索结果通常够推荐),不常驻
  // 商店投稿更新(官方 Forsion Extend 捆绑包里的引擎插件提供,见 CHAT_PRESET_OFFICIAL_PLUGIN):查 / 提交作者自己条目的新版本。
  // 提交那件每次由用户在卡上确认(approval:'always');定义与目录行文案(英文)在插件里。
  'store_check_update', 'store_submit_update',
  'store_check_new', 'store_submit_new', // 首次上架:查 / 提交作者的新条目(同上,提交那件每次卡上确认)
  'read_health_summary', // 官方健康包,经服务端检查该账号的 Agent 读取开关。
  // Agent 起草反馈(官方 Forsion Extend 捆绑包的引擎插件 agent-feedback):碰到 Forsion 自己的问题时起草一张反馈卡,发不发由用户在卡上定。
  'feedback_draft',
  'manage_widget', // 小组件:可见性由 widget.v1 握手管(见 manageWidget.ts)
  'forsion_guide', // 只读:Forsion 自家产品速查(用户问「Forsion Git 是什么」多半就在聊天里;D23 关的是技能体系,首方只读工具照放)
]);

/** chat 面里由官方插件(而不是核心)提供的工具。第三方插件注册同名工具照旧被 chat 面拒。 */
export const CHAT_PRESET_OFFICIAL_PLUGIN: ReadonlySet<string> = new Set(['read_health_summary', 'store_check_update', 'store_submit_update', 'store_check_new', 'store_submit_new', 'feedback_draft']);

/** D11 形态:chat 落在 host execMode 时(桌面 standalone 的 rootless 会话仍是 sandbox,这里是纵深防御),
 *  search_files/glob_files 按 cwd 爬用户真实磁盘且由模型发起 → 一并拒;generate_image 是 mode:'both' 却在 host 下
 *  往 cwd/generated/ 写真实磁盘(creview 二轮 #2)→ 同拒。display_file 不入列(交付原语)。 */
export const CHAT_HOST_DISK_HIDDEN: ReadonlySet<string> = new Set(['search_files', 'glob_files', 'generate_image', 'edit_image', 'recover_image']);

/** Agent 私聊主对话的正向面:只聊天、派活、转达,干活的工具留给它开的后台任务(toolRegistry.keepDirectChatFace 用)。
 *  私聊不是 preset(人格、技能、记忆、外接工具都照旧),所以不进 PRESET_TABLE,只和 chat 面用同一种写法:一份正向名单,缺省拒 ——
 *  新增的内置工具不会自动出现在私聊主对话里(directChatFace.test.ts 要求每件内置工具都归了类)。
 *  归类标准:一次调用就有结果的查询、设置、提醒、交付留下;产出内容、跑命令、操作电脑 / 浏览器、要连着调好几次的不留。
 *  数据卡(intelligent_ui)算产出内容:它只活在画它的那条回复里,不是能打开、能保存的文件,当不了成品;成品由后台任务存成文件交回来。
 *  带 clientCapability 的 phone_* 和 ui 指令留下还有一个原因:后台任务的 run 不带客户端能力,交给它也做不了。 */
export const DIRECT_CHAT_FACE: ReadonlySet<string> = new Set([
  // 派活与会话
  'start_session', 'send_to_session', 'list_linked_sessions', 'start_project_session', 'read_session', 'search_sessions', 'session_status',
  // 和用户说话、把成品递出去
  'ask_user', 'message_user', 'deliver_scheduled_file', 'display_file', 'open_path', 'desk_present', 'desk_screenshot',
  'team_say', 'exit_plan_mode',
  'agent_mail', 'inbox_send', 'inbox_read', 'inbox_mark', 'channel_send_file', 'channel_send_image',
  // 记忆与自己的笔记
  'remember', 'log_event', 'read_log', 'manage_human', 'manage_harness',
  // 只读的小查询
  'get_datetime', 'calculator', 'web_search', 'image_search', 'web_fetch', 'read_file', 'list_files', 'list_dir', 'glob_files', 'search_files',
  'read_document', 'view_image', 'view_video', 'transcribe_audio', 'read_tool_output', 'read_activity', 'read_computer_history',
  'forsion_account', 'forsion_guide', 'search_marketplace', 'get_marketplace_plugin', 'recommend_marketplace_plugin', 'review_loadout',
  'amadeus_list_notes', 'amadeus_read_note', 'amadeus_list_calendars', 'amadeus_list_events', 'amadeus_list_tables', 'amadeus_query_table', 'board_read', 'board_look', 'git_status',
  'list_processes', 'read_process_output',
  // 一步到位的设置、日程、提醒、管理
  'manage_schedule', 'manage_automation', 'manage_agent', 'manage_skill', 'manage_mcp', 'add_muse_todo', 'kill_process',
  'amadeus_create_event', 'amadeus_edit_event', 'amadeus_delete_event', 'amadeus_create_table', 'amadeus_change_table', 'amadeus_add_rows', 'amadeus_edit_rows', 'amadeus_delete_rows', 'forsion_account_action',
  'list_ui_commands', 'run_ui_command', 'set_ui_setting', 'app_settings', 'update_app_settings', 'session_settings', 'update_session_settings',
  'read_plugin_settings', 'propose_muse_settings', 'propose_muse_cloud', 'propose_muse_routine', 'propose_muse_config',
  'set_next_wake', 'set_chat_starters', 'set_automation_suggestions',
  'phone_open', 'phone_navigate', 'phone_compose', 'phone_system', 'phone_control',
  'phone_observe', 'phone_tap', 'phone_type', 'phone_scroll', 'phone_key',
  // 技能与按需工具
  'use_skill', 'load_tools',
]);

const EMPTY: ReadonlySet<string> = new Set();

/** work(缺省档)下也按需装载的工具(E2,§五「延迟候选」):60 天 per-tool 使用率低于
 *  2.3–3.1% 的盈亏平衡线,常驻 defs 不划算 —— 目录仍留一行,load_tools 可解锁。
 *  ⚠️ 其余 E2 工具都在自己的 ToolDef 上写 `deferred: true`(仓内既有约定),只有 read_document
 *  的定义住 `src/tools/hostExec.ts` —— 该文件正被另一条 lane 改(见 test/readDocumentDocx.test.ts),
 *  本轮不动它。
 *  // ponytail: 上限=一条名单。等 hostExec.ts 空出来,把这条搬去定义上的 `deferred: true` + deferHint,
 *  //           本 Set 随即清空(coding 档 CODING_PRESET_DEFERRED 已含 read_document,chat 档整族不在面上)。 */
const WORK_DEFERRED: ReadonlySet<string> = new Set(['read_document']);

/** work(preset 缺省)= 今天的行为,除 WORK_DEFERRED 这一份按需装载名单外零变化。 */
const WORK: PresetSpec = {
  toolFace: { face: EMPTY, rejectHostMode: false, hostDiskHidden: EMPTY, deferred: WORK_DEFERRED, officialPlugin: EMPTY },
  persona: 'keep',
  persistence: true,
  noPreamble: false,
  sketch: true,
  skills: true,
  hostExtras: true,
  hostWorkspace: true,
  planMode: true,
  groupChat: true,
  externalTools: true,
};

export const PRESET_TABLE: Record<Preset, PresetSpec> = {
  coding: {
    toolFace: { face: EMPTY, rejectHostMode: false, hostDiskHidden: EMPTY, deferred: CODING_PRESET_DEFERRED, officialPlugin: EMPTY },
    persona: 'suppress',
    persistence: true,
    noPreamble: true,
    sketch: true,
    skills: true,
    hostExtras: false,
    hostWorkspace: true,
    planMode: true,
    groupChat: true,
    externalTools: true,
    verbosity: 'low',
  },
  chat: {
    toolFace: {
      face: new Set([...CHAT_PRESET_RESIDENT, ...CHAT_PRESET_DEFERRED]),
      rejectHostMode: true,
      hostDiskHidden: CHAT_HOST_DISK_HIDDEN,
      deferred: CHAT_PRESET_DEFERRED,
      officialPlugin: CHAT_PRESET_OFFICIAL_PLUGIN,
    },
    persona: 'keep',
    persistence: false,
    noPreamble: false,
    sketch: true,
    skills: false,
    hostExtras: false,
    hostWorkspace: false,
    planMode: false,
    groupChat: false,
    externalTools: false,
    verbosity: 'low',
  },
};

/** 按 preset 取表行;缺省 = work。运行时非法值(any 调用方传 'bogus')同样回落 work,不返回 undefined 让下游解引用崩(creview 09-07 E9)。 */
export function presetOf(preset: Preset | undefined): PresetSpec {
  return (preset && PRESET_TABLE[preset]) || WORK;
}
