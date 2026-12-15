import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  openSync,
  closeSync,
  fsyncSync,
  realpathSync,
  lstatSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { agentsDir, tanguHome } from '../core/tanguHome.js';
import { withDbLock } from './amadeusDb.js';
import { getAgent, listAgents } from '../agents/agentRegistry.js';
import { AgentHome, listHomeDashboards, readHomeDashboard, saveHomeNow } from './homeDashboards.js';
import { grid, initialGrid, parseChange, type Card, type Change } from './agentGrid.js';

type Level = 'own' | 'suggest' | 'selected' | 'page';
type Grant = {
  instances: Record<string, string>;
  agent: string;
  slug: string;
  level: Level;
  ids: string[];
  epoch: string;
};
type Entry = {
  key: string;
  slug: string;
  agent: string;
  when: number;
  op: Change;
  before?: Card;
  after?: Card;
  state: 'pending' | 'done' | 'rejected' | 'undone';
  epoch: string;
};
type Policy = {
  name?: string;
  grants: Grant[];
  pins: string[];
  taken: string[];
  log: Entry[];
  seen: Record<string, string>;
};
type Link = { uid: string; agent: string; slug: string; name: string; pageId: string; id: string };
type Ledger = {
  publication?: { name: string; slug?: string; before: string; after: string };
  schema: 1;
  pages: Record<string, Policy>;
  links: Record<string, Link>;
};
const hash = (...args: unknown[]) => createHash('sha256').update(JSON.stringify(args)).digest('hex');
const deny = (): never => {
  throw Error('Unavailable or changed. Refresh first.');
};
function identity(slug: string) {
  const root = agentsDir();
  const stat = lstatSync(join(root, slug), { bigint: true });
  if (!lstatSync(root).isDirectory() || !stat.isDirectory()) deny();
  return hash(realpathSync(root), slug, String(stat.dev), String(stat.ino), String(stat.birthtimeNs));
}
function readState(path: string): Ledger {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) deny();
    const data = JSON.parse(readFileSync(path, 'utf8'));
    if (data?.schema !== 1 || !data.pages || !data.links) deny();
    return data;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { schema: 1, pages: {}, links: {} };
    throw e;
  }
}
function flushFolder() {
  if (process.platform === 'win32') return;
  const fd = openSync(tanguHome(), 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function writeState(path: string, data: Ledger) {
  const bytes = JSON.stringify(data);
  if (Buffer.byteLength(bytes) > 16 * 1024 * 1024) deny();
  const tmp = path + '.' + randomUUID();
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  flushFolder();
}
// A crash after publishing the page must not lose the receipt, pin, or
// takeover. The staged state can be installed only for the exact new file.
function recover(path: string) {
  const staged = path + '.next';
  const pending = readState(staged).publication;
  if (!pending) return;
  const owner = pending.slug ? new AgentHome(pending.slug) : 'human';
  const current = readHomeDashboard(owner, pending.name) ?? deny();
  if (pending.after === hash(current.text)) renameSync(staged, path);
  else if (pending.before === current.version) unlinkSync(staged);
  else deny();
  flushFolder();
}
function resolve(link: Link) {
  const owner = new AgentHome(link.slug);
  if (identity(link.slug) !== link.agent) return;
  const file = readHomeDashboard(owner, link.name);
  if (!file) return;
  const src = grid(file.text);
  if (src.pageId !== link.pageId) return;
  return src.cards.find((c) => c.id === link.id && link.uid === c.uid && !c.ref);
}
const targets = new Map<string, string>();
const snapshots = new Map<string, Card[]>();
function remember(key: string, cards: Card[]) {
  snapshots.set(key, cards);
  if (snapshots.size > 200) snapshots.delete(snapshots.keys().next().value!);
}
function sameField(kind: Change['kind'], a?: Card, b?: Card) {
  if (!a || !b) return a === b;
  if (a.uid !== b.uid) return false;
  if (kind === 'edit') return a.title === b.title && a.text === b.text && a.ref === b.ref;
  if (kind === 'move') return hash(a.place, a.fixed) === hash(b.place, b.fixed);
  return hash(a) === hash(b);
}
function inverse(entry: Entry): Change {
  const { op, before } = entry;
  if (op.kind === 'add') return { kind: 'remove', id: op.id };
  if (!before) return deny();
  if (op.kind === 'move') return { kind: 'move', id: op.id, place: before.place };
  return { kind: op.kind === 'remove' ? 'add' : 'edit', id: op.id, title: before.title, text: before.text };
}

type Request = {
  action: string;
  slug?: string;
  owner?: string;
  name?: string;
  pageId?: string;
  baseVersion?: string;
  opId?: string;
  operations?: unknown[];
  level?: Level;
  ids?: string[];
  id?: string;
  key?: string;
  from?: string;
  sourceId?: string;
  sourceVersion?: string;
  title?: string;
  text?: string;
  token?: string;
};
// Tools pass an authenticated execution identity. Only the humanLocal route
// omits the caller. No file content or request parameter can elevate a tool.
export async function maintain(req: Request, caller?: { slug: string; local: () => boolean }) {
  const host = !caller;
  const { action, id = '' } = req;
  if (host && action === 'agents')
    return { agents: (await listAgents()).map((a) => ({ slug: a.slug, name: a.name })) };
  if (host && action === 'resolve' && typeof req.token === 'string' && /^[a-f0-9-]{36}$/.test(req.token)) {
    const link = readState(join(tanguHome(), '.home-maintenance-v1.json')).links[req.token];
    if (!link || !(await getAgent(link.slug))) return deny();
    return { message: resolve(link)?.text ?? deny() };
  }
  const slug = caller ? caller.slug : req.slug;
  if (!slug || typeof slug !== 'string') return deny();
  const scope = new AgentHome(slug);
  const def = await getAgent(slug);
  if (!def || def.standInOf || def.slug !== slug) return deny();
  const agent = identity(slug);
  const check = () => {
    if ((caller && !caller.local()) || identity(slug) !== agent) deny();
  };
  const statePath = join(tanguHome(), '.home-maintenance-v1.json');
  return withDbLock(statePath, async () => {
    recover(statePath);
    check();
    const data = readState(statePath);
    delete data.publication;
    const own = req.owner === 'agent';
    const owner = own ? scope : 'human';
    const targetKey = (id?: string, v?: string) => hash(agent, own, id, v);
    const name =
      req.name || (!host && action === 'update' ? targets.get(targetKey(req.pageId, req.baseVersion)) : '') || '';
    const keyFor = (fileName: string, pageId: string, isOwn: boolean) =>
      hash(isOwn ? agent : 'human', fileName, pageId);
    const granted = (p?: Policy) => p?.grants.find((g) => g.agent === agent);
    if (action === 'list') {
      const human = listHomeDashboards('human').filter((n) => {
        if (host) return true;
        try {
          const page = grid(readHomeDashboard('human', n)!.text);
          return !!granted(data.pages[keyFor(n, page.pageId, false)]);
        } catch {
          return false;
        }
      });
      return { agent: listHomeDashboards(scope), human };
    }
    if (host && action === 'inbox') {
      const pending: string[] = [];
      const names = Object.values(data.pages)
        .filter((p) => p.name && p.log.some((e) => e.agent === agent && e.state === 'pending'))
        .map((p) => p.name!);
      for (const name of new Set(names)) {
        try {
          const page = grid(readHomeDashboard('human', name)!.text);
          const policy = data.pages[keyFor(name, page.pageId, false)];
          if (
            policy?.log.some((e) => e.agent === agent && e.state === 'pending' && e.epoch === granted(policy)?.epoch)
          )
            pending.push(name);
        } catch {
          /* An unreadable page cannot grant access. */
        }
      }
      return { pending };
    }
    if (action === 'create' && own) {
      if (typeof name !== 'string' || !name.startsWith('Board-') || listHomeDashboards(scope).length >= 30)
        return deny();
      if (!saveHomeNow(scope, name, initialGrid(), null)) return deny();
      return { created: name };
    }
    if (req.owner !== 'human' && !own) return deny();
    const file = readHomeDashboard(owner, name) ?? deny();
    const src = grid(file.text);
    const pageId = src.pageId;
    const pageKey = keyFor(name, pageId, own);
    const policy = (data.pages[pageKey] ??= { grants: [], pins: [], taken: [], log: [], seen: {} });
    if (!own) policy.name = name;
    const grant: Grant | undefined = own
      ? { level: 'page', slug, agent, ids: [], instances: {}, epoch: agent }
      : granted(policy);
    if (!host && !grant) return deny();
    const visible = (id: string) =>
      !policy.taken.includes(id) &&
      (grant?.level !== 'selected' ||
        (grant.ids.includes(id) &&
          !!grant.instances?.[id] &&
          grant.instances[id] === src.cards.find((c) => c.id === id)?.uid));
    const version = hash(file.version, grant?.epoch, policy.pins, policy.taken, host ? policy.log : null);
    const stamp = (v: string) => hash(pageKey, agent, grant?.epoch, v);
    if (action === 'read') {
      const cards = host ? src.cards : src.cards.filter((c) => visible(c.id) && !c.ref);
      if (!host) {
        remember(stamp(version), cards);
        targets.set(targetKey(pageId, version), name);
        if (targets.size > 200) targets.delete(targets.keys().next().value!);
      }
      return {
        name,
        pageId,
        baseVersion: version,
        level: own ? 'own' : grant?.level || 'own',
        cards,
        ...(host
          ? {
              ...(own && src.cards.length === src.ids.length ? { source: file.text } : {}),
              pins: policy.pins,
              taken: policy.taken,
              ids: grant?.ids.filter(visible) || [],
              log: policy.log
                .filter((e) => e.agent === agent)
                .filter((e, i, all) => e.state === 'pending' || i >= all.length - 30)
                .reverse(),
            }
          : {}),
      };
    }
    if (req.pageId !== pageId || !req.baseVersion || (host && req.baseVersion !== version)) return deny();
    const target = src.cards.find((c) => c.id === id);
    let next = file.text;
    if (host && action === 'grant' && !own) {
      const { level, ids = [] } = req;
      if (
        !level ||
        !['own', 'suggest', 'selected', 'page'].includes(level) ||
        !Array.isArray(ids) ||
        ids.some((k) => !src.cards.some((c) => c.id === k && !c.ref) || policy.taken.includes(k)) ||
        (level === 'selected' && !ids.length)
      )
        return deny();
      policy.grants = policy.grants.filter((g) => g.slug !== slug);
      for (const e of policy.log) if (e.slug === slug && e.state === 'pending') e.state = 'rejected';
      if (level !== 'own')
        policy.grants.push({
          level,
          instances: Object.fromEntries(src.cards.filter((c) => ids.includes(c.id)).map((c) => [c.id, c.uid])),
          ids: level === 'selected' ? ids : [],
          slug,
          agent,
          epoch: randomUUID(),
        });
    } else if (host && action === 'pin' && target) {
      policy.pins = policy.pins.includes(id) ? policy.pins.filter((k) => k !== id) : [...policy.pins, id];
    } else if (host && action === 'take' && target) {
      if (target.ref) {
        const link = data.links[target.ref] ?? deny();
        const current = resolve(link) ?? deny();
        next = src.apply({ kind: 'edit', id, title: target.title, text: current.text });
      }
      if (!policy.taken.includes(id)) policy.taken.push(id);
      for (const e of policy.log) if (e.op.id === id && e.state === 'pending') e.state = 'rejected';
    } else if (host && action === 'local' && target) {
      next = src.apply(
        parseChange({ kind: 'edit', id, title: req.title, text: target.ref ? target.text : req.text }),
        target.ref,
      );
    } else if (host && (action === 'link' || action === 'copy' || action === 'snapshot') && !own && req.from) {
      const from = readHomeDashboard(scope, req.from) ?? deny();
      const page = grid(from.text);
      const card = page.cards.find((c) => c.id === req.sourceId && !c.ref) ?? deny();
      if (
        hash(
          from.version,
          agent,
          data.pages[keyFor(req.from, page.pageId, true)]?.pins ?? [],
          data.pages[keyFor(req.from, page.pageId, true)]?.taken ?? [],
          data.pages[keyFor(req.from, page.pageId, true)]?.log ?? [],
        ) !== req.sourceVersion
      )
        return deny();
      const ref = action === 'link' ? randomUUID() : undefined;
      if (ref) data.links[ref] = { agent, slug, name: req.from, pageId: page.pageId, id: card.id, uid: card.uid };
      const newId = 'note_' + randomUUID().replaceAll('-', '');
      next = src.apply({ kind: 'add', id: newId, title: card.title, text: ref ? ' ' : card.text }, ref);
      if (action === 'snapshot') policy.taken.push(newId);
    } else if (host && ['accept', 'reject', 'undo'].includes(action)) {
      const e = policy.log.find((e) => e.key === req.key && e.agent === agent) ?? deny();
      const c = src.cards.find((c) => c.id === e.op.id);
      if (action === 'undo' && e.state === 'done') {
        if (!sameField(e.op.kind, e.after, c) || (e.op.kind !== 'edit' && policy.pins.includes(e.op.id)))
          return deny();
        if (policy.taken.includes(e.op.id) || c?.ref) return deny();
        next = src.apply(inverse(e), undefined, e.before?.place, e.before?.uid);
        e.state = 'undone';
      } else if (e.state === 'pending' && action === 'reject') e.state = 'rejected';
      else if (
        e.state === 'pending' &&
        action === 'accept' &&
        grant?.epoch === e.epoch &&
        visible(e.op.id) &&
        c?.uid === e.before?.uid &&
        !c?.ref &&
        (e.op.kind === 'edit' || !policy.pins.includes(e.op.id))
      ) {
        e.before = c;
        next = src.apply(e.op);
        e.after = grid(next).cards.find((c) => c.id === e.op.id);
        e.state = 'done';
      } else return deny();
    } else if (!host && action === 'update' && grant) {
      const { operations, opId } = req;
      if (
        typeof opId !== 'string' ||
        !/^[\w-]{1,90}$/.test(opId) ||
        !Array.isArray(operations) ||
        !operations.length ||
        operations.length > 10
      )
        return deny();
      const ops = operations.map(parseChange);
      const ticket = hash(agent, grant.epoch, opId);
      const signature = hash(req.baseVersion, ops);
      if (policy.seen[ticket]) return policy.seen[ticket] === signature ? { duplicate: true } : deny();
      const base = snapshots.get(stamp(req.baseVersion)) ?? deny();
      const pending: string[] = [];
      for (const op of ops) {
        const current = grid(next);
        const c = current.cards.find((k) => k.id === op.id);
        const before = base.find((k) => k.id === op.id);
        if (
          !visible(op.id) ||
          c?.ref ||
          (op.kind === 'add'
            ? current.ids.includes(op.id) || !!before || grant.level === 'selected'
            : !before || !c || c.uid !== before.uid || (grant.level === 'selected' && op.kind === 'remove'))
        )
          return deny();
        const siblings = ops.filter((k) => k.id === op.id);
        if (
          siblings.length > 1 &&
          !(
            siblings.length === 2 &&
            siblings.some((k) => k.kind === 'edit') &&
            siblings.some((k) => k.kind === 'move')
          )
        )
          return deny();
        const conflict =
          grant.level === 'suggest' ||
          !sameField(op.kind, before, c) ||
          (op.kind !== 'edit' && (policy.pins.includes(op.id) || c?.fixed));
        if (conflict) pending.push(op.id);
        else next = current.apply(op);
        policy.log.push({
          key: randomUUID(),
          slug,
          agent,
          when: Date.now(),
          op,
          before: c,
          after: grid(next).cards.find((k) => k.id === op.id),
          state: conflict ? 'pending' : 'done',
          epoch: grant.epoch,
        });
      }
      policy.seen[ticket] = signature;
      if (policy.log.filter((e) => e.state === 'pending').length > 80) return deny();
      policy.log = policy.log.filter((e, i, arr) => e.state === 'pending' || i >= arr.length - 100);
      if (next === file.text) {
        check();
        writeState(statePath, data);
        return { pending };
      }
    } else return deny();
    check();
    if (next !== file.text) {
      const staged = statePath + '.next';
      writeState(staged, {
        ...data,
        publication: { name, slug: own ? slug : undefined, before: file.version, after: hash(next) },
      });
      if (!saveHomeNow(owner, name, next, file.version)) {
        unlinkSync(staged);
        return deny();
      }
      renameSync(staged, statePath);
      flushFolder();
    } else writeState(statePath, data);
    return {
      changed: true,
      pending: policy.log.filter((e) => e.agent === agent && e.state === 'pending').map((e) => e.op.id),
    };
  });
}
