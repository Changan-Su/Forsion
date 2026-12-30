/**
 * 「可编剧的假引擎」:真 Electron e2e 的受控后端(scripts/*.e2e.cjs 共用)。
 *
 * 为什么需要它:聊天面的绝大多数行为是**引擎事件驱动**的(工具卡/审批/计划/用量/压缩/上下文分解),
 * 靠真引擎测就得等真模型——慢、贵、不确定。这里把 `POST /agent/runs` + SSE 换成按剧本回放:
 * 一次 run 喂一串写死的事件,于是「渲染进程收到这串事件后该长什么样」变成可断言的确定事实。
 * 桩同时**记录 UI 发来的请求**(答询问/批审批/回退等),反向断言接线(发的是不是那串 wire 约定)。
 *
 * 边界:它不证引擎自己对不对(那由 tangu-agent 的 vitest 覆盖),只证「渲染进程把事件接对了」。
 *
 * 产品版:演示舞台的脚本回放引擎 electron/stageEngine.ts 是照它搬的(路由面同,外加刷新后对话还在、在飞 run 列得出来等);
 * 这里加端点 / 改事件流语义时,那边要不要跟一份要一并想。
 */
const http = require('http')

/**
 * 事件流写法:{ type, payload, delay? }。seq 自动递增,末尾自动补 done(除非剧本自带 done/error)。
 * 特殊事件 `{ type: '__hold' }`:**不补 done、连接不关** —— 真引擎在等审批/等询问答案时正是这个样子
 * (工具阻塞在 requestInquiry 上,run 还没结束)。补 done 会让 UI 把待答询问判成 expired,
 * 计划卡的按钮当场消失 —— 那是剧本不真实,不是产品 bug(2026-08-18 第一版就栽在这)。
 * 答案 POST 到达后,桩自动补 inquiry_result + done 收尾,与真引擎同序。
 */
function sseLines(events) {
  let seq = 0
  return events.map((e) => ({ seq: ++seq, type: e.type, payload: e.payload || {}, delay: e.delay || 0 }))
}

// The override owns the streaming response until it closes.
const HANDLED = Symbol('stub-handled')

/**
 * 起一个桩后端。返回 { url, seen, queue, close }。
 *  - queue.push(events):给下一次 run 排一份剧本(不排=只回一条 done)
 *  - seen:UI 发来的请求记录(runs/configs(带 method:PUT 整对象 / PATCH 按键)/inquiries/approvals/search/checkpoints/restore/messagesDeleted/sessionCreates)
 *  - data:可改的静态数据(sessions/messages/models/searchHits/checkpoints)
 */
