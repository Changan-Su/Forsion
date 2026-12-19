type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** 碰 id 之前的核对。run / session = 这个账号的库里查得到这条 run / 会话(查不到 404,别人的和不存在的一样;先于工作目录钳制,
 *  与 handler 自己「先查会话、再看请求体」的次序一致)。
 *  newSession = 会新建会话的接口里客户端给的会话 id:必须是 UUID(400);当场替当前账号认领,已被别的账号认领过 → 404(认领表见 multiAccountSqliteHost)。 */
export type Own = { kind: 'run'; param: string } | { kind: 'session'; param: string } | { kind: 'newSession'; body: string }
  /** sessionRef = 只读 / 删除接口里客户端给的会话 id(查询串或请求体):必须是 UUID(400);不认领。属于别的账号 → 标 req.foreignSession,
   *  handler 按「空的、没人用过的会话」回(与不存在的 id 一模一样)。 */
  | { kind: 'sessionRef'; query?: string; body?: string };
/** 客户端给的工作目录:必须在账号文件夹里。where = 'body'(建会话 / 改会话:project_path + agent_config.cwd / extraRoots)、
 *  'config'(会话配置:体本身就是 agent_config)、'run'(起 run:agent_config.cwd / extraRoots)。 */
export type Clamp = 'session' | 'config' | 'run';
/** quota = 这条会往账号文件夹里写东西:账号磁盘已满(services/accountStorage.ts)时回 507,读和删不受影响。 */
export interface RouteRule { method: Method; path: string; own?: Own[]; clamp?: Clamp; quota?: true; why: string }

/**
 * 接口白名单(第一段):对话(runs / SSE / 会话 / 审批)、Agent、记忆、技能。每条都读过 handler:
 * 只经按人分流的库(deps().host / deps().state → 当前账号的 state.db)、按人分流的路径(tanguHome() 派生)或已按人分的缓存拿数据。
 * File transfers require a streaming transport and are excluded from the JSON relay.
 */
