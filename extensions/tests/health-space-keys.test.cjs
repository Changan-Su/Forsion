const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { setImmediate } = require('node:timers/promises');
const { Window } = require(require.resolve('happy-dom', { paths: [join(__dirname, '../../desktop')] }));

const source = readFileSync(join(__dirname, '../forsion-health/main.js'), 'utf8');
const setup = new Function('ctx', 'document', 'console', 'navigator', source);
const nameOf = (id) => 'space.' + createHash('sha256').update(id).digest('hex').slice(0, 32);
const first = randomUUID(), second = randomUUID(), fresh = randomUUID();

function storage(data, entries = {}) {
  const keys = new Map(Object.entries(entries).map(([id, value]) => [nameOf(id), value]));
  const ops = [];
  const store = {
    data, keys, ops,
    async loadData() {
      ops.push('load');
      return structuredClone(store.data);
    },
    async saveData(next) {
      ops.push('save');
      store.data = structuredClone(next);
    },
    secrets: {
      async get(name) {
        ops.push('get');
        return keys.get(name) ?? null;
      },
      async set(name, value) {
        ops.push('set');
        keys.set(name, value);
      },
      async delete(name) {
        ops.push('delete');
        keys.delete(name);
      },
    },
  };
  return store;
}

function open(t, store, { id = 'one', userId, connected = true, locks = { request: (_, run) => run() } } = {}) {
  const win = new Window();
  const doc = win.document;
  const summaries = [], warnings = [];
  let view, changed, grantId = connected ? 'revision' : null;
  const app = {
    summaries, warnings, doc, confirmedId: id,
    async idle() {
      const deadline = Date.now() + 3000;
      while (doc.querySelector('[role=status]')) {
        assert.ok(Date.now() < deadline, 'Health did not finish loading');
        await setImmediate();
      }
    },
    switchTo(next) {
      id = next;
      changed();
    },
    async click(label) {
      const button = [...doc.querySelectorAll('button')].find((b) => b.textContent === label);
      assert.ok(button && !button.disabled, 'Expected an enabled ' + label + ' button');
      await button.onclick();
    },
    async pair() {
      await app.idle();
      await app.click(connected ? 'relink' : 'connect');
      const input = doc.querySelector('input');
      input.value = '0'.repeat(16);
      input.oninput();
      await app.click('confirm');
    },
  };
  const ctx = {
    i18n: { define: () => (key) => key },
    ui: { confirm: async () => true },
    addStyle() {},
    registerView(spec) { view = spec; },
    loadData: () => store.loadData(),
    saveData: (next) => store.saveData(next),
    secrets: store.secrets,
    account: {
      status: async () => ({ loggedIn: true, userId }),
      subscribe(listener) { changed = listener; },
      async request(path, init) {
        const reply = (data) => ({ ok: true, json: async () => data });
        switch (path) {
          case '/wellness/status':
            return reply({ accountId: id, connected, configured: true, grantId, ...app.status });
          case '/wellness/summary':
            summaries.push(JSON.parse(init.body).spaceKey);
            if (store.revoked && summaries.at(-1) === store.revoked)
              return { ok: false, json: async () => ({ code: 'device_pairing_required' }) };
            return reply({ days: [] });
          case '/wellness/xiaomi/start':
            return reply({ url: 'https://account.xiaomi.com/oauth2/authorize' });
          case '/wellness/xiaomi/confirm':
            connected = true;
            grantId = 'renewed';
            app.onConfirm?.();
            return reply({ accountId: app.confirmedId, spaceKey: fresh, grantId, ...app.response });
          case '/wellness/xiaomi':
            assert.equal(init.method, 'DELETE');
            connected = false;
            grantId = null;
            return reply({});
          default:
            throw new Error('Unexpected request');
        }
      },
    },
  };
  setup(ctx, doc, { warn: (...args) => warnings.push(args) }, { locks });
  let unmount = view.mount(doc.body);
  app.close = () => {
    unmount?.();
    unmount = null;
  };
  t.after(() => {
    app.close();
    win.close();
    const logged = warnings.flat().join(' ');
    assert.ok(![first, second, fresh, id].some((value) => value && logged.includes(value)), 'Sensitive log');
  });
  return app;
}