async function startStubEngine(data = {}) {
  const seen = {
    runs: [], configs: [], inquiries: [], approvals: [], approvalRules: [], search: [], checkpoints: 0, restore: [], messagesDeleted: [], sessionCreates: [],
    receipts: [], // HTML 卡渲染回执(#1089,POST /inquiries/rr_<callId>):{ runId, callId, body }
  };
  const queue = [];
  const state = {
    sessions: data.sessions || [],
    messages: data.messages || [],
    models: data.models || [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000 }],
    searchHits: data.searchHits || [],
    approvalRules: data.approvalRules || { base: 'auto-edit', allow: [], ask: ['run_bash:npm publish'], deny: [] },
    failApprovalRules: false,
    checkpoints: data.checkpoints || [],
    restoreReport: data.restoreReport || { restored: [], deleted: [], skipped: [], conflicts: [], failed: [] },
    /** >0 = POST /agent/runs 延迟这么多毫秒才应答(run 已记进 seen.runs)。 */
    runDelayMs: 0,
    /** true = POST /agent/runs 回 500(测「发送没被接受」的收尾)。 */
    failRuns: false,
    /** true = POST /agent/runs 对带来的 ui_state 回执 uiStateSeen(全收,同真引擎没超长时);缺省不回执 = 老引擎。 */
    uiStateReceipts: false,
    /** 消息接口一并带回的 ui_state_seen(#1097);缺省不带 = 老引擎。 */
    uiStateSeen: data.uiStateSeen,
    /** 置 true 后检索端点回 500(测「失败 ≠ 无结果」)。 */
    failSearch: false,
    /** 置 true = 扮没有 PATCH /agent/sessions/:id/config 的老引擎(回 404),测客户端回落整对象 PUT。 */
    noConfigPatch: false,
    // P1-K3:GET /agent/approvals/pending 的会话计数(会话列表「等你处理」点);改完调 setPending() 换 rev。
    pendingSessions: data.pendingSessions || [],
    pendingRev: 'stub:0',
    // P1-K3:GET /agent/approvals/stream 的条目(与引擎 routes/approvals.ts wireOf 同形:不含 preview / 参数);pushPrompt / removePrompt 改。
    prompts: data.prompts || [],
    // 主页仪表盘 owner → 名字 → { text, version };noHomes = 没有这组接口的旧引擎(404)
    homes: { human: new Map(), muse: new Map() },
    noHomes: false,
  };
  const promptStreams = new Set(); // 挂着的 /agent/approvals/stream 响应
  let promptSeq = 0;
  const promptFrame = (f) => { for (const r of promptStreams) { try { r.write(`data: ${JSON.stringify(f)}\n\n`) } catch { /* 已断 */ } } };
  const runs = new Map(); // runId -> events
  const open = new Map(); // runId -> 挂住的 SSE 响应(等审批/询问)

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    const json = (body, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const scripted = (result) => {
      if (result && result.__buffer) {
        res.writeHead(result.__code || 200, { 'Content-Type': result.contentType || 'application/octet-stream', ...result.headers });
        res.end(result.__buffer);
        return;
      }
      return json(result.__code ? result.body : result, result.__code || 200);
    };
    const body = async () => {
      let raw = '';
      for await (const c of req) raw += c;
      try { return JSON.parse(raw || '{}'); } catch { return { __raw: raw }; }
    };

    // Per-scenario overrides for persisted child sessions and configuration round trips.
    if (typeof data.override === 'function') {
      const result = await data.override({ path: p, method: req.method, url: u, body, headers: req.headers, req, res });
      if (result === HANDLED) return;
      if (result !== undefined) return scripted(result);
    }

    // 主页仪表盘(引擎 routes/human.ts):存在内存里,版本每写一次加一。不留底稿,所以不带 known / previous。
    const homeOwner = /^\/agent\/human\/home-dashboards\/(human|muse)$/.exec(p)?.[1];
    if (homeOwner && !state.noHomes) {
      const homes = state.homes[homeOwner];
      const file = (name) => (homes.has(name) ? { text: homes.get(name).text, version: String(homes.get(name).version) } : null);
      if (req.method === 'PUT') {
        const b = await body();
        const now = file(b.name)?.version ?? null;
        if (b.expected !== null && typeof b.expected === 'object') return json({ detail: 'stub: no bases' }, 400);
        if (b.expected !== now) return json({ detail: 'stub: home changed' }, 409);
        homes.set(b.name, { text: b.text, version: Number(now ?? 0) + 1 });
        return json({ version: file(b.name).version });
      }
      const name = u.searchParams.get('name');
      if (name === null) return json({ names: [...homes.keys()] });
      if (u.searchParams.has('base')) return json({});
      return json({ file: u.searchParams.has('previous') ? null : file(name) });
    }

    // ── run 生命周期 ──
    // 会话的运行状态查询(agentRunService.listSessionRuns):剧本回放没有「还在跑的 run」,恒空表。
    // 缺了它应用会弹「历史加载失败:Invalid run status response」—— 那条通知浮在右上角,能盖住被测按钮(coding-studio.e2e 实测)。
    if (p === '/agent/runs' && req.method === 'GET') return json({ runs: [] });
    if (p === '/agent/runs' && req.method === 'POST') {
      const b = await body();
      const id = `r${seen.runs.length + 1}`;
      seen.runs.push({
        runId: id, message: b.message, sessionId: b.session_id, agentConfig: b.agent_config,
        // 客户端声明的能力(插件沙箱台架核 plugin.sandbox-v2 真的随 run 发出去了)
        ...(Array.isArray(b.client_capabilities) ? { clientCapabilities: b.client_capabilities } : {}),
        // 插件经 secret_env 交给 run_bash 的秘密(青鸟的 B 站登录):台架反向断言它只在这里、不在 message 里
        ...(b.secret_env ? { secretEnv: b.secret_env } : {}),
        ...(Array.isArray(b.ui_state) ? { uiState: b.ui_state } : {}),
        // 附件记摘要(data 头 64 字符够解出 PNG 宽高);2 MB 以下的连 data 一起留(台架要验截图内容),更大的不留,免得把台架进程撑大
        attachments: Array.isArray(b.attachments) ? b.attachments.map((a) => ({ name: a && a.name, mimeType: a && a.mimeType, size: a && a.size, dataLen: String((a && a.data) || '').length, head: String((a && a.data) || '').slice(0, 64), ...(String((a && a.data) || '').length < 2_000_000 ? { data: a.data } : {}) })) : [],
      });
      runs.set(id, sseLines(queue.shift() || []));
      // 起 run 慢一拍(测「发送往返途中又来一句」这类在途竞态)
      if (state.runDelayMs) await new Promise((r) => setTimeout(r, state.runDelayMs));
      if (state.failRuns) return json({ detail: 'stub: run rejected' }, 500);
      const seenCards = state.uiStateReceipts && Array.isArray(b.ui_state) ? b.ui_state.map((c) => ({ callId: c.callId, documentId: c.documentId })) : [];
      return json({ runId: id, assistantMessageId: `a-${id}`, userMessageId: `u-${id}`, ...(seenCards.length ? { uiStateSeen: seenCards } : {}) });
    }
    if (/^\/agent\/runs\/[^/]+\/events$/.test(p)) {
      const id = p.split('/')[3];
      const events = (runs.get(id) || []).filter((e) => e.type !== '__hold');
      const hold = (runs.get(id) || []).some((e) => e.type === '__hold');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      for (const e of events) {
        if (e.delay) await new Promise((r) => setTimeout(r, e.delay));
        res.write(`data: ${JSON.stringify({ seq: e.seq, type: e.type, payload: e.payload })}\n\n`);
      }
      if (hold) { open.set(id, { res, seq: events.length }); return; } // 挂住:等答案来了再收尾
      if (!events.some((e) => e.type === 'done' || e.type === 'error')) {
        res.write(`data: ${JSON.stringify({ seq: events.length + 1, type: 'done', payload: {} })}\n\n`);
      }
      return res.end();
    }
    // 停止:与真引擎同序 —— 先在事件流上发 error{aborted} 并收尾(agentLoop 的 catch),等 run 落定后才回
    // { settled, status }(runs.ts waitForRunSettlement)。UI 在「停止中」把那条终态缓存,确认后重放。
    // 没有这条,UI 的 abortRunAndWait 等满 10s 报「停止未确认」,run 永远不收尾。
    if (/^\/agent\/runs\/[^/]+\/abort$/.test(p) && req.method === 'POST') {
      const runId = p.split('/')[3];
      seen.aborts = [...(seen.aborts || []), runId];
      const o = open.get(runId);
      if (o) {
        o.res.write(`data: ${JSON.stringify({ seq: ++o.seq, type: 'error', payload: { error: 'aborted', aborted: true, content: '' } })}\n\n`);
        o.res.end();
        open.delete(runId);
        await new Promise((r) => setTimeout(r, 50)); // 让 UI 先收到终态帧再拿到确认,与真引擎同序
      }
      return json({ success: true, settled: true, status: 'aborted' });
    }
    if (/^\/agent\/runs\/[^/]+\/inquiries\/[^/]+$/.test(p)) {
      const b = await body();
      const runId = p.split('/')[3];
      const inquiryId = decodeURIComponent(p.split('/').pop());
      // 渲染回执借的是这条路,不是在答询问:只记下来,不续播、不收尾挂住的 run(与真引擎 routes/approvals.ts 的 rr_ 分支同口径)
      if (inquiryId.startsWith('rr_')) { seen.receipts.push({ runId, callId: inquiryId.slice(3), body: b }); return json({ ok: true }); }
      seen.inquiries.push({ inquiryId, answer: b.answer });
      // 与真引擎同序:兑现 → 广播 inquiry_result → run 收尾
      const o = open.get(runId);
      if (o) {
        o.res.write(`data: ${JSON.stringify({ seq: ++o.seq, type: 'inquiry_result', payload: { inquiryId, answer: b.answer } })}\n\n`);
        o.res.write(`data: ${JSON.stringify({ seq: ++o.seq, type: 'done', payload: {} })}\n\n`);
        o.res.end();
        open.delete(runId);
      }
      return json({ ok: true });
    }
    // custom 审批档规则(H2):内存里存一份,PUT 后 GET 读得回来 —— 编辑器的往返靠它
    if (p === '/agent/approval-rules') {
      // 读失败开关(同 failSearch):验「读不到时绝不渲染表单」——空表单与「从没配过」长得一样,
      // 一点保存就把 deny 名单整片清空落盘。
      if (state.failApprovalRules) return json({ detail: 'boom' }, 500);
      if (req.method === 'PUT') {
        const b = await body();
        state.approvalRules = { ...state.approvalRules, ...b };
        seen.approvalRules.push(b);
        return json({ ok: true, rules: state.approvalRules });
      }
      return json(state.approvalRules);
    }
    // P1-K3:待批索引的计数面(?rev= 未变 → unchanged,与真引擎同形)
    if (p === '/agent/approvals/pending' && req.method === 'GET') {
      seen.pending = (seen.pending || 0) + 1;
      if (u.searchParams.get('rev') === state.pendingRev) return json({ rev: state.pendingRev, unchanged: true });
      return json({ rev: state.pendingRev, sessions: state.pendingSessions });
    }
    // P1-K3:本机待批流(桌面主进程 approvalDelivery 订阅):快照 → added / removed;15s 一次 `: hb`(对方 45s 读空闲看门狗)。
    if (p === '/agent/approvals/stream' && req.method === 'GET') {
      seen.promptStreams = (seen.promptStreams || 0) + 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const hb = setInterval(() => { try { res.write(': hb\n\n') } catch { /* 已断 */ } }, 15_000);
      promptStreams.add(res);
      req.on('close', () => { clearInterval(hb); promptStreams.delete(res); });
      res.write(': open\n\n');
      res.write(`data: ${JSON.stringify({ type: 'snapshot', rev: `stub-p:${promptSeq}`, items: state.prompts })}\n\n`);
      return;
    }
    if (/^\/agent\/runs\/[^/]+\/approvals\/[^/]+$/.test(p)) {
      const b = await body();
      seen.approvals.push({ approvalId: p.split('/').pop(), runId: p.split('/')[3], ...b });
      return json({ ok: true });
    }

    // ── 会话面 ──
    if (p === '/agent/sessions/search') {
      seen.search.push({ q: u.searchParams.get('q'), limit: u.searchParams.get('limit') });
      if (state.failSearch) return json({ detail: 'boom' }, 500); // 供 UI 断言「失败 ≠ 无结果」
      const q = (u.searchParams.get('q') || '').toLowerCase();
      return json({ hits: q ? state.searchHits.filter((h) => JSON.stringify(h).toLowerCase().includes(q)) : [] });
    }
    if (/^\/agent\/sessions\/[^/]+\/checkpoints$/.test(p)) {
      seen.checkpoints += 1;
      return json({ checkpoints: state.checkpoints });
    }
    if (/^\/agent\/sessions\/[^/]+\/checkpoints\/restore$/.test(p)) {
      seen.restore.push(await body());
      return json(state.restoreReport);
    }
    if (/^\/agent\/sessions\/[^/]+\/messages\/delete$/.test(p)) {
      const b = await body();
      seen.messagesDeleted.push(b.ids || []);
      return json({ ok: true, deleted: (b.ids || []).length });
    }
    if (p === '/agent/sessions' && req.method === 'GET') return json({ sessions: state.sessions });
    if (p === '/agent/sessions' && req.method === 'POST') {
      seen.sessionCreates.push(await body()); // 建会话请求原样记下(落点 / 模型 / 初始配置可反向断言);应答照旧
      const s = { ...state.sessions[0], id: `s-new-${state.sessions.length}`, title: 'New Chat' };
      state.sessions = [s, ...state.sessions];
      return json({ session: s });
    }
    if (/^\/agent\/sessions\/[^/]+\/messages$/.test(p)) return json({ messages: state.messages, ...(state.uiStateSeen ? { ui_state_seen: state.uiStateSeen } : {}) });
    if (/^\/agent\/sessions\/[^/]+\/config$/.test(p)) {
      // data.sessionConfigs[sid] 可给个别会话换存值(如云端 sandbox 会话);缺省 = 本机 host 会话。
      const fixed = (data.sessionConfigs || {})[p.split('/')[3]] || { execMode: 'host', approvalMode: 'auto-edit' };
      if (req.method === 'PUT' || req.method === 'PATCH') {
        const config = await body();
        seen.configs.push({ sessionId: p.split('/')[3], method: req.method, config });
        // 扮老引擎:没有按键合并的 PATCH 路由 → 客户端该回落整对象 PUT
        if (req.method === 'PATCH' && state.noConfigPatch) return json({ detail: `Cannot PATCH ${p}` }, 404);
        // 应答同真引擎 = 落库后的整份配置(客户端按它认「存上的是哪一档」):PUT 整对象替换,PATCH 并进(null 删键)
        const stored = req.method === 'PUT' ? config : { ...fixed, ...config };
        return json({ agent_config: Object.fromEntries(Object.entries(stored).filter(([, v]) => v !== null)) });
      }
      return json({ agent_config: fixed });
    }
    if (/^\/agent\/sessions\/[^/]+\/background$/.test(p)) return json({ background: [] });
    // modelsMeta:/agent/models 的其它顶层字段(contextWindowCap / modelOverridesWritable …),用例按需给
    if (p === '/agent/models') return json({ models: state.models, defaultModelId: state.models[0]?.id, directProviders: data.directProviders || [], ...(data.modelsMeta || {}) });
    if (p === '/agent/agents') return json({ agents: data.agents || [] });
    if (p === '/agent/agents-meta') return json({ defaultSlug: 'xyra', order: [] });
    if (p === '/agent/engines') return json({ engines: data.engines || [] });
    if (/^\/agent\/engines\/[^/]+\/capabilities$/.test(p)) return json({ models: [], commands: [] });
    // 通道轮询(15s):不给这个端点的话 catch-all 缺 channels 字段,毒化 channelsStore → 侧栏崩「not iterable」
    if (p === '/agent/channels') return json({ channels: [], available: false });

    // 用例自定义端点(data.handle):返回 undefined = 不认领,落到下面的 catch-all。
    // 给 Muse Space / 特殊视图这类「桩里没写过的端点」用,不必每加一个面就改一次桩。
    if (typeof data.handle === 'function') {
      const r = await data.handle({ path: p, method: req.method, url: u, body });
      if (r !== undefined) return scripted(r);
    }


    // 其余给「空但结构正确」的应答:桌面启动会摸不少端点,少一个就卡在加载态。
    return json({
      ok: true, items: [], list: [], data: [], skills: [], agents: [], tools: [], commands: [],
      engines: [], providers: [], background: [], messages: [], sessions: [], checkpoints: [], hits: [], runs: [], // runs:GET /agent/runs?session_id= 的在飞列表(缺了桌面报「历史加载失败」)
    });
  });

  // WebSocket 端点(如实时通话 /agent/realtime)由台架自己接:stub 不依赖 ws,只把 upgrade 交出去。
  if (typeof data.upgrade === 'function') server.on('upgrade', data.upgrade);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    seen,
    state,
    /** 给下一次 run 排剧本。 */
    script: (events) => queue.push(events),
    /** 让一条 `__hold` 挂住的 run 按给定事件收尾(缺省 = 正常 done)。run 不在挂住态返回 false。 */
    /** 往挂住的 run 推几条事件,连接不关(测 run 中途的 turn_boundary 之类)。 */
    emit: (runId, events) => {
      const o = open.get(runId)
      if (!o) return false
      for (const e of events) o.res.write(`data: ${JSON.stringify({ seq: ++o.seq, type: e.type, payload: e.payload || {} })}\n\n`)
      return true
    },
    finish: (runId, events = [{ type: 'done', payload: {} }]) => {
      const o = open.get(runId)
      if (!o) return false
      for (const e of events) o.res.write(`data: ${JSON.stringify({ seq: ++o.seq, type: e.type, payload: e.payload || {} })}\n\n`)
      o.res.end()
      open.delete(runId)
      return true
    },
    /** P1-K3:换一份待批计数(rev 随之前进,客户端下一轮拉到整份)。 */
    setPending: (sessions) => { state.pendingSessions = sessions; state.pendingRev = `stub:${Number(state.pendingRev.split(':')[1]) + 1}`; },
    /** P1-K3:待批流上架一条(item 与 wireOf 同形),推 added 帧。 */
    pushPrompt: (item) => { state.prompts = [...state.prompts, item]; promptFrame({ type: 'added', rev: `stub-p:${++promptSeq}`, item }); },
    /** P1-K3:待批流下架一条(对方先答 / 中止),推 removed 帧。 */
    removePrompt: (id, outcome = 'approved', by) => {
      const it = state.prompts.find((x) => x.id === id);
      state.prompts = state.prompts.filter((x) => x.id !== id);
      promptFrame({ type: 'removed', rev: `stub-p:${++promptSeq}`, id, sessionId: it?.sessionId || '', outcome, ...(by ? { by } : {}) });
    },
    close: () => {
      for (const o of open.values()) { try { o.res.end() } catch { /* ignore */ } }
      for (const r of promptStreams) { try { r.end() } catch { /* ignore */ } }
      server.close();
    },
  };
}

module.exports = { startStubEngine, HANDLED };