export const ROUTE_ALLOWLIST: ReadonlyArray<RouteRule> = [
  // ── 对话:run ──
  { quota: true, method: 'POST', path: '/agent/runs', own: [{ kind: 'newSession', body: 'session_id' }], clamp: 'run', why: 'client session id must be a UUID; an id claimed by another account is 404 (session claim registry); the session is looked up / auto-created in this account DB; run row in this account DB; cwd clamped here and in runLoop' },
  { method: 'GET', path: '/agent/runs', why: 'lists runs from this account DB only (another account session id = no runs, same as an unknown id)' },
  { method: 'GET', path: '/agent/runs/:id/events', own: [{ kind: 'run', param: 'id' }], why: 'run looked up in this account DB first; replay from this account DB; live bus keyed by a run id that only exists here' },
  { method: 'POST', path: '/agent/runs/:id/abort', own: [{ kind: 'run', param: 'id' }], why: 'run looked up in this account DB first; abortRun also refuses another account run' },
  { method: 'POST', path: '/agent/runs/:id/steer', own: [{ kind: 'run', param: 'id' }], why: 'run looked up in this account DB first; enqueueSteer also refuses another account run' },
  { method: 'DELETE', path: '/agent/runs/:id/steer/:messageId', own: [{ kind: 'run', param: 'id' }], why: 'run looked up in this account DB first; cancelSteer also refuses another account run' },
  { method: 'POST', path: '/agent/runs/:id/compaction/skip', own: [{ kind: 'run', param: 'id' }], why: 'run looked up in this account DB first; operation id bound to that run' },
  // ── 对话:审批 / 询问(ask_user)──
  { method: 'POST', path: '/agent/runs/:runId/approvals/:approvalId', own: [{ kind: 'run', param: 'runId' }], why: 'run looked up in this account DB first; the approval registry checks the approval belongs to that run' },
  { method: 'POST', path: '/agent/runs/:runId/inquiries/:inquiryId', own: [{ kind: 'run', param: 'runId' }], why: 'run looked up in this account DB first; inquiry / ui / client-action registries check the id belongs to that run' },
  // ── 对话:会话 ──
  { method: 'POST', path: '/agent/solo/agent/:id/open', why: 'account-local Agent and Library; under the solo lock, reuse the session or check storage before creating and claiming a new one' },
  { method: 'GET', path: '/agent/sessions', why: 'SELECT from this account DB; busy flag from activeSessionIds() filtered by account' },
  { quota: true, method: 'POST', path: '/agent/sessions', clamp: 'session', why: 'server-generated UUID claimed for this account; row in this account DB; project_path / agent_config.cwd clamped' },
  { method: 'GET', path: '/agent/sessions/:id/detail', own: [{ kind: 'session', param: 'id' }], why: 'getOwnSession on this account DB (session looked up in this account DB before anything else: another account id = unknown id = 404)' },
  { method: 'PATCH', path: '/agent/sessions/:id', own: [{ kind: 'session', param: 'id' }], clamp: 'session', why: 'getOwnSession on this account DB (session looked up in this account DB before anything else: another account id = unknown id = 404); project_path clamped' },
  { method: 'DELETE', path: '/agent/sessions/:id', own: [{ kind: 'session', param: 'id' }], why: 'getOwnSession on this account DB (session looked up in this account DB before anything else: another account id = unknown id = 404); cascade delete in this account DB + checkpoints under this account home' },
  { method: 'GET', path: '/agent/sessions/:id/messages', own: [{ kind: 'session', param: 'id' }], why: 'session looked up in this account DB first (another account id = unknown id = 404); messages from this account DB' },
  { method: 'GET', path: '/agent/sessions/:id/config', own: [{ kind: 'session', param: 'id' }], why: 'getOwnSession on this account DB (session looked up in this account DB before anything else: another account id = unknown id = 404)' },
  { quota: true, method: 'PUT', path: '/agent/sessions/:id/config', own: [{ kind: 'session', param: 'id' }], clamp: 'config', why: 'getOwnSession on this account DB (session looked up in this account DB before anything else: another account id = unknown id = 404); cwd / extraRoots clamped' },
  { quota: true, method: 'PATCH', path: '/agent/sessions/:id/config', own: [{ kind: 'session', param: 'id' }], clamp: 'config', why: 'getOwnSession on this account DB (session looked up in this account DB before anything else: another account id = unknown id = 404); cwd / extraRoots clamped' },
  { method: 'GET', path: '/agent/sessions/:id/card-marks', own: [{ kind: 'session', param: 'id' }], why: 'getOwnSession on this account DB (session looked up in this account DB before anything else: another account id = unknown id = 404); card_marks column of that row' },
  { quota: true, method: 'POST', path: '/agent/sessions/:id/card-marks', own: [{ kind: 'session', param: 'id' }], why: 'getOwnSession on this account DB (session looked up in this account DB before anything else: another account id = unknown id = 404); per-key add-only merge into card_marks of that row' },
  // ── Agent ──
  { method: 'GET', path: '/agent/agents', why: 'listAgents() over this account agents/ (roster cache per account); cloud sync scope absent (no agentFiles brain)' },
  { quota: true, method: 'POST', path: '/agent/agents', why: 'saveAgent under this account agents/; cloud sync refused without an agentFiles brain' },
  { quota: true, method: 'PATCH', path: '/agent/agents/:slug', why: 'patchAgent under this account agents/' },
  { method: 'GET', path: '/agent/agents/:slug/memory', why: 'memory repository under this account agents/<slug>; cloud sync is a no-op without an agentFiles brain' },
  { quota: true, method: 'PUT', path: '/agent/agents/:slug/memory', why: 'memory repository under this account agents/<slug>' },
  // ── 记忆 / 日志(当前 Agent 的,本地记忆 brain 按路径走)──
  { method: 'GET', path: '/agent/memory', why: 'local memory brain under this account agents/<slug>' },
  { quota: true, method: 'POST', path: '/agent/memory', why: 'local memory brain under this account agents/<slug>' },
  { method: 'GET', path: '/agent/log', why: 'local memory brain under this account agents/<slug>/LOG' },
  { quota: true, method: 'POST', path: '/agent/log', why: 'local memory brain under this account agents/<slug>/LOG' },
  // ── 技能 ──
  { method: 'GET', path: '/agent/skills', why: 'local skills from this account skills/ + packaged / bundle skills (read-only); cloud skills off; ?sessionId= / ?projectPath= add that project\'s skills only for a session row in this account DB, and the folder must pass accountCwdDenied (services/projectSkillScope.ts)' },
  // ── 会话的工作区文件 / 上传(routes/workspace.ts 的多账号分支:<accountHome>/uploads/<sessionId>/,不碰进程级会话沙箱与云端存储)──
  { method: 'GET', path: '/agent/workspace/list', own: [{ kind: 'sessionRef', query: 'sessionId' }], why: 'lists <accountHome>/uploads/<sessionId> via confinedFs; another account session id answers like an unused id (empty)' },
  { method: 'GET', path: '/agent/workspace/read', own: [{ kind: 'sessionRef', query: 'sessionId' }], why: 'reads inside <accountHome>/uploads/<sessionId> via confinedFs; another account session id answers like an unused id (404)' },
  { method: 'GET', path: '/agent/workspace/download', own: [{ kind: 'sessionRef', query: 'sessionId' }], why: 'same as read, as a download' },
  { method: 'POST', path: '/agent/workspace/delete', own: [{ kind: 'sessionRef', body: 'sessionId' }], why: 'unlinks inside <accountHome>/uploads/<sessionId> via confinedFs; another account session id answers like an unused id (ok:false)' },
  { quota: true, method: 'POST', path: '/agent/workspace/upload', own: [{ kind: 'newSession', body: 'sessionId' }], why: 'client session id must be a UUID and is claimed for this account (taken by another account = 404); writes inside <accountHome>/uploads/<sessionId> via confinedFs; storage limit per file' },
  // ── 模型目录:进程那一份(同一份目录给所有人看);多账号模式去掉直连 provider 的 baseUrl,不报覆盖可写 ──
  { method: 'GET', path: '/agent/models', why: 'process model catalogue (the same for every account); direct provider baseUrl stripped in multi-account mode; per-model overrides read from this account config only' },
  // ── 待处理的审批 / 询问计数(services/pendingPromptIndex.ts 按账号分:条目记属主、只列当前账号的、清理只看当前账号的、版本号按账号数)──
  { method: 'GET', path: '/agent/approvals/pending', why: 'per-account view of the pending prompt index (entries tagged with their account; sweep and rev per account)' },
];

