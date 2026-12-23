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
        if (store.deleteFails) throw new Error('Keychain unavailable');
        keys.delete(name);
      },
    },
  };
  return store;
}

function open(t, store, { id = 'one', userId, connected = true, locks } = {}) {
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
            return reply({ accountId: id, connected, configured: true, grantId });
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
            return reply({ accountId: app.confirmedId, spaceKey: fresh, grantId });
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
  assert.deepEqual(store.ops, ['get', 'load', 'load', 'set', 'get']);
  assert.ok(store.keys.get(nameOf('one')) === fresh && app.summaries[0] === fresh);
  assert.equal(store.data, null);
});

for (const fault of ['old host', 'set failure']) {
  test('new pairing with ' + fault + ' preserves the other account in JSON', async (t) => {
    const store = storage({ one: fault === 'old host' ? '' : null, two: second });
    if (fault === 'old host') store.secrets = undefined;
    else store.secrets.set = async () => { throw new Error(fresh); };
    const app = open(t, store, { connected: false });
    await app.pair();
    assert.ok(store.data.one === fresh && store.data.two === second);
    assert.ok(app.summaries[0] === fresh && !store.keys.size);
    assert.equal(app.warnings.length, 1);
    await app.click('refresh');
    assert.ok(app.summaries[1] === fresh);
  });
}

test('failed relink write deletes only the old account key and refresh uses the new one', async (t) => {
  const store = storage(null, { one: first, two: second });
  store.secrets.set = async () => { throw new Error(fresh); };
  const app = open(t, store);
  app.onConfirm = () => { store.revoked = first; };
  await app.pair();
  assert.ok(store.data.one === fresh && app.summaries.at(-1) === fresh);
  assert.ok(!store.keys.has(nameOf('one')) && store.keys.get(nameOf('two')) === second);
  assert.deepEqual(Object.keys(store.data), ['one']);
  await app.click('refresh');
  assert.ok(app.summaries.at(-1) === fresh);
  assert.equal(app.doc.querySelector('[role=alert]'), null);
  assert.ok(store.data.one === fresh);
});

test('revoked key is never reused after restart when both relink write and delete fail', async (t) => {
  const store = storage({ two: second }, { one: first });
  const set = store.secrets.set;
  store.secrets.set = async () => { throw new Error(fresh); };
  store.deleteFails = true;
  const app = open(t, store);
  app.onConfirm = () => { store.revoked = first; };
  await app.pair();
  app.close();

  const reopened = open(t, store);
  await reopened.idle();
  assert.ok(reopened.summaries[0] === fresh, 'A revoked key shadowed the new pairing');
  assert.equal(reopened.doc.querySelector('[role=alert]'), null);
  assert.ok(store.data.one === fresh && store.keys.get(nameOf('one')) === first);
  assert.deepEqual(store.data[''], { one: true });
  assert.equal(store.ops.filter((op) => op === 'delete').length, 1);

  store.secrets.set = set;
  store.ops.length = 0;
  await reopened.click('refresh');
  assert.deepEqual(store.ops, ['get', 'load', 'set', 'get', 'load', 'save']);
  assert.ok(store.keys.get(nameOf('one')) === fresh && store.data.two === second);
  assert.deepEqual(Object.keys(store.data), ['two']);
});

test('recovery leaves other accounts marked and retries cleanup only after a verified read', async (t) => {
  const store = storage({ '': { one: true, two: true }, one: fresh, two: second }, { one: first });
  const get = store.secrets.get;
  store.secrets.get = async () => first;
  const app = open(t, store);
  await app.idle();
  assert.ok(app.summaries[0] === fresh && store.data.one === fresh);
  assert.ok(!store.ops.includes('save') && !store.ops.includes('delete'));
  assert.deepEqual(store.data[''], { one: true, two: true });
  store.secrets.get = get;
  store.ops.length = 0;
  await app.click('refresh');
  assert.deepEqual(store.ops, ['get', 'load', 'load', 'save']);
  assert.deepEqual(store.data[''], { two: true });
  assert.ok(!Object.hasOwn(store.data, 'one') && store.data.two === second);
});

test('a locked keychain leaves marked data untouched until it can be read', async (t) => {
  const store = storage({ '': { one: true }, one: fresh }, { one: first });
  store.secrets.get = async () => { throw new Error(first); };
  const app = open(t, store);
  await app.idle();
  assert.ok(app.summaries[0] === fresh && store.data.one === fresh && store.data[''].one);
  assert.deepEqual(store.ops, ['load']);
});

test('recovery skips cleanup if another window changes only the preference flag', async (t) => {
  const store = storage({ '': { one: true }, one: fresh }, { one: first });
  const set = store.secrets.set;
  store.secrets.set = async (...args) => {
    await set(...args);
    delete store.data[''];
  };
  await open(t, store).idle();
  assert.ok(store.data.one === fresh && !store.ops.includes('save'));
});

test('switching accounts during a failed delete cancels the fallback write', async (t) => {
  const store = storage(null, { one: first, two: second });
  const app = open(t, store);
  store.secrets.set = async () => { throw new Error(fresh); };
  store.secrets.delete = async () => {
    app.switchTo('two');
    throw new Error(first);
  };
  await app.pair();
  await app.idle();
  assert.ok(app.summaries.at(-1) === second && store.data === null);
  assert.ok(!store.ops.includes('save'));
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

test('relink replaces only the current key, then disconnect keeps it', async (t) => {
  const store = storage({ one: first }, { one: second, two: second });
  const app = open(t, store);
  await app.pair();
  assert.ok(store.keys.get(nameOf('one')) === fresh && app.summaries.at(-1) === fresh);
  assert.deepEqual(Object.keys(store.data), []);
  await app.click('disconnect');
  assert.ok(store.keys.get(nameOf('one')) === fresh && store.keys.get(nameOf('two')) === second);
  assert.ok(!store.ops.includes('delete') && app.doc.body.textContent.includes('disconnected'));
});

for (const phase of ['confirmation', 'keychain write']) {
  test('relink does not clear an entry changed during ' + phase, async (t) => {
    const store = storage({ one: first }, { one: second });
    const app = open(t, store);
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
  assert.deepEqual(store.ops, ['get', 'load', 'load']);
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
