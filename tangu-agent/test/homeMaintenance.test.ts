import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initialGrid, grid } from '../src/services/agentGrid.js';
import { readHomeDashboard, saveHomeDashboard } from '../src/services/homeDashboards.js';
import { maintain } from '../src/services/homeMaintenance.js';

vi.mock('../src/agents/agentRegistry.js', () => ({
  getAgent: async (slug: string) => ({ slug }),
  listAgents: async () => [],
}));
let dir: string;
const human = { owner: 'human', name: 'Today.dashboard.md', slug: 'muse' };
const own = { owner: 'agent', name: 'Board-Work.dashboard.md', slug: 'muse' };
const caller = { slug: 'muse', local: () => true };
const read = async (page = human, actor?: typeof caller) => {
  const r = await maintain({ ...page, action: 'read' }, actor);
  if (!('cards' in r) || !r.cards) throw Error('Missing cards');
  return { pageId: r.pageId, baseVersion: r.baseVersion, log: r.log!, cards: r.cards };
};
const cmd = async (action: string, opts = {}, page = human) =>
  maintain({ ...page, ...(await read(page)), action, ...opts });
const update = async (ops: unknown[], opId = 'test', page = human) =>
  maintain({ ...page, ...(await read(page, caller)), action: 'update', opId, operations: ops }, caller);
const edit = { kind: 'edit', id: 'brief', title: 'Summary', text: 'ready' };
const move = { kind: 'move', id: 'brief', place: [2, 4, 3] };
const add = { ...edit, kind: 'add', id: 'second' };
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'board-'));
  vi.stubEnv('TANGU_HOME', dir);
  for (const id of ['muse', 'xyra']) mkdirSync(join(dir, 'agents', id), { recursive: true });
  await saveHomeDashboard('human', human.name, initialGrid(), null);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
