import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { parseSyncShadow } from '../contracts/agentSyncShadow.js';
import { protectedPersona, type PersonalChoice } from '../contracts/personaMigration.js';
import { agentSlugLocalOnly, validAgentSyncSlug } from '../contracts/agentSyncRules.js';
import { agentsDir } from '../core/tanguHome.js';
import { exists } from './personaIdentity.js';
import { atomicWriteText } from './builtinBaseline.js';

const scopeKey = /^[a-f0-9]{64}$/;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

async function preferences(file: string) {
  if (!await exists(file)) return {};
  const raw = JSON.parse(await fs.readFile(file, 'utf8'));
  if (!record(raw) || !record(raw.accounts)) throw new Error('Invalid sync settings');
  const accounts: Record<string, { enabled?: boolean; follow?: boolean; shared?: boolean }> = {};
  for (const [scope, value] of Object.entries(raw.accounts)) {
    if (!scopeKey.test(scope) || !record(value) ||
      ['enabled','follow','shared'].some(k => value[k] !== undefined && typeof value[k] !== 'boolean'))
      throw new Error('Invalid sync preference');
    accounts[scope] = {enabled: value.enabled as boolean | undefined, follow: value.follow as boolean | undefined,
      shared: value.shared as boolean | undefined};
  }
  return accounts;
}

/** Scope is already a digest of server and account. Do not send scopes, the old
 * file contents, or their hashes to the renderer. Absence of a shadow is not
 * permission to publish a folder under a new ID. */
export async function inspectCloud(slug: string, legacy: boolean) {
  const root = agentsDir(), dir = join(root, slug);
  const prefs = await preferences(join(dir, '.cloudsync-accounts.json'));
  const defaults = await preferences(join(root, '.cloudsync-default.json'));
  const shadows: Record<string, string> = {};
  const memoryShadows: Record<string,string> = {};
  const memoryScopes = new Set<string>();
  for (const name of (await fs.readdir(dir)).sort()) {
    // Before folder sync, the default agent kept separate memory/log stamps.
    // A local-only edit can also create .sync.json, with no remote timestamps.
    const memory = /^\.(?:sync(?:-([a-zA-Z0-9_-]{1,160}))?\.json|MEMORY(?:-([a-zA-Z0-9_-]{1,160}))?\.base\.md)$/.exec(name);
    if (memory) {
      const file = join(dir, name);
      if (!await exists(file)) throw new Error('Missing memory baseline');
      const scope = memory[1] || memory[2];
      if (name.startsWith('.sync')) {
        const {createLocalMemoryStore} = await import('../adapters/standalone/localMemoryBrain.js');
        const meta = createLocalMemoryStore(dir,scope).readMeta();
        if (!scope && [meta.memory,...Object.values(meta.logs)].every(m=>m.lastCloudUpdatedAt === null)) continue;
      }
      if (scope && scopeKey.test(scope)) memoryScopes.add(scope);
      memoryShadows[name] = sha(await fs.readFile(file));
      continue;
    }
    if (!/^\.cloudsync-.*\.json$/.test(name) || name === '.cloudsync-accounts.json') continue;
    const scope = name.slice('.cloudsync-'.length, -5);
    const file = join(dir, name);
    if (!scopeKey.test(scope) || !await exists(file)) throw new Error('Unknown sync shadow');
    const bytes = await fs.readFile(file);
    if (!parseSyncShadow(bytes).ok) throw new Error('Invalid sync shadow');
    shadows[scope] = sha(bytes);
  }
  const scopes = [...new Set([...Object.keys(prefs), ...Object.keys(shadows), ...memoryScopes, ...Object.keys(defaults)])].sort();
  const accounts = scopes.map(scope => {
    const p = prefs[scope];
    const enabled = (p && !p.follow ? p.enabled : defaults[scope]?.enabled) === true;
    return { scope, enabled, shadow: shadows[scope], preference: p };
  });
  const history = Object.keys(shadows).length > 0 || Object.keys(memoryShadows).length > 0;
  const enabled = accounts.some(a => a.enabled);
  const pending = history || legacy || enabled || Object.keys(prefs).length > 0;
  return { pending, history, legacy, accounts, memoryShadows };
}

/** The original shadow in the backup belongs to the *old* generation of the
 * built-in. Neither new folder may consume its sequence numbers or deletions.
 * The permission file travels with the original directory (the personal agent). */
export async function stageCloud(work: string, choice: PersonalChoice, cloud: Awaited<ReturnType<typeof inspectCloud>>) {
  if (!cloud.pending) return;
  const {slug, id, memory, skills} = choice;
  await atomicWriteText(join(work, slug+'-cloud.json'), JSON.stringify({
    version: 1, status: 'pending', backup: basename(work), slug, id, memory, skills, ...cloud,
  }));
  // Prevent an account-wide default from implicitly opting the stock copy in.
  if (cloud.accounts.length) {
    const accounts = Object.fromEntries(cloud.accounts.map(a => [a.scope, {enabled:false, shared:false}]));
    await atomicWriteText(join(work, slug+'-stock', '.cloudsync-accounts.json'), JSON.stringify({accounts}));
    // A dormant permission on a local-only agent (Muse) must not start
    // authorizing human/ when the folder moves to a sync-eligible ID.
    if (agentSlugLocalOnly(slug)) await atomicWriteText(join(work,slug+'-local-only.json'),JSON.stringify({accounts}));
  }
}

export async function publishCloud(work: string, slug: string) {
  const staged = join(work, slug+'-cloud.json');
  if (!await exists(staged)) throw new Error('Missing staged sync record');
  const file = join(agentsDir(), '.persona-cloud-'+basename(work).slice('.persona-backup-'.length)+'-'+slug+'.json');
  if (!await exists(file)) await fs.link(staged, file);
  else if (!(await fs.readFile(staged)).equals(await fs.readFile(file))) throw new Error('Changed sync record');
}

/** The old sync transport has no generation field. Fence both IDs even after a
 * local deletion, until an account-aware migration has reconciled the records.
 * Never apply this fence to human/ or use the record as a global ID redirect. */
export async function personaCloudHolds() {
  const root = agentsDir();
  const held = new Set<string>();
  if (!await exists(root)) return held;
  for (const name of await fs.readdir(root)) {
    if (!name.startsWith('.persona-cloud-') || !name.endsWith('.json')) continue;
    const file = join(root, name);
    if (!await exists(file)) throw new Error('Sync record disappeared');
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    if (data.version !== 1 || data.status !== 'pending' || !protectedPersona(data.slug) ||
        !validAgentSyncSlug(data.id) || protectedPersona(data.id)) throw new Error('Unknown sync record');
    held.add(data.slug);
    held.add(data.id);
  }
  return held;
}
