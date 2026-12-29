// Use the packaged renderer and managed local engine in a temporary home.
// Only the synthetic sessions below may be imported or amended.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('./launch-electron.cjs')
const { ROOT, boot, launch } = require('./uiux-electron.cjs')

const fixtures = [['short', 8], ['long', 400], ['tools', 160], ['start', 4]].map(([name, count], i) => ({
  external_id: name, title: 'Sample ' + (i + 1) + ' ' + name,
  messages: Array.from({ length: count }, (_, n) => ({
    role: n % 2 ? 'assistant' : 'user', timestamp: Date.UTC(2026, 0, 1, i, 0, n),
    content: 'Study-' + name + '-' + n + '\n\n' + (n % 2
      ? 'A **summary** of the sample.\n\n- Morning review\n- Afternoon review\n\n' + 'The remaining results are consistent. '.repeat(4) + 'Study-' + name + '-' + n
      : 'Compare the morning and afternoon results for this sample.'),
  })),
}))

async function localRequest(win, route, body, deadline) {
  return win.evaluate(async ({ route, body, deadline }) => {
    // The engine can restart between the first ready notification and the config read.
    // Retry only these reads, within the original startup budget. Never repeat a POST.
    const remaining = () => {
      const ms = (deadline ?? 0) - Date.now()
      if (ms <= 0) throw Error('Managed engine unavailable')
      return ms
    }
    const read = async task => {
      if (deadline == null) return task()
      const ms = remaining()
      let timer
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Managed engine unavailable')), ms)
        })
        const value = await Promise.race([task(), timeout])
        remaining()
        return value
      } finally {
        clearTimeout(timer)
      }
    }
    let cfg
    for (;;) {
      cfg = await read(() => window.tangu.getConfig())
      const snapshot = cfg.backendState
      const live = await read(() => window.tangu.backendStatus())
      if (snapshot?.state === 'ready' && snapshot.pid && live?.state === 'ready' &&
          live.pid === snapshot.pid && live.url === snapshot.url) {
        if (cfg.mode !== 'managed') throw Error('Unexpected engine mode')
        if (cfg.backendUrl !== live.url || !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(live.url)) throw Error('Unexpected engine address')
        if (!cfg.token) throw Error('Missing local authorization')
        break
      }
      const delay = Math.min(150, remaining())
      await new Promise(resolve => setTimeout(resolve, delay))
    }
    const response = await fetch(cfg.backendUrl + route, {
      headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
      redirect: 'error', ...(body && { method: 'POST', body: JSON.stringify(body) }),
    })
    if (!response.ok) throw Error('Local fixture HTTP ' + response.status)
    return response.json()
  }, { route, body, deadline })
}

function addBackgroundRuns(db, id) {
  // Keep the reader's own rows fixed while an archived session has many unrelated events.
  const { user_id } = db.prepare('SELECT user_id FROM chat_sessions WHERE id=?').get(id)
  db.prepare("INSERT INTO chat_sessions(id,user_id,app_id,title,archived) VALUES('sample-archive',?,'tangu','Sample archive',1)").run(user_id)
  const run = db.prepare("INSERT INTO agent_runs(id,session_id,user_id,app_id,status) VALUES(?,'sample-archive',?,'tangu','done')")
  const event = db.prepare("INSERT INTO agent_run_events(run_id,seq,type,payload) VALUES(?,?,?,'{}')")
  for (let i = 0; i < 25_000; i++) {
    const key = 'background-' + i
    run.run(key, user_id)
    event.run(key, 1, 'usage')
    event.run(key, 2, 'turn_boundary')
    if (i < 20_834) event.run(key, 3, 'token')
  }
  const count = db.prepare(`SELECT count(DISTINCT r.id) AS runs, count(*) AS events FROM agent_runs r
    JOIN agent_run_events e ON e.run_id=r.id WHERE r.session_id='sample-archive'`).get()
  if (count.runs !== 25_000 || count.events !== 70_834) throw Error('Incomplete fixture')
  console.log('SESSION ' + JSON.stringify(count))
}

function addTools(home, id) {
  // The import endpoint accepts text only. Bind tool records to this import in our new database.
  const file = path.join(home, 'tangu', 'state.db')
  if (fs.realpathSync(file) !== path.join(fs.realpathSync(home), 'tangu', 'state.db')) throw Error('Unexpected data directory')
  const db = new (require('node:sqlite').DatabaseSync)(file)
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
    const rows = db.prepare("SELECT id FROM chat_messages WHERE session_id=? AND role='assistant' ORDER BY timestamp,rowid").all(id)
    if (rows.length !== fixtures[2].messages.length / 2) throw Error('Unexpected tool history')
    const update = db.prepare('UPDATE chat_messages SET tool_calls=?, tool_results=? WHERE id=? AND session_id=?')
    for (const [n, row] of rows.entries()) {
      const calls = Array.from({ length: 5 }, (_, i) => ({
        id: 'sample-' + n + '-' + i, type: 'function', ui_content_offset: 0,
        function: { name: 'read_file', arguments: JSON.stringify({ path: 'sample-' + i + '.md' }) },
      }))
      const results = calls.map(c => ({ tool_call_id: c.id, name: c.function.name, isError: false,
        elapsedMs: 90, content: 'Monthly observations. '.repeat(32) }))
      if (update.run(JSON.stringify(calls), JSON.stringify(results), row.id, id).changes !== 1) throw Error('Missing test message')
    }
    addBackgroundRuns(db, id)
    db.exec('COMMIT')
  } finally { db.close() }
}

