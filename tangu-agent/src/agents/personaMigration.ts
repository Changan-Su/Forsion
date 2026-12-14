import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parse, stringify } from 'smol-toml';
import { agentsDir } from '../core/tanguHome.js';
import { withKeyLock } from '../core/keyLock.js';
import { protectedPersonas, validPersonalId, type PersonalChoice, type PersonaPlan } from '../contracts/personaMigration.js';
import { atomicWriteText } from './builtinBaseline.js';
import { builtinAgentAvatar } from './builtinAvatars.js';
import { builtinAgentDef, getAgent, invalidateAgentCache, listAgents, listStandIns, withAgentLock } from './agentRegistry.js';
import { prepareReferenceMove, captureReferences, type ReferenceScope } from './agentRename.js';

import { exists, identity } from './personaIdentity.js';
import { pendingPlan, publishFolders, journalPath, scheduleFile, linkedFiles } from './personaJournal.js';
const marker = () => path.join(agentsDir(), '.persona-v2');

async function blocked(slug: string) {
  const entries = await fs.readdir(path.join(agentsDir(),slug));
  return entries.some(k => /^\.cloudsync-.+\.json$/.test(k) && k !== '.cloudsync-accounts.json') ||
    (await listStandIns(slug)).length > 0;
}

export async function personaPlan(): Promise<PersonaPlan | null> {
  const agents = await listAgents();
  const pending = await pendingPlan();
  if (pending) return pending.plan;
  const root = agentsDir();
  const taken = [...new Set([...(await fs.readdir(root)).map(x => x.replace(/\.md$/, '')), ...protectedPersonas, 'coding','dsh','general-assistant','code-reviewer','writing-polish'])];
  const items: PersonaPlan['items'] = [];
  const unchanged: PersonaPlan['stock'] = [];
  const hash = createHash('sha256').update(root);
  for (const slug of protectedPersonas) {
    const stock = builtinAgentDef(slug)!;
    const a = await getAgent(slug);
    if (!a) {
      if (await exists(path.join(root, slug, 'config.toml'))) throw new Error('Unreadable agent');
      continue;
    }
    const state = await identity(a, stock);
    hash.update(slug).update(state.hash);
    if (!state.custom) {
      unchanged.push({slug,name:stock.nameZh || stock.name,nameEn:stock.nameEn || stock.name});
      continue;
    }
    let id = slug + '-personal';
    for (let i = 2; taken.includes(id); i++) id = slug + '-personal-' + i;
    const name = a.nameZh || a.name;
    const nameEn = a.nameEn || a.name;
    items.push({ slug, id, blocked: !!a.cloudSync || !!a.standInOf || await blocked(slug), name: name === stock.nameZh ? name + '（个人）' : name,
      nameEn: nameEn === stock.nameEn ? nameEn + ' (personal)' : nameEn, original: stock.nameZh || stock.name,
      originalEn: stock.nameEn || stock.name, memory: true, skills: true });
  }
  if (!items.length && await exists(marker())) return null;
  hash.update(JSON.stringify(items));
  return { items, stock:unchanged, token: hash.digest('hex'), coding: agents.some(a => a.slug === 'coding'), taken: taken.filter(id => /^[a-z0-9-]+$/.test(id)) };
}

async function copyTree(src: string, dest: string, top: (key: string) => boolean) {
  await fs.cp(src, dest, { recursive: true, force: false, errorOnExist: true, filter: async file => {
    if ((await fs.lstat(file)).isSymbolicLink()) throw new Error('Linked agent data');
    return file === src || top(path.relative(src, file).split(path.sep)[0]);
  } });
}


const memoryFiles = new Set(['MEMORY.md','LOG','Library','HUMAN.md','HARNESS.md','.memory-tombstones.json']);


/** Stage both folders on the same volume. The original remains recoverable in
 * a hidden, non-syncing folder. Never replace an existing personal agent. */
