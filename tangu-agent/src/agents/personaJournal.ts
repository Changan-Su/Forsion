import { promises as fs } from 'node:fs';
import path from 'node:path';
import { agentsDir } from '../core/tanguHome.js';
import { withKeyLock } from '../core/keyLock.js';
import { protectedPersona, validPersonalId, type PersonaPlan } from '../contracts/personaMigration.js';
import type { ReferenceScope } from './agentRename.js';
import { publishCloud } from './personaCloud.js';
import { publishStandIns, type StandInMove } from './personaStandIns.js';
import { exists } from './personaIdentity.js';

export const scheduleFile = (k: string) => /^(?:CALENDAR|SCHEDULE)\.db(?:-wal|-shm|-journal)?$/.test(k) || k === 'triggers.json';
export const journalPath = () => path.join(agentsDir(), '.persona-migration.json');

type Journal = {children?: Record<string,StandInMove[]>; dir:string; plan:PersonaPlan; scopes:Record<string,ReferenceScope>};
export const linkedFiles = ['MEMORY.md','LOG','Library/memory','.memory-tombstones.json'];
export async function pendingPlan(): Promise<Journal | null> {
  if (!await exists(journalPath())) return null;
  const {dir,plan,scopes,children} = JSON.parse(await fs.readFile(journalPath(),'utf8')) as Journal;
  if (!/^\.persona-backup-[a-f0-9-]{36}$/.test(dir) || !plan.resume || !Array.isArray(plan.items) ||
      new Set(plan.items.map(i => i.slug)).size !== plan.items.length ||
      !plan.items.every(c => scopes?.[c.slug] && protectedPersona(c.slug) && !protectedPersona(c.id) && typeof c.id === 'string' &&
        validPersonalId(c.id,plan,plan.items))) throw new Error('Invalid migration journal');
  return {dir,plan,scopes,children};
}

/** No registry reads here: this also runs before seeding on restart. Source,
 * backup and staging names make every individual rename safe to resume. */
export async function publishFolders() {
  return withKeyLock(journalPath(),async () => {
    const pending = await pendingPlan();
    if (!pending) return;
    const root = agentsDir();
    const work = path.join(root,pending.dir);
    if (!await exists(work)) throw new Error('Missing migration backup');
    for (const {slug,id,cloud,standIns} of pending.plan.items) {
      const src = path.join(root,slug);
      const dst = path.join(root,id);
      const config = path.join(work,slug+'-personal.toml');
      const fresh = path.join(work,slug+'-stock');
      const original = await fs.readFile(path.join(work,slug+'-identity'),'utf8');
      const moved = await exists(dst);
      const dir = moved ? dst : src;
      if (!await exists(dir)) throw new Error('Missing agent');
      const stat = await fs.stat(dir,{bigint:true});
      if ([stat.dev,stat.ino,stat.birthtimeNs].join(':') !== original) throw new Error('Agent identity changed');
      const children = pending.children?.[slug] ?? [];
      if (!Array.isArray(children) || children.length !== (standIns ?? 0)) throw new Error('Incomplete stand-in migration');
      if (cloud) await publishCloud(work, slug);
      if (!moved) {
        if (!await exists(fresh) || await exists(dst+'.md')) throw new Error('Incomplete staging');
        const deny = path.join(work,slug+'-local-only.json');
        if (await exists(deny)) await fs.rename(deny,path.join(src,'.cloudsync-accounts.json'));
        await fs.rename(src,dst);
      }
      // Keep exactly one live schedule. Archive old sync baselines and leave
      // account preferences with the original (now personal) directory.
      if (await exists(config)) {
        for (const name of await fs.readdir(dst)) {
          if (scheduleFile(name) || (name.startsWith('.cloudsync-') && name !== '.cloudsync-accounts.json') || name === '.builtin-baseline.json' || name === '.bundle-origin') {
            await fs.rename(path.join(dst,name),path.join(work,slug+'-saved-'+name));
          }
        }
        for (const [n,key] of linkedFiles.entries()) {
          const snapshot = path.join(work,slug+'-memory-'+n);
          if (!await exists(snapshot)) continue;
          const target = path.join(dst,key);
          if (await exists(target)) await fs.rename(target,path.join(work,slug+'-previous-'+n));
          await fs.mkdir(path.dirname(target),{recursive:true});
          await fs.rename(snapshot,target);
        }
        await fs.rename(config,path.join(dst,'config.toml'));
      }
      const pins = path.join(work,slug+'-pins.json');
      if (await exists(pins)) await fs.rename(pins,path.join(dst,'.persona-pins.json'));
      await publishStandIns(work, slug, id, children);
      if (await exists(fresh)) {
        if (await exists(src)) throw new Error('Unexpected built-in');
        await fs.rename(fresh,src);
      }
      if (!await exists(src)) throw new Error('Missing built-in');
    }
  });
}
