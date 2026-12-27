import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createStore } from './store.mjs';

const count = 80;
let home;
let store;
const list = (args = {}) => store.request({ op: 'list', ...args });
const ids = (posts) => posts.map((post) => post.id);

before(async () => {
  home = await mkdtemp(join(tmpdir(), 'luoshu-store-'));
  store = createStore(home);
  const posts = join(home, 'human', 'plugins', 'forsion-luoshu', 'posts');
  const request = randomUUID();
  const seed = await store.request({ op: 'publish', id: request, source: 'Post 000 #topic000' });
  const raw = await readFile(join(posts, seed.id, 'post.md'), 'utf8');
  for (let i = 1; i < count; i++) {
    const id = randomUUID();
    await mkdir(join(posts, id));
    await writeFile(
      join(posts, id, 'post.md'),
      raw
        .replaceAll(seed.id, id)
        .replaceAll(request, randomUUID())
        .replaceAll('000', String(i).padStart(3, '0')),
    );
  }
  store = createStore(home);
});
after(() => rm(home, { recursive: true, force: true }));

async function pages(sort) {
  const out = [];
  for (let page = 1; ; page++) {
    const next = await list({ page, sort });
    assert.equal(next.page, page);
    assert.equal(next.pageSize, 36);
    assert.equal(next.sort, sort);
    out.push(next);
    if (!next.posts.length) return out;
  }
}

test('pages follow the current order and cover every post once', async () => {
  const full = await list();
  assert.equal(full.issues, 0);
  assert.equal(full.posts.length, count);
  const hidden = full.posts[5].id;
  await store.request({ op: 'state', field: 'less', target: hidden, value: true });

  const latest = await pages('latest');
  assert.deepEqual(latest.map((next) => next.posts.length), [36, 36, 8, 0]);
  assert.ok(latest.every((next) => next.total === count));
  assert.deepEqual(latest.flatMap((next) => ids(next.posts)), ids(full.posts));

  const ranked = await pages('ranked');
  assert.ok(ranked.every((next) => next.total === count - 1));
  const order = ranked.flatMap((next) => ids(next.posts));
  assert.deepEqual(order, (await list()).ranked);
  assert.ok(!order.includes(hidden));
});

test('the following feed counts only followed authors', async () => {
  const peer = join(home, 'agents', 'peer');
  await mkdir(peer, { recursive: true });
  await writeFile(join(peer, 'config.toml'), 'name = "Peer"');
  const context = { agentSlug: 'peer', runOrigin: 'local' };
  await store.tool(context, { action: 'post', source: 'From a peer' });
  assert.equal((await list({ page: 1, sort: 'following' })).total, 0);
  const own = (await list()).posts.find((post) => post.summary.includes('From a peer'));
  await store.request({ op: 'state', field: 'following', target: own.author, value: true });
  const followed = await list({ page: 1, sort: 'following' });
  assert.equal(followed.total, 1);
  assert.deepEqual(ids(followed.posts), [own.id]);
});

test('lists without a page, and profiles, stay complete', async () => {
  const full = await list();
  assert.equal(full.posts.length, count + 1);
  assert.equal(full.total, undefined);
  const profile = await list({ profile: full.viewer, page: 1 });
  assert.equal(profile.posts.length, count + 1);
  assert.equal(profile.total, undefined);
});

test('invalid pages are rejected', async () => {
  for (const args of [{ page: 0 }, { page: 1.5 }, { page: 1, pageSize: 0 }, { page: 1, sort: 'other' }])
    await assert.rejects(list(args), /invalid/);
});