test('migrates the signed-in account using a bounded UTF-8 digest and reopens without plaintext', async (t) => {
  const id = '日/Work +'.repeat(16);
  const store = storage({ [id]: first });
  const app = open(t, store, { id });
  await app.idle();
  assert.deepEqual(store.ops, ['get', 'load', 'set', 'get', 'load', 'save']);
  assert.ok(store.keys.get(nameOf(id)) === first && app.summaries[0] === first);
  assert.deepEqual(Object.keys(store.data), []);
  app.close();
  store.ops.length = 0;
  const reopened = open(t, store, { id });
  await reopened.idle();
  assert.ok(reopened.summaries[0] === first);
  assert.deepEqual(store.ops, ['get', 'load']);
});

test('switching accounts migrates only the selected entry and never reuses the last device key', async (t) => {
  const store = storage({ one: first, two: second });
  const app = open(t, store);
  await app.idle();
  assert.ok(store.data.two === second && !store.keys.has(nameOf('two')));
  app.switchTo('two');
  await app.idle();
  assert.ok(store.keys.get(nameOf('one')) === first && store.keys.get(nameOf('two')) === second);
  assert.deepEqual(Object.keys(store.data), []);
  app.switchTo('missing');
  await app.idle();
  assert.ok(app.summaries.length === 2 && app.summaries[0] === first && app.summaries[1] === second);
  assert.match(app.doc.body.textContent, /pairDevice/);
});

test('resumes cleanup for identical keys without rewriting the keychain', async (t) => {
  const store = storage({ one: first }, { one: first });
  await open(t, store).idle();
  assert.deepEqual(store.ops, ['get', 'load', 'load', 'save']);
  assert.deepEqual(Object.keys(store.data), []);
});

test('prefers the keychain on conflict and leaves both values intact', async (t) => {
  const store = storage({ one: first }, { one: second });
  const app = open(t, store);
  await app.idle();
  assert.deepEqual(store.ops, ['get', 'load']);
  assert.ok(store.data.one === first && app.summaries[0] === second);
  assert.equal(app.warnings.length, 1);
});

for (const fault of ['locked', 'undefined', 'old host']) {
  test(fault + ' keeps the legacy key usable without migration', async (t) => {
    const store = storage({ one: first });
    if (fault === 'old host') store.secrets = undefined;
    else store.secrets.get = async () => {
      if (fault === 'locked') throw new Error(first);
    };
    const app = open(t, store);
    await app.idle();
    assert.deepEqual(store.ops, ['load']);
    assert.ok(store.data.one === first && app.summaries[0] === first);
    assert.equal(app.warnings.length, 1);
    assert.equal(app.doc.querySelector('[role=alert]'), null);
  });
}

test('set failure preserves the only legacy key and retries on the next load', async (t) => {
  const store = storage({ one: first });
  const set = store.secrets.set;
  store.secrets.set = async () => { throw new Error(first); };
  const app = open(t, store);
  await app.idle();
  assert.ok(!store.ops.includes('save'), 'Cleanup ran before a successful keychain write');
  assert.ok(store.data.one === first && app.summaries[0] === first);
  store.secrets.set = set;
  await app.click('refresh');
  assert.ok(store.keys.get(nameOf('one')) === first && !Object.hasOwn(store.data, 'one'));
});

for (const fault of ['mismatch', 'read error']) {
  test('migration read-back ' + fault + ' leaves plaintext untouched', async (t) => {
    const store = storage({ one: first });
    store.secrets.get = async () => {
      if (!store.keys.size) return null;
      if (fault === 'read error') throw new Error(first);
      return second;
    };
    const app = open(t, store);
    await app.idle();
    assert.ok(store.data.one === first && app.summaries[0] === first);
    assert.deepEqual(store.ops, ['load', 'set']);
  });
}

for (const changed of ['one', 'two']) {
  test('cleanup respects a concurrent update to account ' + changed, async (t) => {
    const store = storage({ one: first, two: second });
    const set = store.secrets.set;
    store.secrets.set = async (...args) => {
      await set(...args);
      store.data[changed] = fresh;
    };
    const app = open(t, store);
    await app.idle();
    assert.ok(store.data[changed] === fresh && app.summaries[0] === first);
    assert.equal(store.ops.includes('save'), changed === 'two');
    assert.equal(Object.hasOwn(store.data, 'one'), changed === 'one');
  });
}