it('separates callers, accepts one retry, rejects stale identity and ignores forged owner capabilities', async () => {
  await expect(read(human, caller)).rejects.toThrow();
  await cmd('grant', { level: 'selected', ids: ['brief'] });
  const base = await read(human, caller);
  const req = { ...base, owner: 'human', slug: 'xyra', opId: 'first', action: 'update', operations: [edit] };
  await expect(maintain(req, { ...caller, slug: 'xyra' })).rejects.toThrow();
  await expect(maintain(req, { ...caller, local: () => false })).rejects.toThrow();
  await maintain(req, caller);
  expect(await maintain(req, caller)).toMatchObject({ duplicate: true });
  expect((await read()).log).toHaveLength(1);
  await expect(update([add])).rejects.toThrow();
  await expect(update([{ kind: 'remove', id: 'brief' }])).rejects.toThrow();
  await expect(maintain({ ...req, operations: [move] }, caller)).rejects.toThrow();
  renameSync(join(dir, 'agents/muse'), join(dir, 'agents/old'));
  mkdirSync(join(dir, 'agents/muse'));
  await expect(maintain(req, caller)).rejects.toThrow();
  expect(() => readHomeDashboard({ slug: 'muse' }, own.name)).toThrow();
});
it('applies an independent edit, leaves pinned placement pending and undoes only the edit', async () => {
  await cmd('grant', { level: 'page' });
  const base = await read(human, caller);
  await cmd('pin', { id: 'brief' });
  const r = await maintain({ ...human, ...base, action: 'update', opId: 'first', operations: [move, edit] }, caller);
  expect(r).toMatchObject({ pending: ['brief'] });
  const after = await read();
  expect(after.cards[0]).toMatchObject({ place: [0, 12, 3], text: 'ready' });
  await expect(cmd('accept', { key: after.log[1].key })).rejects.toThrow();
  await cmd('undo', { key: after.log[0].key });
  expect((await read()).cards[0].text.trim()).toBe('');
  await cmd('grant', { level: 'own' });
  await expect(cmd('accept', { key: after.log[1].key })).rejects.toThrow();
  await expect(update([edit])).rejects.toThrow();
});
it('keeps concurrent changes pending and never overwrites later work on undo', async () => {
  await cmd('grant', { level: 'page' });
  const b = await read(human, caller);
  await cmd('local', { id: 'brief', title: 'My title', text: 'mine' });
  await maintain({ ...b, ...human, action: 'update', opId: 'v1', operations: [edit] }, caller);
  const p = await read();
  expect(p.cards[0].text).toBe('mine');
  expect(p.log[0].state).toBe('pending');
  await cmd('accept', { key: p.log[0].key });
  await cmd('local', { id: 'brief', title: 'My title', text: 'later' });
  await expect(cmd('undo', { key: p.log[0].key })).rejects.toThrow();
});
it('reviews suggestions, permits new cards on the selected page and guards against note markup', async () => {
  await cmd('grant', { level: 'suggest' });
  await update([add]);
  const a = await read();
  expect(a.cards).toHaveLength(1);
  await cmd('accept', { key: a.log[0].key });
  await cmd('grant', { level: 'page' });
  const text = '\n<!-- a new -->\n```view\ntype: calendar\n```';
  await update([{ ...edit, id: 'second', text }], 'b');
  expect((await read()).cards[1].text).toBe(text);
  await update([{ kind: 'remove', id: 'second' }], 'c');
  expect((await read()).cards).toHaveLength(1);
  await cmd('undo', { key: (await read()).log[0].key });
  expect((await read()).cards[1].text).toBe(text);
  expect(grid(readHomeDashboard('human', human.name)!.text).ids).toEqual(['brief', 'second']);
});
it('references only approved source content, taking over stops updates and duplication grants nothing', async () => {
  await maintain({ ...own, action: 'create' }, caller);
  await update([edit], 'own', own);
  const a = await read(own);
  await cmd('link', { from: own.name, sourceId: 'brief', sourceVersion: a.baseVersion });
  const linked = (await read()).cards[1];
  expect(await maintain({ action: 'resolve', token: linked.ref })).toEqual({ message: 'ready' });
  await update([{ ...edit, text: 'later' }], 'again', own);
  await cmd('take', { id: linked.id });
  await update([{ ...edit, text: 'different' }], 'again2', own);
  expect((await read()).cards[1]).toMatchObject({ text: 'later', ref: undefined });
  await cmd('grant', { level: 'page' });
  await expect(update([{ ...edit, id: linked.id }])).rejects.toThrow();
  await saveHomeDashboard('human', 'Copy.dashboard.md', readHomeDashboard('human', human.name)!.text, null);
  await expect(read({ ...human, name: 'Copy.dashboard.md' }, caller)).rejects.toThrow();
});
it('surfaces pending Muse changes, rejects stale selections and closes the inbox after revocation', async () => {
  await cmd('grant', { level: 'suggest' });
  const old = await read(human, caller);
  await update([edit]);
  const inbox = () => maintain({ action: 'inbox', slug: 'muse' });
  expect(await inbox()).toEqual({ pending: [human.name] });
  await cmd('grant', { level: 'own' });
  expect(await inbox()).toEqual({ pending: [] });
  await cmd('grant', { level: 'page' });
  await expect(
    maintain({ ...human, ...old, action: 'update', opId: 'late', operations: [edit] }, caller),
  ).rejects.toThrow();
});
it('recovers after page publication, rejects an unreadable access ledger', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = join(dir, '.home-maintenance-v1.json');
  await cmd('grant', { level: 'page' });
  const prior = readHomeDashboard('human', human.name)!;
  const policy = readFileSync(path, 'utf8');
  await update([edit]);
  const staged = JSON.parse(readFileSync(path, 'utf8'));
  const current = readHomeDashboard('human', human.name)!;
  staged.publication = {
    name: human.name,
    before: prior.version,
    after: createHash('sha256')
      .update(JSON.stringify([current.text]))
      .digest('hex'),
  };
  writeFileSync(path, policy);
  writeFileSync(path + '.next', JSON.stringify(staged));
  expect((await read()).log).toHaveLength(1);
  writeFileSync(path, '{');
  await expect(update([move], 'second')).rejects.toThrow();
  expect(readHomeDashboard('human', human.name)).toEqual(current);
  expect(readFileSync(path, 'utf8')).toBe('{');
});
it('cannot inherit a grant or live link by reusing a deleted id', async () => {
  await cmd('grant', { level: 'selected', ids: ['brief'] });
  const file = readHomeDashboard('human', human.name)!;
  await saveHomeDashboard(
    'human',
    human.name,
    initialGrid().replace(/^amadeus_page: .+$/m, file.text.split('\n')[1]),
    file.version,
  );
  expect((await read(human, caller)).cards).toHaveLength(0);
  await maintain({ ...own, action: 'create' }, caller);
  await update([add], 'add', own);
  const from = await read(own);
  await cmd('link', { from: own.name, sourceId: 'second', sourceVersion: from.baseVersion });
  const token = (await read()).cards[1].ref;
  await update([{ kind: 'remove', id: 'second' }], 'remove', own);
  await update([add], 'reuse', own);
  await expect(maintain({ action: 'resolve', token })).rejects.toThrow();
});
it('only patches the grid, renumbers positions on write and can undo a sparse move', async () => {
  const file = readHomeDashboard('human', human.name)!;
  const other = 'other:\n  brief: [ 0, 12, 3 ]\n';
  await saveHomeDashboard('human', human.name, file.text.replace('dashboard3:', other + 'dashboard3:'), file.version);
  await cmd('grant', { level: 'page' });
  await update([add]);
  await update([move], 'move');
  const after = await read();
  expect(after.cards[0].place).toEqual([1, 4, 3]);
  expect(readHomeDashboard('human', human.name)!.text).toContain(other);
  await cmd('undo', { key: after.log[0].key });
  expect((await read()).cards[0].place).toEqual([0, 12, 3]);
});
it('recovers a lock abandoned by a terminated process and keeps older suggestions visible', async () => {
  const { writeFileSync, utimesSync } = await import('node:fs');
  const lock = join(dir, '..home-maintenance-v1.json.lock');
  writeFileSync(lock, '42');
  utimesSync(lock, 1, 1);
  await cmd('grant', { level: 'suggest' });
  await update([edit], 'old');
  for (let n = 0; n < 3; n++)
    await update(
      Array.from({ length: 10 }, (_, i) => ({ ...add, id: 'item' + n + '_' + i })),
      String(n),
    );
  expect((await read()).log.filter((e) => e.state === 'pending')).toHaveLength(31);
});

