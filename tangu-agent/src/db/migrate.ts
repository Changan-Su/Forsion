/**
 * agent-core 迁移：runs / steps / events 三张表（幂等）。
 * 被 migrate-all 的 microserver 扫描段自动执行，也可被模块内部调用。
 * 对齐设计文档 server/Documents/Tangu-Agent-云架构设计.md §4.2。
 * 注：agent_sandboxes 表在 Phase B 沙箱落地时追加。
 */
import { query, ddl, getDbType } from '../core/db.js';
import { deps } from '../seams/runtime.js';

/**
 * 两方言通吃的存量库补列:发裸 ALTER(经 ddl() 做 JSONB→TEXT 方言转换),只吞「列已存在」
 * (SQLite 报文 duplicate column / PG code 42701 already exists),其余 rethrow——权限/锁/IO/
 * 语法失败必须炸,否则启动装成功、首查爆列缺失。
 * ⚠️ 禁用 PG 专有的 ADD COLUMN IF NOT EXISTS:SQLite 报 near "EXISTS" 语法错,再包一层
 * catch warn 就是「迁移静默失败、老库永远缺列」(no such column: projectless 事故根因;
 * dialectSafety.test.ts 守禁,migrate.standalone.test.ts 守列集)。
 */
async function addColumnIfMissing(table: string, columnDdl: string): Promise<void> {
  try {
    await query(ddl(`ALTER TABLE ${table} ADD COLUMN ${columnDdl}`));
  } catch (e: any) {
    if (e?.code === '42701' || /duplicate column|already exists/i.test(String(e?.message || ''))) return;
    throw e;
  }
}