for (const fault of ['reread', 'save']) {
  test('cleanup ' + fault + ' failure retains the key and can resume', async (t) => {
    const store = storage({ one: first });
    const load = store.loadData, save = store.saveData;
    if (fault === 'reread') store.loadData = () => {
      if (store.keys.size) throw new Error(first);
      return load();
    };
    else store.saveData = async () => { throw new Error(first); };
    const app = open(t, store);
    await app.idle();
    assert.ok(!store.ops.includes('save') && store.data.one === first && app.summaries[0] === first);
    assert.ok(store.keys.get(nameOf('one')) === first);
    store.loadData = load;
    store.saveData = save;
    await app.click('refresh');
    assert.deepEqual(Object.keys(store.data), []);
    assert.equal(store.ops.filter((op) => op === 'set').length, 1);
  });
}

for (const raw of ['', '{', '[]']) {
  test('unreadable or malformed data (' + raw.length + ' bytes) blocks writes', async (t) => {
    const store = storage(null);
    store.loadData = async () => JSON.parse(raw);
    const app = open(t, store);
    await app.idle();
    assert.ok(app.doc.querySelector('[role=alert]'));
    assert.deepEqual(store.ops, ['get']);
    assert.equal(app.summaries.length, 0);
  });
}

test('a usable keychain entry survives a JSON read error without writes', async (t) => {
  const store = storage(null, { one: first });
  store.loadData = async () => { throw new Error(first); };
  const app = open(t, store);
  await app.idle();
  assert.deepEqual(store.ops, ['get']);
  assert.ok(app.summaries[0] === first);
  assert.equal(app.warnings.length, 1);
});

test('a new pairing writes and verifies only the keychain', async (t) => {
  const store = storage(null);
  const app = open(t, store, { connected: false });
  await app.pair();
  assert.deepEqual(store.ops, ['get', 'load', 'load', 'get', 'set', 'get']);
  assert.ok(store.keys.get(nameOf('one')) === fresh && app.summaries[0] === fresh);
  assert.equal(store.data, null);
});

for (const fault of ['old host', 'unreadable keychain', 'unknown key', 'missing lock']) {
  test(fault + ' prevents confirmation without persisting a new key', async (t) => {
    const store = storage({ two: second });
    if (fault === 'old host') store.secrets = undefined;
    if (fault === 'unreadable keychain') store.secrets.get = async () => { throw new Error(first); };
    if (fault === 'unknown key') store.secrets.get = async () => undefined;
    const app = open(t, store, { connected: false, locks: fault === 'missing lock' ? null : undefined });
    let confirmed = false;
    app.onConfirm = () => { confirmed = true; };
    await app.pair();
    assert.ok(!confirmed && !store.keys.size && !store.ops.includes('save'));
    assert.match(app.doc.querySelector('[role=alert]').textContent, /secureStorage/);
  });
}

test('without cross-window locking the legacy key is read only', async (t) => {
  const store = storage({ one: first });
  const app = open(t, store, { locks: null });
  await app.idle();
  assert.ok(app.summaries[0] === first && store.data.one === first && !store.keys.size);
});

for (const connected of [false, true]) {
  test('a failed keychain write keeps the new grant in this view only, connected=' + connected, async (t) => {
    const store = storage({ two: second }, connected ? { one: first } : {});
    store.secrets.set = async () => { throw new Error(fresh); };
    const app = open(t, store, { connected });
    app.onConfirm = () => { store.revoked = first; };
    await app.pair();
    assert.ok(!store.ops.includes('save') && !store.ops.includes('delete') && store.data.two === second);
    assert.ok(store.keys.get(nameOf('one')) === (connected ? first : undefined));
    assert.ok(app.summaries.at(-1) === fresh);
    await app.click('refresh');
    assert.ok(app.summaries.at(-1) === fresh);
    assert.match(app.doc.querySelector('[role=alert]').textContent, /sessionOnly/);
    app.switchTo('two');
    await app.idle();
    assert.ok(app.summaries.at(-1) === second);
    assert.doesNotMatch(app.doc.body.textContent, /sessionOnly/);
    app.switchTo('one');
    await app.idle();
    assert.match(app.doc.body.textContent, /pairDevice/);
    assert.doesNotMatch(app.doc.body.textContent, /sessionOnly/);
  });
}