it('publishes a scheduled card through the audited writer and respects manual intervention', async () => {
  const {prepareHomeTurn,publishHomeTurn}=await import('../src/services/homeMaintenance.js')
  const account='account'
  const run=async(action:string,extra={})=>{
    const current=await maintain({...own,action:'read'},undefined,account)
    if (!('cards' in current)) throw Error()
    return maintain({...own,action,id:'brief',pageId:current.pageId,baseVersion:current.baseVersion,...extra},undefined,account)
  }
  await maintain({...own,action:'create'})
  const turn=()=>prepareHomeTurn(own.slug,account)
  expect(turn()).toBeUndefined()
  await run('follow')
  expect(prepareHomeTurn(own.slug,'other')).toBeUndefined()
  const first=turn()!
  const draft={dashboard:{title:'Plan',text:'Inspect today'}}
  await publishHomeTurn(first,'task',draft,()=>false)
  await publishHomeTurn(first,'task',{text:'private'},()=>true)
  expect((await read(own)).log).toHaveLength(0)
  await publishHomeTurn(first,'task',draft,()=>true)
  expect((await read(own)).cards[0].text).toBe('Inspect today')
  await expect(publishHomeTurn(first,'stale',draft,()=>true)).rejects.toThrow()
  const second=turn()!
  await run('undo',{key:(await read(own)).log[0].key})
  expect(turn()).toBeUndefined()
  await run('follow')
  await expect(publishHomeTurn(second,'late',draft,()=>true)).rejects.toThrow()
  await run('local',{title:'Mine',text:'Manual'})
  expect(turn()).toBeUndefined()
  await run('follow')
  const beforeTake=turn()!
  await run('take')
  expect(turn()).toBeUndefined()
  await expect(publishHomeTurn(beforeTake,'other',draft,()=>true)).rejects.toThrow()
  expect((await read(own)).cards[0].text).toBe('Manual')
})

it('manages the board autonomously while leaving edited, pinned and taken cards alone',async()=>{
 const {prepareHomeTurn,publishHomeTurn}=await import('../src/services/homeMaintenance.js')
 const account='account'
 const run=async(action:string,id?:string,extra={})=>{
   const current=await maintain({...own,action:'read'},undefined,account)
   if(!('cards' in current))throw Error()
   return maintain({...own,action,id,pageId:current.pageId,baseVersion:current.baseVersion,...extra},undefined,account)
 }
 await maintain({...own,action:'create'})
 await run('managePage')
 const turn=()=>prepareHomeTurn(own.slug,account)!
 const publish=(event:string,...changes:unknown[])=>publishHomeTurn(turn(),event,{dashboard:{changes}},()=>true)
 expect(turn().owned).toEqual(['brief'])
 const next={...add,id:'auto_next'}
 await publish('one',edit,next)
 expect((await read(own)).cards.map(c=>c.id)).toEqual(['brief','auto_next'])
 await run('managePage')
 expect(turn()).toBeUndefined()
 await run('managePage')
 expect(turn().owned).toEqual(['brief','auto_next'])
 await publish('two',{...move,id:'auto_next',place:[0,6,3]})
 expect((await read(own)).cards.find(c=>c.id==='auto_next')?.place).toEqual([0,6,3])
 await publish('three',{kind:'remove',id:'auto_next'})
 expect((await read(own)).cards).toHaveLength(1)
 await publish('four',next)
 await run('local','brief',{title:'Mine',text:'Do not edit'})
 await expect(publish('five',edit)).rejects.toThrow()
 await run('pin','auto_next')
 await expect(publish('six',{...edit,id:'auto_next'})).rejects.toThrow()
 await run('take','auto_next')
 expect(turn().owned).toEqual([])
 const stale=turn()
 await run('managePage')
 expect(turn()).toBeUndefined()
 await expect(publishHomeTurn(stale,'late',{dashboard:{changes:[{...add,id:'auto_more'}]}},()=>true)).rejects.toThrow()
 expect((await read(own)).cards[0].text).toBe('Do not edit')
})