async function stage(item: PersonaPlan['items'][number], work: string) {
  const { slug, id, memory, skills } = item;
  const root = agentsDir();
  const src = path.join(root, slug);
  const dst = path.join(root, id);
  if (await exists(dst) || await exists(dst + '.md') || (await listStandIns(slug)).length) throw new Error('Agent in use');
  const a = await getAgent(slug);
  if (!a || a.standInOf || a.cloudSync) throw new Error('Agent unavailable or syncing');
  const stock = builtinAgentDef(slug)!;

  const backup = path.join(work, slug + '-original');
  const fresh = path.join(work, slug + '-stock');

  const meta = parse(await fs.readFile(path.join(src,'config.toml'),'utf8'));
  await copyTree(src, backup, () => true);
  const custom: Record<string,unknown> = { ...meta, name: a.name === a.nameEn ? item.nameEn : item.name, name_zh: item.name, name_en: item.nameEn, created_by:'user', cloud_sync:false };
  // Keep the original directory (and thus its Super Agent identity) with the
  // personal copy. The stock folder gets only the selected categories.
  if (a.shareDefaultMemory) custom.share_default_memory = false;
  await atomicWriteText(path.join(work,slug+'-personal.toml'), stringify(custom));
  await copyTree(backup, fresh, k => scheduleFile(k) || (memory && memoryFiles.has(k)) || (skills && (k === 'skills' || k === '.disabled-inherited-skills.json')));
  const lib = path.join(fresh,'Library');
  await fs.mkdir(lib, { recursive:true });
  if (a.avatar) await fs.rm(path.join(lib,path.basename(a.avatar)),{force:true});
  const portrait = builtinAgentAvatar(slug);
  if (portrait) await fs.writeFile(path.join(lib,'avatar.jpg'),portrait.data,{flag:'wx'});
  for (const key of ['name_zh','name_en','name_pref','avatar']) delete meta[key];
  if (!memory) for (const key of ['library_order','share_default_memory']) delete meta[key];
  if (a.shareDefaultMemory && slug !== 'xyra') {
    // Snapshot before publishing any of the built-ins, including xyra.
    // Both the working personal directory and an opted-in built-in get
    // their own files. Preserve dormant private files in the backup.
    const source = path.join(root,'xyra');
    if (!await exists(source)) throw new Error('Shared memory unavailable');
    for (const [n,key] of linkedFiles.entries()) {
      const old = path.join(source,key);
      if (!await exists(old)) continue;
      const snapshot = path.join(work,slug+'-memory-'+n);
      await copyTree(old,snapshot,()=>true);
      if (memory) {
        const target = path.join(fresh,key);
        await fs.rm(target,{recursive:true,force:true});
        await copyTree(snapshot,target,()=>true);
      }
    }
    delete meta.share_default_memory;
  }
  if (!skills) {
    // Never broaden an allow-list when resetting optional integrations.
    delete meta.apps;
    meta.enabled_skill_ids = [];
    meta.enabled_mcp_servers = [];
  }
  Object.assign(meta,{name:stock.name, name_zh:stock.nameZh || '',name_en:stock.nameEn || stock.name,
    description:stock.description, developer_instructions:stock.systemPrompt, version:stock.version,created_by:stock.createdBy});
  if (portrait) meta.avatar='avatar.jpg';
  await atomicWriteText(path.join(fresh,'config.toml'),stringify(meta));
  await atomicWriteText(path.join(fresh,'SOUL.md'),stock.soul || '');
  const stat = await fs.stat(src,{bigint:true});
  await atomicWriteText(path.join(work,slug+'-identity'),[stat.dev,stat.ino,stat.birthtimeNs].join(':'));
}

export async function confirmPersonas(token: string, choices: PersonalChoice[]) {
  const root = agentsDir();
  return withKeyLock('personas:' + root, async () => {
    const plan = await personaPlan();
    if (!plan || plan.token !== token || !Array.isArray(choices) || choices.length !== plan.items.length) throw new Error('Stale plan');
    const items = plan.items.map(item => {
      const c = choices.find(x => x.slug === item.slug);
      if (item.blocked || (plan.resume && (c?.id !== item.id || c?.skills !== item.skills || c?.memory !== item.memory))) throw new Error('Invalid migration');
      if (!c || typeof c.id !== 'string' || !validPersonalId(c.id,plan,choices) ||
          typeof c.skills !== 'boolean' || typeof c.memory !== 'boolean') throw new Error('Invalid migration choice');
      return {...item,id:c.id,skills:c.skills,memory:c.memory};
    });
    const keys = items.flatMap(a => [a.slug,a.id]).sort();
    const moved:Record<string,string[]> = {};
    const locked = async (i: number): Promise<void> => {
      if (i < keys.length) return withAgentLock(keys[i], () => locked(i+1));
      const moves = [];
      const metaPath = path.join(root,'.meta.json');
      if (await exists(metaPath)) {
        const meta = JSON.parse(await fs.readFile(metaPath,'utf8'));
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('Invalid agent preferences');
      }
      const scopes:Record<string,ReferenceScope> = (await pendingPlan())?.scopes ?? {};
      for (const item of items) {
        const scope = scopes[item.slug] ??= await captureReferences(item.slug,item.id);
        moved[item.slug] = scope.sessions;
        moves.push(await prepareReferenceMove(item.slug,item.id,scope));
      }
      if (!plan.resume && items.length) {
        const dir = '.persona-backup-'+randomUUID();
        const work = path.join(root,dir);
        await fs.mkdir(work,{mode:0o700});
        try {
          for (const item of items) await stage(item, work);
          if ((await personaPlan())?.token !== token) throw new Error('Changed during migration');
          // Persist the validated choices before the first rename. A restart
          // can complete the same batch, without allocating any more IDs.
          const journal = {dir,scopes,plan:{...plan,items,resume:true}};
          const staged = path.join(work,'plan.json');
          await atomicWriteText(staged,JSON.stringify(journal));
          await fs.link(staged,journalPath());
        } catch (e) {
          await fs.rm(work,{force:true,recursive:true});
          throw e;
        }
      }
      if (items.length) {
        await publishFolders();
        invalidateAgentCache();
        for (const move of moves) if ((await move()).length) throw new Error('Reference migration incomplete');
      }
      await atomicWriteText(marker(),JSON.stringify({version:2,items:items.map(({slug,id}) => ({slug,id}))}));
      if (items.length) await fs.unlink(journalPath());
    };
    await locked(0);
    return moved;
  });
}