test('a grant change discards the temporary key before another summary', async (t) => {
  const store = storage(null);
  store.secrets.set = async () => { throw new Error(fresh); };
  const app = open(t, store, { connected: false });
  await app.pair();
  app.status = { grantId: 'another' };
  await app.click('refresh');
  assert.equal(app.summaries.length, 1);
  assert.match(app.doc.body.textContent, /pairDevice/);
  assert.doesNotMatch(app.doc.body.textContent, /sessionOnly/);
});

test('a stale view does not consume a confirmation for a changed grant', async (t) => {
  const store = storage(null, { one: first });
  const app = open(t, store);
  await app.idle();
  app.status = { grantId: 'changed' };
  let confirmed = false;
  app.onConfirm = () => { confirmed = true; };
  await app.pair();
  assert.ok(!confirmed && store.keys.get(nameOf('one')) === first);
  assert.match(app.doc.body.textContent, /changed/);
  assert.equal(app.doc.querySelector('a'), null);
  assert.match(app.doc.body.textContent, /relink/);
});

test('a missing confirmed grant cannot be saved', async (t) => {
  const store = storage(null);
  const app = open(t, store, { connected: false });
  app.response = { grantId: '' };
  await app.pair();
  assert.ok(!store.keys.size && !store.ops.includes('save'));
  assert.match(app.doc.body.textContent, /changed/);
});

test('a failed pairing write cannot clobber concurrent JSON changes', async (t) => {
  const store = storage(null);
  store.secrets.set = async () => {
    store.data = { one: second };
    throw new Error(fresh);
  };
  await open(t, store, { connected: false }).pair();
  assert.ok(store.data.one === second && !store.ops.includes('save'));
});

test('a failed JSON read during pairing does not overwrite either store', async (t) => {
  const store = storage({ two: second });
  const app = open(t, store, { connected: false });
  await app.idle();
  store.loadData = async () => { throw new Error(first); };
  await app.pair();
  assert.deepEqual(store.ops, ['get', 'load']);
  assert.ok(app.doc.querySelector('[role=alert]'));
});

test('relink keeps conflicting legacy data, then disconnect keeps the current key', async (t) => {
  const store = storage({ one: first }, { one: second, two: second });
  const app = open(t, store);
  await app.pair();
  assert.ok(store.keys.get(nameOf('one')) === fresh && app.summaries.at(-1) === fresh);
  assert.ok(store.data.one === first && !store.ops.includes('save'));
  await app.click('disconnect');
  assert.ok(store.keys.get(nameOf('one')) === fresh && store.keys.get(nameOf('two')) === second);
  assert.ok(!store.ops.includes('delete') && app.doc.body.textContent.includes('disconnected'));
});

for (const phase of ['confirmation', 'keychain write']) {
  test('relink does not clear an entry changed during ' + phase, async (t) => {
    const store = storage(null, { one: first });
    const app = open(t, store);
    await app.idle();
    store.data = { one: first };
    const change = () => { store.data.one = second; };
    if (phase === 'confirmation') app.onConfirm = change;
    else {
      const set = store.secrets.set;
      store.secrets.set = async (...args) => {
        await set(...args);
        change();
      };
    }
    await app.pair();
    assert.ok(store.data.one === second && !store.ops.includes('save'));
  });
}

test('an unverified pairing write neither clears nor duplicates the key in JSON', async (t) => {
  const store = storage({ one: first }, { one: second });
  store.secrets.get = async () => second;
  await open(t, store).pair();
  assert.ok(store.keys.get(nameOf('one')) === fresh && store.data.one === first);
  assert.ok(!store.ops.includes('save'));
});

