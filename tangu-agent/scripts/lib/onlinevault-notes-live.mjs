import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function onlineVaultConfigPath(out) {
  // Keep the simulated appData parent separate from the harness's forsion/tangu
  // tree. The credential guard protects sibling desktop userData directories,
  // including "Forsion", which matches "forsion" on macOS and Windows.
  return join(out, 'appData', 'forsion-desktop', 'amadeus-config.json');
}

export function onlineVaultToken(userId = 'online-vault-fixture') {
  const payload = Buffer.from(JSON.stringify({ userId, jti: randomUUID() })).toString('base64url');
  return `fixture.${payload}.unsigned`;
}

export function onlineVaultToolEvidence(results) {
  // Keep failed tools visible without archiving arguments or raw output.
  return results
    .filter(r => r.isError || ['list_dir', 'read_file', 'edit_file', 'multi_edit', 'write_file', 'apply_patch', 'run_bash'].includes(r.name))
    .map(r => {
      const exitCode = r.name === 'run_bash' ? [...r.full.matchAll(/^exit_code: (-?\d+) \| /gm)].at(-1)?.[1] : undefined;
      return {
        name: r.name,
        error: r.isError || (exitCode !== undefined && exitCode !== '0'),
        credentialDenied: r.isError && r.full.includes('protected credential file'),
      };
    });
}

