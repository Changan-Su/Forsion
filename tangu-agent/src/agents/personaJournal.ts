import { promises as fs } from 'node:fs';
import path from 'node:path';
import {parse, stringify} from 'smol-toml';
import {atomicWriteText} from './builtinBaseline.js';
import { agentsDir } from '../core/tanguHome.js';
import { withKeyLock } from '../core/keyLock.js';
import { validInPlace, protectedPersona, validPersonalId, type PersonaPlan } from '../contracts/personaMigration.js';
import type { ReferenceScope } from './agentRename.js';
import { publishCloud } from './personaCloud.js';
import { publishStandIns, type StandInMove } from './personaStandIns.js';
import { exists } from './personaIdentity.js';
import { BUILTIN_AVATAR_FILENAME } from './builtinAvatars.js';

export const scheduleFile = (k: string) => /^(?:CALENDAR|SCHEDULE)\.db(?:-wal|-shm|-journal)?$/.test(k) || k === 'triggers.json';
// 2.15.0 aborts startup on an embedded built-in destination. Keep that
// format for copy-only batches, and isolate batches it cannot resume.
// The first v4 reader only publishes WebP. Keep the same journal schema
// under a distinct name whenever a JPEG needs to be materialized.
export const journalPath = (direct = false, portraits: boolean | 'jpeg' = false) =>
  path.join(agentsDir(), portraits === 'jpeg' ? '.persona-update-v4-jpeg.json'
    : portraits ? '.persona-update-v4.json' : direct ? '.persona-update-v3.json' : '.persona-migration.json');

type Journal = {children?: Record<string,StandInMove[]>; dir:string; plan:PersonaPlan; scopes:Record<string,ReferenceScope>};
export const linkedFiles = ['MEMORY.md','LOG','Library/memory','.memory-tombstones.json'];
export async function pendingPlan(): Promise<(Journal & {file:string}) | null> {
  const direct = await exists(journalPath(true));
  const legacy = await exists(journalPath());
  const portraits = await exists(journalPath(false,true));
  const jpeg = await exists(journalPath(false,'jpeg'));
  const count = [direct,legacy,portraits,jpeg].filter(Boolean).length;
  if (!count) return null;
  if (count > 1) throw new Error('Conflicting persona updates');
  const file = journalPath(direct, jpeg ? 'jpeg' : portraits);
  const {dir,plan,scopes,children} = JSON.parse(await fs.readFile(file,'utf8')) as Journal;
  if (!/^\.persona-backup-[a-f0-9-]{36}$/.test(dir) || !plan.resume || !Array.isArray(plan.items) ||
      ((portraits || jpeg) ? !plan.items.some(i => !i.inPlace) : direct !== plan.items.some(i => i.inPlace === true)) ||
      new Set(plan.items.map(i => i.slug)).size !== plan.items.length ||
      !plan.items.every(c => protectedPersona(c.slug) && (c.inPlace !== undefined
        ? plan.supportsInPlace && validInPlace(c)
        : scopes?.[c.slug] && !protectedPersona(c.id) && typeof c.id === 'string' &&
        validPersonalId(c.id,plan,plan.items)))) throw new Error('Invalid migration journal');
  return {dir,plan,scopes,children,file};
}

// A previous publish attempt may already have consumed the old file. A new
// file, even under the same name, belongs to the user's later selection.
async function changedSinceBackup(file: string, saved: string) {
  if (!await exists(file)) return false;
  if (!await exists(saved)) return true;
  if ((await fs.stat(file)).size !== (await fs.stat(saved)).size) return true;
  return !(await fs.readFile(file)).equals(await fs.readFile(saved));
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
    for (const {slug,id,cloud,standIns,inPlace} of pending.plan.items) {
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
      if (inPlace) {
        // A consumed staged file is already published, including after a crash.
        const backup = path.join(work,slug+'-original');
        const lib = path.join(src,'Library');
        if (!await exists(fresh) || !await exists(backup)) throw new Error('Incomplete direct update');
        if (!await exists(lib)) await fs.mkdir(lib);
        let keepPortrait = false;
        const stagedConfig = path.join(fresh,'config.toml');
        if (await exists(stagedConfig)) {
          // Settings can still change after an interrupted publish. Re-read
          // the owner's config and apply only the fields the user confirmed.
          const current = path.join(src,'config.toml');
          if (!await exists(current)) throw new Error('Missing agent settings');
          const readConfig = async (file: string) => parse(new TextDecoder('utf-8',{fatal:true}).decode(await fs.readFile(file)));
          const live = await readConfig(current);
          const replacement = await readConfig(stagedConfig);
          const savedConfig = path.join(backup,'config.toml');
          if (!await exists(savedConfig)) throw new Error('Missing original agent settings');
          const saved = await readConfig(savedConfig);
          const removed = path.join(src,'.avatar-removed');
          const filename = typeof live.avatar === 'string' ? path.basename(live.avatar) : '';
          keepPortrait = live.avatar !== saved.avatar ||
            await changedSinceBackup(removed, path.join(backup,'.avatar-removed')) ||
            (!!filename && await changedSinceBackup(path.join(lib,filename), path.join(backup,filename)));
          for (const key of ['name','name_zh','name_en','name_pref','avatar','description','developer_instructions','version','created_by']) {
            if (key === 'avatar' && keepPortrait) continue;
            if (key in replacement) live[key] = replacement[key];
            else delete live[key];
          }
          await atomicWriteText(stagedConfig,stringify(live));
          if (!keepPortrait) {
            const replaceFile = filename === BUILTIN_AVATAR_FILENAME ||
              (/^avatar\.(jpg|jpeg|png|webp|gif)$/i.test(filename) && filename !== replacement.avatar);
            if (replaceFile && await exists(path.join(backup,filename))) await fs.rm(path.join(lib,filename),{force:true});
            await fs.rm(removed,{force:true});
          }
        }
        for (const file of ['Library/avatar.jpg','SOUL.md','config.toml','.builtin-baseline.json']) {
          if (keepPortrait && file === 'Library/avatar.jpg') continue;
          const staged = path.join(fresh,file);
          if (await exists(staged)) await fs.rename(staged,path.join(src,file));
        }
        continue;
      }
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
        for (const [ext,filename] of [['webp',BUILTIN_AVATAR_FILENAME],['jpg','avatar.jpg']]) {
          const portrait = path.join(work,`${slug}-personal.${ext}`);
          if (!await exists(portrait)) continue;
          const target = path.join(dst,'Library',filename);
          await fs.mkdir(path.dirname(target), { recursive:true });
          // A restart may see both links. Do not overwrite an unrelated file.
          if (!await exists(target)) await fs.link(portrait,target);
          else if (!(await fs.readFile(target)).equals(await fs.readFile(portrait))) throw new Error('Portrait changed');
          await fs.unlink(portrait);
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