test('a missing or mismatched identity blocks access to both stores', async (t) => {
  const store = storage({ one: first });
  for (const options of [{ id: '' }, { userId: 'two' }]) {
    const app = open(t, store, options);
    await app.idle();
    assert.ok(app.doc.querySelector('[role=alert]'));
  }
  assert.deepEqual(store.ops, []);
});

test('a confirmation for another account cannot store its key', async (t) => {
  const store = storage(null);
  const app = open(t, store, { connected: false });
  app.confirmedId = 'two';
  await app.pair();
  assert.deepEqual(store.ops, ['get', 'load', 'load', 'get']);
  assert.ok(app.doc.querySelector('[role=alert]'));
});

test('switching accounts while confirmation is pending invalidates the old pairing', async (t) => {
  const store = storage(null, { two: second });
  const app = open(t, store, { connected: false });
  app.onConfirm = () => app.switchTo('two');
  await app.pair();
  await app.idle();
  assert.ok(!store.ops.includes('save') && !store.ops.includes('set'));
  assert.ok(app.summaries.length === 1 && app.summaries[0] === second);
});

test('switching accounts during set cancels cleanup and the old summary request', async (t) => {
  const store = storage({ one: first }, { two: second });
  const set = store.secrets.set;
  store.secrets.set = async (...args) => {
    await set(...args);
    app.switchTo('two');
  };
  const app = open(t, store);
  await app.idle();
  assert.ok(store.data.one === first && !store.ops.includes('save'));
  assert.ok(app.summaries.length === 1 && app.summaries[0] === second);
});

test('two windows serialize migration of the same account', async (t) => {
  const store = storage({ one: first });
  const queue = new Map();
  const locks = {
    request(name, run) {
      const result = (queue.get(name) ?? Promise.resolve()).then(run);
      queue.set(name, result);
      return result;
    },
  };
  const apps = [open(t, store, { locks }), open(t, store, { locks })];
  await Promise.all(apps.map((app) => app.idle()));
  assert.equal(queue.size, 1);
  assert.deepEqual(store.ops, ['get', 'load', 'set', 'get', 'load', 'save', 'get', 'load']);
  assert.ok(apps.every((app) => app.summaries[0] === first));
});

test('disconnect discards a temporary authorization', async (t) => {
  const store = storage(null);
  store.secrets.set = async () => { throw new Error(fresh); };
  const app = open(t, store, { connected: false });
  await app.pair();
  await app.click('disconnect');
  assert.match(app.doc.body.textContent, /disconnected/);
  assert.doesNotMatch(app.doc.body.textContent, /sessionOnly/);
  assert.ok(!store.ops.includes('save') && !store.keys.size);
});

test('a failed pairing read-back warns and never retries an uncertain write on refresh', async (t) => {
  const store = storage(null);
  const get = store.secrets.get;
  store.secrets.get = async (name) => {
    if (store.keys.has(name)) throw new Error(fresh);
    return get(name);
  };
  const app = open(t, store, { connected: false });
  await app.pair();
  await app.click('refresh');
  assert.equal(store.ops.filter((op) => op === 'set').length, 1);
  assert.ok(app.summaries.length === 2 && app.summaries.every((key) => key === fresh));
  assert.match(app.doc.body.textContent, /sessionOnly/);
  assert.ok(!store.ops.includes('save'));
});

test('lock acquisition failure allows reads but refuses confirmation', async (t) => {
  const store = storage({ one: first });
  const locks = { request: async () => { throw new Error('Unavailable'); } };
  const app = open(t, store, { locks });
  await app.idle();
  assert.ok(app.summaries[0] === first);
  let confirmed = false;
  app.onConfirm = () => { confirmed = true; };
  await app.pair();
  assert.ok(!confirmed && !store.ops.includes('save') && !store.keys.size);
  assert.match(app.doc.body.textContent, /secureStorage/);
});

test('a relink cleans up a matching legacy value only after verifying the new one', async (t) => {
  const store = storage(null, { one: first });
  const app = open(t, store);
  await app.idle();
  store.data = { one: first, two: second };
  await app.pair();
  assert.ok(!Object.hasOwn(store.data, 'one') && store.data.two === second);
  assert.ok(store.keys.get(nameOf('one')) === fresh);
});