async function managed(run) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-session-switch-'))
  let app
  try {
    const userData = path.join(home, 'data')
    const vault = path.join(home, 'notes')
    const workspace = path.join(home, 'workspace')
    for (const dir of [userData, userData + '-dev', vault, workspace]) fs.mkdirSync(dir)
    for (const dir of [userData, userData + '-dev']) {
      fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', defaultWorkspaceDir: workspace }))
      fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
    }
    const env = { ...process.env, TANGU_HOME: home, FORSION_WORKSPACE_DIR: workspace, TANGU_BACKEND_URL: '',
      TANGU_CLOUD_URL: 'http://127.0.0.1:1', TANGU_BROWSER_CDP: 'off', FORSION_CLIP_ENTRANCE: '0' }
    console.log('SESSION step launch')
    app = await electron.launch({ args: ['--user-data-dir=' + userData, '--lang=zh-CN', ROOT], cwd: ROOT, env, timeout: 60_000 })
    const win = await app.firstWindow({ timeout: 60_000 })
    console.log('SESSION step onboarding')
    await boot(app, win, { space: null })
    console.log('SESSION step engine')
    const deadline = Date.now() + 60_000
    await win.waitForFunction(async () => {
      const st = await window.tangu?.backendStatus?.()
      return st?.pid && st?.url
    }, null, { timeout: 60_000 })
    console.log('SESSION step import')
    const { results } = await localRequest(win, '/agent/sessions/import', {
      app_id: 'tangu', projectless: true, source: 'session-switch', conversations: fixtures,
    }, deadline)
    const ids = fixtures.map(f => results.find(r => r.external_id === f.external_id)?.session_id)
    if (!ids.every(id => /^[\da-f-]{36}$/i.test(id)) || new Set(ids).size !== fixtures.length) throw Error('Missing imports')
    console.log('SESSION step history')
    addTools(home, ids[2])
    await run(app, win, ids, 'local')

    // Record first pages, unchanged refreshes and cards only after local timings are collected.
    console.log('SESSION step refresh')
    const sessions = (await localRequest(win, '/agent/sessions?archived=false&app_id=tangu')).sessions.filter(s => ids.includes(s.id))
    if (sessions.length !== ids.length) throw Error('Missing replay conversation')
    const pages = new Map()
    for (const id of ids) {
      const route = '/agent/sessions/' + id + '/messages'
      const body = await localRequest(win, route + '?view=page&limit=24')
      if (!body.page || body.messages.length !== Math.min(24, fixtures[ids.indexOf(id)].messages.length)) throw Error('Unexpected first page')
      const known = JSON.stringify(body.page.versions)
      const refresh = await localRequest(win, route + '?view=page&limit=24&known=' + encodeURIComponent(known))
      if (refresh.messages.length || JSON.stringify(refresh.page.versions) !== known) throw Error('Unexpected refresh')
      pages.set(route, { body, refresh })
      if (body.page.older) pages.set(route + ':cards', await localRequest(win, route + '?view=cards&limit=24'))
    }
    return { sessions, pages, ids }
  } finally {
    try { if (app) await app.close() } finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
  }
}

function replay(pages, { path, method, url }) {
  if (method !== 'GET' || !pages.has(path)) return
  const query = url.searchParams
  if (query.get('view') === 'cards') return pages.get(path + ':cards')
  const { body, refresh } = pages.get(path)
  if (!query.has('known')) return body
  // The fixture is immutable. Keep page metadata and omit only messages the reader already has.
  const known = JSON.parse(query.get('known'))
  const messages = body.messages.filter(m => known[m.id] !== body.page.versions[m.id])
  return messages.length ? { ...body, messages } : refresh
}

async function compare(run) {
  const { sessions, pages, ids } = await managed(run)
  console.log('SESSION step replay')
  const mock = await launch({ tag: 'session-replay', isolateWorkspace: true, fixtures: { sessions, agents: [] },
    stubOverride: request => replay(pages, request) })
  try {
    const isolated = await mock.app.evaluate((_, dir) => process.env.FORSION_WORKSPACE_DIR === dir, path.join(mock.home, 'Default Workspace'))
    if (!isolated) throw Error('Replay workspace not isolated')
    await boot(mock.app, mock.win, { space: null })
    await run(mock.app, mock.win, ids, 'replay')
  } finally { await mock.close() }
}

module.exports = { compare, fixtures, localRequest }