export async function runMigration(): Promise<void> {
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS agent_runs (
      id VARCHAR(36) PRIMARY KEY,
      session_id VARCHAR(36) NOT NULL,
      user_id VARCHAR(36) NOT NULL,
      app_id VARCHAR(50) NOT NULL DEFAULT 'ai-studio',
      status VARCHAR(16) NOT NULL DEFAULT 'queued',
      current_step INTEGER NOT NULL DEFAULT 0,
      model_id VARCHAR(128),
      sandbox_id VARCHAR(36),
      assistant_message_id VARCHAR(36),
      input JSONB,
      result JSONB,
      error TEXT,
      tokens_total INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_agent_runs_session ON agent_runs(session_id)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_agent_runs_user ON agent_runs(user_id)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_agent_runs_status ON agent_runs(status)`);

  await query(ddl(`
    CREATE TABLE IF NOT EXISTS agent_steps (
      id VARCHAR(36) PRIMARY KEY,
      run_id VARCHAR(36) NOT NULL,
      step_no INTEGER NOT NULL,
      llm_request JSONB,
      llm_response JSONB,
      tool_calls JSONB,
      tool_results JSONB,
      state_delta JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(run_id, step_no)
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_agent_steps_run ON agent_steps(run_id)`);

  if (getDbType() === 'sqlite') {
    const createProgress = `
      CREATE TABLE IF NOT EXISTS agent_call_progress (
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL,
        call_index INTEGER NOT NULL,
        call_id TEXT,
        name TEXT,
        state TEXT NOT NULL,
        side_effect TEXT NOT NULL,
        result TEXT,
        tool_call TEXT,
        content_offset INTEGER,
        content TEXT,
        reasoning TEXT,
        display_files TEXT,
        amendments TEXT,
        model_id TEXT NOT NULL,
        agent_slug TEXT,
        origin TEXT,
        timestamp INTEGER NOT NULL,
        PRIMARY KEY (run_id, message_id, call_index)
      )
    `;
    const host = deps().host;
    if (!host.transactionSync) await query(createProgress);
    else host.transactionSync(run => {
      const exists = run("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_call_progress'").length;
      run(createProgress);
      if (exists || !run('PRAGMA table_info(agent_runs)').some(c => c.name === 'resumed_by')) return;
      // 缺表时无法区分首次升级和进度丢失。只给尚未认领的旧任务留一条未知记录，绝不编造调用或工具结果。
      run(`INSERT INTO agent_call_progress (run_id, message_id, call_index, state, side_effect, model_id, timestamp)
        SELECT id, COALESCE(assistant_message_id, ''), -1, 'started', 'unknown', COALESCE(model_id, ''), 0
        FROM agent_runs WHERE status IN ('running', 'interrupted') AND resumed_by IS NULL
          AND CASE WHEN json_valid(input) THEN json_extract(input, '$.hostRecovery') = 1 ELSE 0 END`);
    });
  }

  await query(ddl(`
    CREATE TABLE IF NOT EXISTS agent_run_events (
      id BIGSERIAL PRIMARY KEY,
      run_id VARCHAR(36) NOT NULL,
      seq INTEGER NOT NULL,
      type VARCHAR(24) NOT NULL,
      payload JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(run_id, seq)
    )
  `));
  try {
    await query(`CREATE INDEX IF NOT EXISTS idx_agent_events_type_created ON agent_run_events(type, created_at)`);
  } catch (e: any) {
    // This index only shortens the budget query. Keep startup usable when the optional DDL is unavailable.
    console.warn('[agent-core] usage event index unavailable; continuing with the budget query full scan:', e?.message || e);
  }
  // idx_agent_events_run(run_id) 是上面 UNIQUE(run_id, seq) 自动索引的左前缀,纯冗余:dev 库实测它占 47MB、
  // 删掉后 run_id 查找照样走 UNIQUE 索引(2026-10-09)。老库在这里顺手删;两方言 DROP INDEX IF EXISTS 通用。
  await query(`DROP INDEX IF EXISTS idx_agent_events_run`);

  // 配置驱动 profile：per-app 覆盖(admin panel 可改;DB > 文件 > 基线)。所有方言都建(经 ddl()
  // 把 JSONB 转 SQLite TEXT),故 server / 远程 worker / standalone 共享同一表语义。
  // 故意不含 hostExec/historian/sandboxMode 列——部署级强制,绝不可经覆盖授予(红线)。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS app_profile_overrides (
      app_id VARCHAR(50) PRIMARY KEY,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      display_name VARCHAR(255),
      default_model_id VARCHAR(128),
      tool_builtins JSONB,
      capabilities JSONB,
      features JSONB,
      prompt_guidance JSONB,
      prompt_environment JSONB,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));

  // ── 第二轮新增表（本地 Special Agent + 上下文压缩;所有方言,ddl() 把 JSONB→SQLite TEXT）──
  // Special Agent 为本地特性(桌面/TUI)；云端建这些表只是防御性空表,零写入、零影响。

  // Muse 后台 agent 产出的 TODO 清单（本地隔离）。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS muse_todos (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      title TEXT NOT NULL,
      detail TEXT,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      source_session_id VARCHAR(36),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_muse_todos_user ON muse_todos(user_id, status)`);

  // Muse 给新对话页的开场建议(set_chat_starters 整组替换;本地特性,云端建空表零写入,同 muse_todos 纪律)。
  // status:active = 正在显示;replaced = 被下一组顶掉;dismissed = 用户点了 ×(30 天内不许再提);used = 点过并发出去了。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS muse_starters (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      text TEXT NOT NULL,
      source_kind VARCHAR(16) NOT NULL,
      source_label TEXT NOT NULL,
      source_ref TEXT,
      status VARCHAR(16) NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_muse_starters_user ON muse_starters(user_id, status)`);

  // Muse 给自动化首页的任务建议(set_automation_suggestions 整组替换;本地特性,云端建空表零写入)。
  // status:active = 正在显示;replaced = 被下一组顶掉;dismissed = 用户点了 ×(30 天内不许再提);used = 存成了规则。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS muse_automation_suggestions (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      title TEXT NOT NULL,
      why TEXT NOT NULL,
      source_kind VARCHAR(16) NOT NULL,
      source_label TEXT NOT NULL,
      source_ref TEXT,
      rule_json TEXT NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_muse_auto_sugg_user ON muse_automation_suggestions(user_id, status)`);

  // Muse 发进私聊、要用户点的卡(services/museCards.ts):状态住引擎,手机与桌面看到同一份。target_key = 'plugin:<id>' / 'feature:<名>' 等,判「提过没」用。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS muse_cards (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      kind VARCHAR(16) NOT NULL,
      target_key VARCHAR(160),
      payload TEXT NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      result TEXT,
      created_at BIGINT NOT NULL,
      decided_at BIGINT
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_muse_cards_user ON muse_cards(user_id, status, created_at)`);

  // 对话里主动推荐过的商店插件(services/storeOffers.ts):一个插件一行。本地特性,云端建空表零写入。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS store_offers (
      user_id VARCHAR(36) NOT NULL,
      item_id VARCHAR(128) NOT NULL,
      session_id VARCHAR(64) NOT NULL,
      status VARCHAR(16) NOT NULL,
      created_at BIGINT NOT NULL,
      decided_at BIGINT,
      PRIMARY KEY (user_id, item_id)
    )
  `));

  // 每周的插件推荐名单(services/storePicks.ts):一个用户一行。picks 空 = 还没生成过;tried_at = 上次开始生成。本地特性,云端建空表零写入。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS store_picks (
      user_id VARCHAR(36) PRIMARY KEY,
      picks TEXT,
      made_at BIGINT NOT NULL DEFAULT 0,
      tried_at BIGINT NOT NULL DEFAULT 0
    )
  `));
  // 用户找过、商店当时没有的:Agent 搜商店时用的那几个词,不是用户原话。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS store_needs (
      user_id VARCHAR(36) NOT NULL,
      need VARCHAR(160) NOT NULL,
      session_id VARCHAR(64) NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, need)
    )
  `));

  // 视频单子(services/videoTickets.ts):generate_video 写单,用户在卡上点「开拍」才拍。session_id = 摆在哪条对话里,source_session_id = 谁要的。
  // rev 是条件更新用的版本号。本地特性,云端建空表零写入。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS video_tickets (
      id VARCHAR(32) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      session_id VARCHAR(36) NOT NULL,
      source_session_id VARCHAR(36) NOT NULL,
      state VARCHAR(16) NOT NULL,
      rev INTEGER NOT NULL,
      data TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_video_tickets_session ON video_tickets(session_id)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_video_tickets_source ON video_tickets(source_session_id)`);

  // 写过分镜的对话:那份文件在哪、写到第几版(services/storyboard.ts)。内容只在文件里;这一行用来分清「没写过」「文件不见了」和「找到的是旧的一份」。
  // 本地特性,云端建空表零写入。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS storyboards (
      session_id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      path TEXT NOT NULL,
      rev BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )
  `));

  // 后台模型额度用完的停摆(services/museQuota.ts):一次停摆一行,state = JSON。界面、那封信里的卡、最近几轮都按 id 读它。
  // 本地特性,云端建空表零写入(同 muse_todos 纪律)。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS muse_quota_pauses (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      started_at BIGINT NOT NULL,
      ended_at BIGINT,
      state TEXT NOT NULL
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_muse_quota_pauses_user ON muse_quota_pauses(user_id, ended_at, started_at)`);

  // 无人值守 run 的**异步审批**清单(2026-09-10,Muse 权限档 ask/agent):越界写 / 跑命令不再卡死 run,
  // 而是落这里 → 用户(或代批 agent)裁决 → 引擎按**原参数**直接执行(services/pendingApprovals.ts)。
  // 本地特性,云端建空表零写入(同 muse_todos 纪律)。args=工具参数 JSON 原文;cwd=当时的工作目录(相对路径同解)。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS pending_approvals (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      session_id VARCHAR(36) NOT NULL,
      run_id VARCHAR(36),
      agent_slug VARCHAR(64),
      tool VARCHAR(64) NOT NULL,
      args TEXT,
      preview TEXT,
      reason TEXT,
      cwd TEXT,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      decided_by VARCHAR(16),
      note TEXT,
      result TEXT,
      dedupe_key VARCHAR(64),
      preview_version INTEGER,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      decided_at TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_pending_approvals_user ON pending_approvals(user_id, status, created_at)`);
  // 同 (用户, 工具+cwd+参数) 只允许一条 pending:并发排队撞索引 → 读端改用赢家的行(部分索引语法 SQLite/PG 同形)。
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pending_approvals_dedupe
    ON pending_approvals(user_id, dedupe_key) WHERE status = 'pending' AND dedupe_key IS NOT NULL`);



  // Special Agent（Historian/Muse）人类可读活动流（驱动工作视图）。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS special_agent_log (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      agent VARCHAR(16) NOT NULL,
      action VARCHAR(48) NOT NULL,
      detail TEXT,
      session_ref VARCHAR(36),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_special_agent_log_user ON special_agent_log(user_id, agent, created_at)`);

  // 会话压缩检查点：hydrate 时用 summary + through_timestamp 之后的消息重建上下文（前缀稳定,守 prompt-cache）。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS session_summaries (
      id VARCHAR(36) PRIMARY KEY,
      session_id VARCHAR(36) NOT NULL,
      summary TEXT NOT NULL,
      through_timestamp BIGINT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_session_summaries_session ON session_summaries(session_id)`);

  // WeChat Remote 绑定表：iLink bot token 只保存在本地 ~/.tangu/wechat/accounts.json，
  // DB 仅记录账号、peer 与 Tangu session 的绑定关系。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS tangu_wechat_accounts (
      id VARCHAR(128) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      wx_user_id VARCHAR(128),
      channel VARCHAR(16) NOT NULL DEFAULT 'wechat',
      status VARCHAR(24) NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_tangu_wechat_accounts_user ON tangu_wechat_accounts(user_id, status)`);

  await query(ddl(`
    CREATE TABLE IF NOT EXISTS tangu_wechat_bindings (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      channel VARCHAR(16) NOT NULL DEFAULT 'wechat',
      account_id VARCHAR(128) NOT NULL,
      peer_id VARCHAR(128),
      session_id VARCHAR(36) NOT NULL,
      remote_approval_mode VARCHAR(24) NOT NULL DEFAULT 'auto-edit',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_tangu_wechat_bindings_user ON tangu_wechat_bindings(user_id, is_active)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_tangu_wechat_bindings_account_peer ON tangu_wechat_bindings(account_id, peer_id, is_active)`);

  // 通道还欠哪些任务一句回话(channels/owedReplies.ts):run 的内存跟踪随重启消失,重启后照它接回 / 补发。
  // state:owed = 还没回;sending = 补发认领了;sent = 已回;dropped = 不回(按了停止 / 绑定没了 / 通道停用)。本地特性,云端空表。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS tangu_channel_replies (
      run_id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      channel VARCHAR(16) NOT NULL,
      account_id VARCHAR(128) NOT NULL,
      peer_id VARCHAR(128) NOT NULL,
      binding_id VARCHAR(36) NOT NULL,
      state VARCHAR(12) NOT NULL DEFAULT 'owed',
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_tangu_channel_replies_owed ON tangu_channel_replies(channel, state)`);

  // 用户收件箱(Inbox Space;本地特性,云端建空表零写入,同 muse_todos 纪律)。不进 StateStore,全程直连 query()。
  // 到期投递无定时器:读端过滤 deliver_at IS NULL OR deliver_at <= now 即「已投递」。
  // DELETE=软删(deleted_at):广播行硬删会破坏去重锚(唯一索引)与 MAX(created_at) 拉取游标 → 消息复活。
  // 广播行 created_at 存服务端 to_char 微秒原文(拉取游标原料);本地行走 DEFAULT CURRENT_TIMESTAMP。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS agent_mail (
      id VARCHAR(32) PRIMARY KEY,
      owner_key VARCHAR(64) NOT NULL,
      recipient VARCHAR(64) NOT NULL,
      sender TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      sent_at VARCHAR(32) NOT NULL,
      read_at VARCHAR(32),
      archived_at VARCHAR(32)
    )
  `));
  await query('CREATE INDEX IF NOT EXISTS idx_agent_mail_recipient ON agent_mail(owner_key,recipient,archived_at,sent_at)');

  await query(ddl(`
    CREATE TABLE IF NOT EXISTS inbox_messages (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      sender_kind VARCHAR(16) NOT NULL DEFAULT 'agent',
      sender_id VARCHAR(64),
      origin_broadcast_id VARCHAR(36),
      deliver_at TIMESTAMP,
      read_at TIMESTAMP,
      archived_at TIMESTAMP,
      deleted_at TIMESTAMP,
      attachments TEXT,
      expires_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_inbox_messages_user ON inbox_messages(user_id, archived_at, created_at)`);
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_messages_broadcast
    ON inbox_messages(user_id, origin_broadcast_id) WHERE origin_broadcast_id IS NOT NULL`);
  // 存量库补列:attachments = 广播物品 JSON {items:[...], claimed:bool};
  // expires_at = 过期后读端自动归档、附件不可领。
  await addColumnIfMissing('inbox_messages', 'attachments TEXT');
  await addColumnIfMissing('inbox_messages', 'expires_at TIMESTAMP');
  // thread = 服务端按业务事件投递的定向消息的判别 JSON(2026-09-22,目前只有反馈中心 {kind:'feedback',ticketId,event});
  // 阅读面板据此挂回复框。普通广播 / agent 信 / 系统消息一律 NULL。
  await addColumnIfMissing('inbox_messages', 'thread TEXT');
  // 广播英文版(2026-10-23,服务端 title_en/body_en):title/body 仍是中文;读端按界面语言挑,空则回落中文。
  await addColumnIfMissing('inbox_messages', 'title_en TEXT');
  await addColumnIfMissing('inbox_messages', 'body_en TEXT');
  // 谁标的已读:'muse' = Muse 替用户标的(收件箱行尾「Muse 已读」、撤回只认这个);用户自己碰过就清掉。
  await addColumnIfMissing('inbox_messages', 'read_by VARCHAR(16)');
  await addColumnIfMissing('inbox_messages', 'broadcast_kind VARCHAR(16)');
  // 发出后改写过的时刻(目前只有后台额度那封信):未读数接口据此告诉桌面「列表里有一封变了」。
  await addColumnIfMissing('inbox_messages', 'revised_at TIMESTAMP');
  // 本地系统信的重试键随原行保留（包括软删）。旧行和不带键的消息不进索引。
  await addColumnIfMissing('inbox_messages', 'idempotency_key TEXT');
  await addColumnIfMissing('inbox_messages', 'delivery TEXT');
  const inboxIndex = `CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_messages_idempotency
    ON inbox_messages(user_id, sender_kind, sender_id, idempotency_key) WHERE idempotency_key IS NOT NULL`;
  if (getDbType() === 'postgres' && !deps().host.isPGlite) {
    // IF NOT EXISTS 的查名与建索引之间有窗口。一个 DO 语句让连接池在同一连接、同一事务内先取锁再查名。
    await query(`DO $migration$
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('tangu.migrate'), hashtext('idx_inbox_messages_idempotency'));
        ${inboxIndex};
      END
    $migration$`);
  } else {
    await query(inboxIndex);
  }

  // 自动化动作链执行账本(本地特性,同 inbox 纪律直连 query())。真源在此;常驻 automation 会话里的
  // role='model' 合成消息只是它的人读投影。steps=JSON 数组 [{type,tool?,ok,summary}](TEXT,方言无关)。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS automation_executions (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      trigger_id VARCHAR(64) NOT NULL,
      origin VARCHAR(16) NOT NULL DEFAULT 'auto',
      status VARCHAR(16) NOT NULL,
      steps TEXT,
      error TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_automation_exec_trigger ON automation_executions(trigger_id, created_at)`);

  // 顺便问(/btw,services/aside.ts)落库:挂在某会话某条消息上的一段旁聊。turns = JSON 数组 [{question,quote?,answer}](TEXT,方言无关)。
  // 不进 chat_messages:不进主对话上下文、不被会话搜索 / Historian / 记忆扫到。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS chat_asides (
      id VARCHAR(36) PRIMARY KEY,
      session_id VARCHAR(36) NOT NULL,
      user_id VARCHAR(36) NOT NULL,
      message_id VARCHAR(36),
      turns TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_chat_asides_session ON chat_asides(session_id, created_at)`);

  // Agent 私聊的自动话题(services/dmTopics.ts):消息 → 话题名的旁表。不加 chat_messages 的列(那张表的列会被云端状态接口镜像)。
  // 没有行 = 没分;manual = 用户改过名 / 挪过段,后台不动。只有本机 Historian 写。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS dm_message_topics (
      message_id VARCHAR(36) PRIMARY KEY,
      session_id VARCHAR(36) NOT NULL,
      topic VARCHAR(80) NOT NULL,
      manual BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at BIGINT NOT NULL
    )
  `));
  await query(`CREATE INDEX IF NOT EXISTS idx_dm_message_topics_session ON dm_message_topics(session_id)`);
  // Agent 私聊的话题记忆(services/dmTopicMemory.ts):每个话题一份老消息的记忆,回放时替换线性摘要。同 dm_message_topics 只在本机、
  // 不加 chat_messages 的列、不同步。through_ts NULL = 过期(挪段 / 并名 / 删消息);row_ids = 这份记忆实际总结了哪些消息,
  // fingerprint = 那些消息的 id + 行版本的指纹,
  // 回放时现算一遍对不上也当过期。first_ts = 话题第一次出现的时间,目录按它排。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS dm_topic_memory (
      session_id VARCHAR(36) NOT NULL,
      topic VARCHAR(80) NOT NULL,
      summary TEXT NOT NULL,
      through_ts BIGINT,
      first_ts BIGINT NOT NULL,
      fingerprint VARCHAR(64),
      row_ids TEXT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (session_id, topic)
    )
  `));
  // 不回填:自动话题只分这一刻以后的消息(services/dmTopics.ts)。只写一次,已有就不动;写不进去 = 读不到 = 不分(不当成 0)。
  await query(`INSERT INTO global_settings ("key", value) VALUES ('dm_topics_since', ?) ON CONFLICT ("key") DO NOTHING`, [String(Date.now())])
    .catch(() => {});

  // 遥测计数账本(帮助改进 Forsion v2,services/telemetryLedger.ts):按 UTC 日 × 白名单事件 × 维度 × int 字段一格一个非负整数,
  // 不存任何文本。只有本机形态写(云端建空表零写入,同 muse_todos 纪律);Extend 只读完整的日子。保留 35 天。
  await query(ddl(`
    CREATE TABLE IF NOT EXISTS telemetry_ledger (
      day TEXT NOT NULL,
      event TEXT NOT NULL,
      dim TEXT NOT NULL DEFAULT '',
      field TEXT NOT NULL,
      n INTEGER NOT NULL,
      PRIMARY KEY (day, event, dim, field)
    )
  `));

  // ── 存量库补列(两方言公共段)────────────────────────────────────────────
  // CREATE TABLE IF NOT EXISTS 只管新库;老库(建库时 base schema 还没有这些列)必须显式
  // ALTER 补齐。本清单与 schemaStandalone.ts 同步演进:往 base schema 加列时这里同加一条
  // (migrate.standalone.test.ts 的「老库迁完 ⊇ 新建库」对比断言守住漂移)。
  const columnBackfills: Array<[table: string, columnDdl: string]> = [
    // 会话 kind(user|historian|muse):隔离 Special Agent 工作会话不进会话列表。
    ['chat_sessions', `kind VARCHAR(16) NOT NULL DEFAULT 'user'`],
    // Historian 会话摘要(人读:列表预览 / [[session:]] 引用第一跳;区别于 session_summaries 的压缩检查点)。
    ['chat_sessions', 'summary TEXT'],
    // Background Session 父链接:@讨论 / Historian 辅助讨论等隐藏子会话指回其来源会话,
    // 供 GET /agent/sessions/:id/background(右栏「子聊天」)持久列出。
    ['chat_sessions', 'parent_session_id VARCHAR(36)'],
    // 父子会话(services/childSessions.ts):「等你」标记(收尾问句置、下一轮开始清)+ 子会话待送回主会话的那一轮。
    ['chat_sessions', 'awaiting_user BOOLEAN NOT NULL DEFAULT FALSE'],
    ['chat_sessions', 'report_run_id VARCHAR(36)'],
    // 会话分支(/branch,方案「Chat 画布分支」10-18):分叉点 = 来源会话里那条消息的 id。有值 = 分支(parent_session_id 指树根),
    // 没值而有 parent_session_id = 子会话 / 后台会话。
    ['chat_sessions', 'fork_message_id VARCHAR(36)'],
    // Muse 主动发私聊(services/museDm.ts):最近一条主动消息的时刻 + 用户读到哪(毫秒)。未读 = proactive_at > last_read_at。
    ['chat_sessions', 'proactive_at BIGINT'],
    ['chat_sessions', 'last_read_at BIGINT'],
    // Historian 复盘标记:配合扫描谓词「last IS NULL OR last < updated_at」只复盘有新活动的会话。
    ['chat_sessions', 'historian_last_summary_at TIMESTAMP'],
    // 会话级 agent 配置 + emoji(桌面端会话设置)。
    ['chat_sessions', 'agent_config JSONB'],
    ['chat_sessions', 'emoji VARCHAR(32)'],
    // 用户亲手改过标题 / 动过图标:Historian 不再碰。放独立列不放 agent_config:配置写入是按键合并 / 整对象回落,会连带冲掉。
    ['chat_sessions', 'title_manual BOOLEAN NOT NULL DEFAULT FALSE'],
    ['chat_sessions', 'emoji_manual BOOLEAN NOT NULL DEFAULT FALSE'],
    // todo 工具(builtin:todo)的会话级任务清单。
    ['chat_sessions', 'todos JSONB'],
    // 任务卡 / 作品卡「处理过了」的记录(services/cardMarks.ts):跟会话走,同一台引擎的各端共用。
    // 放独立列不放 agent_config:配置写口有整对象替换 / 按顶层键覆盖,会连带冲掉(同 title_manual)。
    ['chat_sessions', 'card_marks JSONB'],
    // 项目工作区(本地/Cloud Project/无根会话显式分型)。projectless 不能拿 project_path/
    // project_name 双空来推断:历史默认 Cloud 会话也是双空。
    ['chat_sessions', 'project_path TEXT'],
    ['chat_sessions', 'project_name VARCHAR(255)'],
    ['chat_sessions', 'projectless BOOLEAN NOT NULL DEFAULT FALSE'],
    // 图片附件链路:hydrateHistory 读 chat_messages.attachments。
    ['chat_messages', 'attachments JSONB'],
    // agent 在对话区展示的文件(display_file / generate_image / 表情包):路径或内联 dataUrl 列表。
    ['chat_messages', 'display_files JSONB'],
    // 产出该消息的 agent slug(客户端据此还原头像/昵称;旧消息 NULL → 回退会话 agent)。
    ['chat_messages', 'agent_slug VARCHAR(64)'],
    // 消息来源:NULL = 一轮对话里产出的;'proactive' / 'proactive:todo' / 'proactive:approval' / 'proactive:card' / 'proactive:notice' = Agent 在后台主动发来的(客户端头上标「主动发来」)。
    ['chat_messages', 'origin VARCHAR(24)'],
    // 多通道:账号/绑定表补 channel 列(存量行默认 wechat;telegram/qq 复用同两张表)。
    ['tangu_wechat_accounts', `channel VARCHAR(16) NOT NULL DEFAULT 'wechat'`],
    ['tangu_wechat_bindings', `channel VARCHAR(16) NOT NULL DEFAULT 'wechat'`],
    ['tangu_wechat_bindings', 'paired_at BIGINT'],
    ['tangu_wechat_bindings', 'owner_last_inbound_at BIGINT'], // epoch ms, NULL until the owner sends a message
    // 压缩检查点的行内切点(09-15 自动压缩持久化):through_timestamp 之前的行整体被摘要覆盖,
    // 而 through_message_id 指向的那一行只覆盖到 through_tool_call_id 这个调用(含),其后的工具轮
    // hydrate 时原样回放。两列皆空 = 老语义(整行边界)。
    ['session_summaries', 'through_message_id VARCHAR(36)'],
    ['session_summaries', 'through_tool_call_id VARCHAR(128)'],
    // 与边界行同一毫秒、且整行进了摘要输入的其他行 id(JSON 数组,11-20)。NULL = 老检查点:同毫秒邻行一律原样回放(保守)。
    // 老三列语义不变,这一列只会把行从「没覆盖」升级成「已覆盖」→ 不认识它的旧引擎 / 旧网关读写都只会多回放、不会吞行。
    ['session_summaries', 'through_peer_ids TEXT'],
    // 待批行的预览口径版本(2026-09-26):NULL = 升级前的行(预览折叠 / 截断 / 写类只有一行摘要),永远批不了,
    // 由 pendingApprovals.retireLegacyPending 撤回;批准的抢占要求 ≥ PREVIEW_VERSION。
    ['pending_approvals', 'preview_version INTEGER'],
    // run 的持有进程 `<pid>:<启动时刻秒>`(本机 SQLite 才写,见 services/runOwner.ts):重启自愈据此探活,别的活着的引擎进程的 run 不碰
    //(TUI 与桌面共用 state.db;PI-DSH 评审 R2)。NULL = 云端 / 升级前的行 / 非 SQLite 本机库。
    ['agent_runs', 'owner VARCHAR(64)'],
    // 被停下的 run(status=interrupted)由哪个续跑 run 接了(中断任务续跑方案 B):启动恢复用它做「只认领一次」的 CAS。
    // '-' = 没自动续、只补了一条中断说明行。NULL = 还没处理。
    ['agent_runs', 'resumed_by VARCHAR(36)'],
    // 被停下那一刻(评审 #10):过期 / 崩溃计数的时间基准。启动恢复补标的行记它最后一次动静的时间(原 updated_at),不是补标那一刻。
    ['agent_runs', 'interrupted_at TIMESTAMP'],
    // 用户按停 / 急停 / 级联取消 / 通道下线(评审 #2):abortRun 当场记下,强杀后重启据此按 aborted 收尾、不续跑。
    ['agent_runs', 'cancel_requested VARCHAR(32)'],
    // Muse 待办的依据(2026-11-20,add_muse_todo 必填):JSON 数组 [{kind, source, quote}],卡片按 id 读。NULL = 升级前的行,卡上不画。
    ['muse_todos', 'evidence TEXT'],
  ];
  for (const [table, col] of columnBackfills) await addColumnIfMissing(table, col);
  await query(`CREATE INDEX IF NOT EXISTS idx_chat_sessions_parent ON chat_sessions(parent_session_id)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_chat_sessions_historian ON chat_sessions(app_id, archived, updated_at)`);

  // A SQLite secondary index already includes rowid as its final tie-breaker.
  const timeIndex = getDbType() === 'sqlite' ? 'COALESCE(timestamp, 0)' : 'COALESCE(timestamp, 0), id';
  await query(`CREATE INDEX IF NOT EXISTS idx_chat_messages_time ON chat_messages(session_id, ${timeIndex})`);
  if (getDbType() === 'sqlite') {
    // PG already exposes the row version through xmin. SQLite timestamps have second
    // precision, and multiple processes can edit the same row in that second.
    await addColumnIfMissing('chat_messages', 'history_version INTEGER NOT NULL DEFAULT 0');
    await query(`CREATE TRIGGER IF NOT EXISTS chat_messages_history_insert AFTER INSERT ON chat_messages
      BEGIN UPDATE chat_messages SET history_version = random() WHERE rowid = NEW.rowid; END`);
    await query(`CREATE TRIGGER IF NOT EXISTS chat_messages_history_version AFTER UPDATE OF
      timestamp, role, content, reasoning, tool_calls, tool_results, attachments, display_files, agent_slug, origin, model_id, is_error
      ON chat_messages BEGIN UPDATE chat_messages SET history_version = random() WHERE rowid = NEW.rowid; END`);
  }

  // ── 以下仅共享云库 / 外部 Postgres / PGlite(getDbType()='postgres')────────
  // sqlite 无 pg_constraint 目录;app_id 归位在 standalone 由 fixLegacyAppIds 无条件迁。
  if (getDbType() === 'postgres') {
    // 修复共享 files 表唯一约束漏掉 app_id 的 bug：parent_id='ROOT' 是跨 app 共享 sentinel，
    // 旧约束 (user_id, parent_id, name, is_deleted) 让两个 app 不能各自拥有同名顶级目录
    // （旧 'agent' app 占了 workspace → 'ai-studio' 建不了自己的 workspace，云端 snapshot 静默失败）。
    // 加上 app_id 即修复（仅放宽约束，存量行不会违反）。幂等。容错(并发/权限)是有意的,别收紧。
    try {
      const oldName = 'files_user_id_parent_id_name_is_deleted_key';
      const newName = 'files_user_app_parent_name_deleted_key';
      const hasNew = await query<any[]>(
        `SELECT 1 FROM pg_constraint WHERE conname = ? AND conrelid = 'files'::regclass`,
        [newName],
      );
      if (!hasNew.length) {
        await query(`ALTER TABLE files DROP CONSTRAINT IF EXISTS ${oldName}`);
        await query(`ALTER TABLE files ADD CONSTRAINT ${newName} UNIQUE (user_id, app_id, parent_id, name, is_deleted)`);
        console.log('✅ [agent-core] files 唯一约束已修正为含 app_id');
      }
    } catch (e: any) {
      console.warn('[agent-core] files 约束修正失败（可能并发或权限）：', e?.message || e);
    }

    // 会话 app_id 归位(2026-08-03,幂等):客户端此前 list/create 不带 app_id,Tangu 面(Web/桌面云)
    // 的会话被服务端兜底写成 'ai-studio',而它们的 run 一直显式带 'tangu'(agentRunService)——
    // 用 run 表当证据把纯 Tangu 会话迁回来。**只迁 run 全为 tangu 的**:混用会话(在 AI Studio 里
    // 也跑过的)留在 ai-studio,宁可 Tangu 列表少见一条,不让 AI Studio 的会话凭空消失。
    // 无 run 的空会话无证据,不迁。standalone(SQLite)由 fixLegacyAppIds 无条件迁,不走此分支。
    try {
      const r = await query<any[]>(
        `UPDATE chat_sessions SET app_id = 'tangu'
         WHERE app_id = 'ai-studio'
           AND id IN (SELECT session_id FROM agent_runs WHERE app_id = 'tangu' AND session_id IS NOT NULL)
           AND id NOT IN (SELECT session_id FROM agent_runs WHERE app_id <> 'tangu' AND session_id IS NOT NULL)
         RETURNING id`,
      );
      if (r?.length) console.log(`✅ [agent-core] 会话 app_id 归位:${r.length} 条 ai-studio → tangu(按 run 证据)`);
    } catch (e: any) {
      console.warn('[agent-core] 会话 app_id 归位失败(下次启动重试):', e?.message || e);
    }
  }

  console.log('✅ [agent-core] migrations done (agent_runs/agent_steps/agent_run_events)');
}