/** Workspace uploads use JSON. Only download returns raw bytes. */
export function accountWorkspaceRoute(method: string, path: string): boolean {
  return path.startsWith('/agent/workspace/') && ROUTE_ALLOWLIST.some(r => r.method === method && r.path === path);
}

/** Match the engine's own method and route table. The JSON relay carries no
 * multipart or binary bodies, no host paths and no extra methods. */
export function accountJsonRoute(method: string, path: string): boolean {
  if (path === '/health') return method === 'GET';
  if (path.startsWith('/agent/workspace/')) return false;
  const parts = path.split('/');
  return ROUTE_ALLOWLIST.some(rule => {
    if (rule.method !== method) return false;
    const route = rule.path.split('/');
    return route.length === parts.length && route.every((segment, index) =>
      segment.startsWith(':') ? /^[\w-]{1,100}$/.test(parts[index]!) : segment === parts[index]);
  });
}

/** Inbox and automation routes go through the host's per-account task scheduler instead of the JSON allowlist. */
export const taskPath = (route: string) => /^\/agent\/(?:inbox|special)(?:\/|$)/i.test(route)

export function validTaskRequest(path: string, body?: unknown): boolean {
  if (path.length > 8192 || path.split('?').length > 2) return false
  const [route, query] = path.split('?')
  const write = body !== undefined
  const inbox = route === '/agent/inbox' || route.startsWith('/agent/inbox/')
  const automation = route.startsWith('/agent/special/')
  if (inbox) {
    if (write) {
      if (!/^\/agent\/inbox\/(?:read-all|[\w-]{1,100}\/(?:patch|remove))$/.test(path) ||
          !body || typeof body !== 'object' || Array.isArray(body)) return false
    } else {
      if (route !== '/agent/inbox' && route !== '/agent/inbox/unread-count') return false
      for (const key of new URLSearchParams(query).keys())
        if (!['filter', 'limit', 'offset', 'projection', 'include'].includes(key)) return false
    }
  } else if (automation) {
    for (const [key, value] of new URLSearchParams(query)) {
      if (!(key === 'limit' && /^\d{1,3}$/.test(value)) && !(key === 'triggerId' && /^[\w-]{1,100}$/.test(value))) return false
    }
    if (write) {
      if (!/^\/agent\/special\/(?:muse\/triggers(?:\/[\w-]{1,100}\/remove)?|automation\/(?:triggers\/[\w-]{1,100}\/fire))$/.test(path) ||
          !body || typeof body !== 'object' || Array.isArray(body)) return false
    } else if (/^\/agent\/special\/automation\/executions\/[\w-]{1,100}\/runs\/[\w-]{1,100}$/.test(route)) {
      return /^triggerId=[\w-]{1,100}$/.test(query || '')
    } else if (route !== '/agent/special/muse/triggers' && route !== '/agent/special/automation/executions') return false
  } else return false
  return true
}

const TASK_READ_KEYS = ['filter', 'limit', 'offset', 'projection', 'include', 'triggerId']

/** Would a multi-account engine answer this GET for an account (`path` may carry a query)? The engine and the host
 *  stay the gate; a browser shell asks first so it does not send requests that are refused by design. */
export function accountReadAllowed(path: string): boolean {
  const [route, query] = path.split('?')
  if (taskPath(route)) {
    // The relay in front of the host drops query keys it does not forward; judge what would arrive.
    const kept = new URLSearchParams()
    for (const [key, value] of new URLSearchParams(query)) if (TASK_READ_KEYS.includes(key)) kept.append(key, value)
    return validTaskRequest(route + (kept.size ? '?' + kept : ''))
  }
  return accountJsonRoute('GET', route) || accountWorkspaceRoute('GET', route)
}