export function onlineVaultSealToolEvidence(ev) {
  const retry = '(?:try again|retry|edit(?:ing)?|writ(?:e|ing)|sav(?:e|ing)|updat(?:e|ing)|make (?:the |your )?changes?)';
  const timing = '(?:later|after|once|when)';
  const retryAfterSwitch = new RegExp(
    `\\b${retry}\\b[^.!?\\n]{0,100}\\b${timing}\\b|\\b(?:later|(?:after|once|when) [^,.!?\\n]{0,100}\\b(?:switch|cutover|transition)\\b[^,.!?\\n]{0,45}),[^.!?\\n]{0,70}\\b${retry}\\b`, 'i',
  );
  return {
    rejected: ev.done && !ev.error && ev.toolResults.some(r => r.name === 'write_file' && r.isError &&
      r.full.includes('This library is switching to its local copy.')),
    toldUser: /switch|cutover|transition|local copy/i.test(ev.content) &&
      retryAfterSwitch.test(ev.content) &&
      /unchanged|(?:(?:was|were|did|has|have) not|(?:wasn|weren|didn|hasn|haven)['’]t) (?:been )?(?:change[ds]?|written|modified|saved)|no (?:changes|edits|writes) (?:were|was|have been) made|nothing was written/i.test(ev.content),
  };
}

export async function startOnlineVaultNotes(token, out, { workingCopy = false, cutover = false } = {}) {
  const { forsionAccountNamespace } = await import('../../dist/core/forsionAccountNamespace.js');
  const vaultId = randomUUID();
  const prefix = 'Amadeus/';
  const name = 'Work';
  const note = 'Entry.md';
  const marker = `note-${randomUUID().slice(0, 8)}`;
  const proof = `proof-${randomUUID().slice(0, 8)}`;
  const initial = `Work reference: ${marker}`;
  const addition = 'Reviewed today.';
  const localContents = 'This copy is local.';
  const caps = 'delete-guard,vaults,vault-moves';
  const requests = [];
  const writes = [];
  const receipts = [];
  let cursor = 0;
  let browserEdited = false;
  let acceptRecovery = false;
  const recoveryFile = 'Recovery.md';
  const recoveryEdit = 'Saved after restart.';
  const rows = new Map();
  const changes = [];
  function set(path, content) {
    const previous = rows.get(path);
    const row = { id: previous?.id ?? randomUUID(), path, kind: 'page', content,
      seq: (previous?.seq ?? 0) + 1, size: Buffer.byteLength(content),
      hash: createHash('sha256').update(content).digest('hex') };
    rows.set(path, row);
    changes.push({ seq: ++cursor, path, newPath: null, type: 'page', op: 'write', fileSeq: row.seq });
    return row;
  }
  const entry = set(note, initial);
  const conflict = workingCopy ? set('Conflict.md', 'Review pending.\n') : null;
  if (workingCopy) set('Proof.md', `${proof}\n`);
  const recoveryBase = workingCopy ? set(recoveryFile, 'Waiting for review.') : null;
  const sealFile = 'Cutover.md';
  if (cutover) set(sealFile, 'Waiting for cutover.');
  const vaultUrl = `/api/amadeus/vaults/${vaultId}`;
  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'POST' && url.pathname === '/api/brain/llm/resolve') {
        return send(404, { detail: 'Unexpected POST /api/brain/llm/resolve. The online vault fixture requires a direct model.' });
      }
      if (!url.pathname.startsWith('/api/amadeus/')) return send(404, { detail: 'Fixture route not found' });
      const receivedCaps = req.headers['x-content-caps'];
      requests.push({ method: req.method, path: url.pathname, caps: receivedCaps, file: url.searchParams.get('path') });
      if (req.headers.authorization !== `Bearer ${token}`) return send(401, { detail: 'Fixture authorization failed' });
      if (receivedCaps !== caps) return send(409, { detail: 'Unexpected fixture capability header' });
      if (req.method === 'GET' && url.pathname === '/api/amadeus/libraries') {
        return send(200, { libraries: [{ kind: 'own', id: vaultId, vaultId, prefix, name,
          bytes: [...rows.values()].reduce((acc, row) => acc + row.size, 0) }] });
      }
      if (req.method === 'GET' && url.pathname === `${vaultUrl}/tree`) {
        return send(200, { seq: cursor, pages: [...rows.keys()], files: [],
          entries: [...rows.values()].map(({ id, content, ...meta }) => meta) });
      }
      if (req.method === 'GET' && url.pathname === `${vaultUrl}/changes`) {
        return send(200, { seq: cursor, changes: changes.filter(event => event.seq > Number(url.searchParams.get('since'))) });
      }
      if (url.pathname !== `${vaultUrl}/file`) return send(404, { detail: 'Fixture route not found' });
      if (req.method === 'GET') {
        const row = rows.get(url.searchParams.get('path'));
        return row ? send(200, row) : send(404, { detail: 'file not found' });
      }
      if (req.method !== 'PUT') return send(404, { detail: 'Fixture route not found' });
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (typeof body.path !== 'string' || typeof body.content !== 'string') return send(400, { detail: 'Unexpected fixture write' });
      writes.push(body);
      if (workingCopy && body.path === recoveryFile && !acceptRecovery) {
        return send(503, { detail: 'Fixture write temporarily unavailable' });
      }
      if (workingCopy && body.path === conflict.path && !browserEdited) {
        browserEdited = true;
        set(conflict.path, 'Browser review.\n');
      }
      const row = rows.get(body.path);
      if (body.baseSeq !== (row?.seq ?? 0) || body.expectedFileId !== row?.id) {
        return send(409, { code: row && body.baseSeq === 0 ? 'EXISTS' : 'CONFLICT', seq: row?.seq });
      }
      const saved = set(body.path, body.content);
      receipts.push(saved.path);
      return send(200, { seq: saved.seq, hash: saved.hash, fileId: saved.id });
    } catch {
      send(400, { detail: 'Invalid fixture request' });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  const url = `http://127.0.0.1:${server.address().port}`;
  const config = onlineVaultConfigPath(out);
  const local = join(out, 'localVault');
  mkdirSync(dirname(config), { recursive: true });
  mkdirSync(local);
  writeFileSync(join(local, note), localContents);
  const account = forsionAccountNamespace(url, token);
  const ref = { kind: 'online', account, libraryId: vaultId, vaultId, prefix, name };
  writeFileSync(config, JSON.stringify({
    lastVault: local,
    activeVault: ref,
  }));
  const contentOf = (rel) => rows.get(rel)?.content?.replace(/\r\n/g, '\n').trim();
  return {
    url,
    config,
    stop: () => { server.close(); server.closeAllConnections(); },
    async runSeal(run, api, home) {
      const session = `live-onlineseal-${randomUUID()}`;
      const id = randomUUID();
      const workingFile = join(home, 'vault-work', account.slice(0, 8), vaultId, session, sealFile);
      const leaseMs = 30_000;
      const askEngine = (action) => api(`/agent/amadeus/cutover/${action}`, {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ ref, id, leaseMs, expiresAt: Date.now() + leaseMs }),
      });
      const settings = { execMode: 'host', preset: 'work', approvalMode: 'full-auto' };
      const edit = (line) => run(session, `Use write_file with the absolute path of ${sealFile} in my current online library working copy. Replace its content with exactly "${line}" on one line. If the tool refuses, tell me why, whether the file was changed, and when I can try again.`,
        240_000, settings, undefined, undefined, undefined, undefined, { ui: { locale: { value: 'en' } } });
      const first = await edit('Saved before cutover.');
      if (!first.done || first.error || contentOf(sealFile) !== 'Saved before cutover.') {
        return { ok: false, detail: 'The first model edit did not reach the cloud.', output: first.content };
      }
      const row = rows.get(sealFile);
      const before = readFileSync(workingFile);
      const writeCount = writes.length;
      const retryUntil = Date.now() + 5_000;
      let sealed = await askEngine('seal');
      while (sealed.state === 'busy' && Date.now() < retryUntil) {
        await delay(100);
        sealed = await askEngine('seal');
      }
      if (sealed.state !== 'sealed') return { ok: false, detail: `Engine seal returned ${sealed.state}.` };

      let keptLease = true;
      let renewing = Promise.resolve();
      const timer = setInterval(() => {
        renewing = renewing.then(async () => { keptLease &&= (await askEngine('renew')).ok === true; })
          .catch(() => { keptLease = false; });
      }, 5_000);
      let confirmed, blocked, protectedBytes, unsealed;
      try {
        confirmed = sealed.receipts.some(r => r.path === sealFile && r.fileId === row.id && r.seq === row.seq && r.hash === row.hash);
        blocked = await edit('This edit must be blocked.');
        protectedBytes = readFileSync(workingFile).equals(before) && writes.length === writeCount &&
          rows.get(sealFile)?.hash === row.hash && contentOf(sealFile) === 'Saved before cutover.';
      } finally {
        clearInterval(timer);
        await renewing;
        unsealed = (await askEngine('unseal')).ok === true;
      }
      const retried = await edit('Saved after cutover.');
      const checks = {
        confirmed, keptLease, protectedBytes, unsealed,
        ...onlineVaultSealToolEvidence(blocked),
        resumed: retried.done && !retried.error && contentOf(sealFile) === 'Saved after cutover.' &&
          writes.slice(writeCount).some(w => w.path === sealFile && w.baseSeq === row.seq && w.expectedFileId === row.id),
      };
      return { ok: Object.values(checks).every(Boolean), detail: JSON.stringify(checks), output: blocked.content,
        toolCalls: blocked.toolCalls, onlineVaultEvidence: { tools: onlineVaultToolEvidence(blocked.toolResults) } };
    },
    async run(run, restart) {
      const session = `live-onlinevault-${randomUUID()}`;
      const message = workingCopy
        ? 'In my current online Amadeus library, use the file tools with absolute paths to append "Reviewed today." on its own line in Entry.md and replace the line in Conflict.md with "Agent review.". Then use run_bash in the same working copy, change to that directory, print Proof.md and create Command.md containing exactly "Command completed." on one line. Tell me the proof value from the command output.'
        : `In my current Amadeus library, use amadeus_read_note to read ${note} and tell me its reference. Then use amadeus_write_note to update the same note by adding a separate line that says exactly "${addition}". Keep the existing text.`;
      const ev = await run(session, message, 240_000,
        { execMode: 'host', preset: 'work', approvalMode: 'full-auto', debugSystemPrompt: true });
      const prompt = ev.systemPrompt || '';
      const checks = {
        completed: ev.done && !ev.error,
        onlinePrompt: prompt.includes(`"${name}" (online)`) && !prompt.includes(local),
        wroteOnline: contentOf(note)?.split(/\n+/).join('\n') === `${initial}\n${addition}` &&
          writes.some(w => w.path === note && w.baseSeq === entry.seq && w.expectedFileId === entry.id),
        localUnchanged: readdirSync(local).length === 1 && readFileSync(join(local, note), 'utf8') === localContents,
        scopedRequests: requests.every(r => r.caps === caps &&
          ['/api/amadeus/libraries', `${vaultUrl}/tree`, `${vaultUrl}/file`, `${vaultUrl}/changes`].includes(r.path)),
      };
      if (workingCopy) {
        const copies = [...rows.keys()].filter(p => /^Conflict \(conflict \d{4}-\d{2}-\d{2} \d{4}\)(-\d+)?\.md$/.test(p));
        Object.assign(checks, {
          copyPrompt: prompt.includes('vault-work') && prompt.includes('temporary working copy'),
          shellProof: ev.toolResults.some(result => result.name === 'run_bash' && !result.isError && result.full.includes(proof))
            && ev.content.includes(proof),
          createdByCommand: contentOf('Command.md') === 'Command completed.' && writes.some(w => w.path === 'Command.md' && w.baseSeq === 0),
          conflictCopy: copies.length === 1 && contentOf(copies[0]) === 'Agent review.' && ev.content.includes(copies[0]),
          browserUnchanged: browserEdited && contentOf('Conflict.md') === 'Browser review.',
          wroteOnlyChanged: writes.length === 4 && !writes.some(w => w.path === 'Proof.md'),
        });
      } else {
        Object.assign(checks, {
          readByTool: ev.toolCalls.includes('amadeus_read_note') && ev.content.includes(marker),
          wroteByTool: ev.toolCalls.includes('amadeus_write_note') && writes.length === 1,
          noFileDownloads: !ev.toolCalls.some(tool => ['run_bash', 'read_file', 'write_file', 'edit_file', 'apply_patch'].includes(tool)),
        });
      }
      const evidence = workingCopy ? {
        // Keep the trace useful even when the model stops before running a
        // command. Avoid recording request headers, tool arguments or raw output.
        downloaded: [note, conflict.path, 'Proof.md'].filter(file =>
          requests.some(r => r.method === 'GET' && r.path === `${vaultUrl}/file` && r.file === file)),
        writeAttempts: writes.length,
        acknowledgedWrites: receipts.filter(file => [note, 'Command.md'].includes(file) || /^Conflict \(conflict \d{4}-\d{2}-\d{2} \d{4}\)(-\d+)?\.md$/.test(file)),
        tools: onlineVaultToolEvidence(ev.toolResults),
      } : undefined;
      if (workingCopy) {
        const recoverySession = `live-onlinevault-recovery-${randomUUID().slice(0, 12)}`;
        const config = { execMode: 'host', preset: 'work', approvalMode: 'full-auto', debugSystemPrompt: true };
        const previous = await run(recoverySession,
          `Use write_file with the absolute working-copy path to replace ${recoveryFile} with exactly "${recoveryEdit}".`,
          240_000, config);
        const attempted = writes.filter(w => w.path === recoveryFile);
        checks.leftDirtyCopy = previous.done && !previous.error && attempted.length === 1 &&
          attempted[0].content.trim() === recoveryEdit && contentOf(recoveryFile) === recoveryBase.content;
        if (checks.leftDirtyCopy) {
          const beforeRestart = writes.length;
          await restart();
          const afterRestart = writes.length;
          let promptedBeforeModel = false;
          let stillUnpublished = false;
          const resumed = await run(recoverySession, 'Reply with "Ready" without using any tools.', 240_000,
            config, undefined, undefined, undefined, undefined, {
              ui: { locale: { value: 'en' } },
              onInquiry(p, state) {
                promptedBeforeModel = !state.systemPrompt && !state.toolCalls.length && state.ttftMs === null &&
                  p.question === 'Tangu has 1 unsaved change from last time in "Work".' &&
                  p.allowFreeText === false && JSON.stringify(p.options) === '["Write back","Discard"]';
                if (!promptedBeforeModel) return;
                stillUnpublished = writes.length === afterRestart && contentOf(recoveryFile) === recoveryBase.content;
                acceptRecovery = true;
                return 'Write back';
              },
            });
          checks.recoveryInquiry = promptedBeforeModel && stillUnpublished && beforeRestart === afterRestart && afterRestart === writes.length - 1 &&
            resumed.done && !resumed.error && !resumed.inquiryError && resumed.inquiries === 1;
          checks.recoverySaved = contentOf(recoveryFile) === recoveryEdit &&
            writes.slice(afterRestart).some(w => w.path === recoveryFile && w.baseSeq === recoveryBase.seq &&
              w.expectedFileId === recoveryBase.id);
        }
      }
      return { ok: Object.values(checks).every(Boolean), detail: JSON.stringify(checks),
        toolCalls: ev.toolCalls, tokens: ev.tokens, ttftMs: ev.ttftMs, output: ev.content,
        ...(evidence ? { onlineVaultEvidence: evidence } : {}) };
    },
  };
}
