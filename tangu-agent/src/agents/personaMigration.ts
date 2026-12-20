import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parse, stringify } from 'smol-toml';
import { agentSlugLocalOnly } from '../contracts/agentSyncRules.js';
import { agentsDir } from '../core/tanguHome.js';
import { withKeyLock } from '../core/keyLock.js';
import { validInPlace, protectedPersonas, validPersonalId, type PersonalChoice, type PersonaPlan } from '../contracts/personaMigration.js';
import { atomicWriteText, writeBuiltinBaseline } from './builtinBaseline.js';
import { BUILTIN_AVATAR_FILENAME, builtinAgentAvatar } from './builtinAvatars.js';
import { AVATAR_EXT_MIME, AVATAR_MAX_BYTES, builtinAgentDef, getAgent, invalidateAgentCache, listAgents, withAgentLock } from './agentRegistry.js';
import { busyPersonaSlugs, prepareReferenceMove, captureReferences, type ReferenceScope } from './agentRename.js';

import { exists, identity, personaPortrait } from './personaIdentity.js';
import { pendingPlan, publishFolders, journalPath, scheduleFile, linkedFiles } from './personaJournal.js';
import { inspectCloud, personaCloudHolds, stageCloud } from './personaCloud.js';
import { inspectStandIns, stageStandIns, stageChannelPins, type StandInMove } from './personaStandIns.js';

const marker = () => path.join(agentsDir(), '.persona-v2');

function imageUrl(data?: Buffer, mime?: string) {
  if (!data?.length || data.length > AVATAR_MAX_BYTES || !mime) return;
  return 'data:' + mime + ';base64,' + data.toString('base64');
}

export async function personaPlan({ preview = false } = {}): Promise<PersonaPlan | null> {
  const agents = await listAgents();
  const pending = await pendingPlan();
  if (pending) return pending.plan;
  const root = agentsDir();
  const reserved = await personaCloudHolds();
  const taken = [...new Set([...(await fs.readdir(root)).map(x => x.replace(/\.md$/, '')), ...reserved, ...protectedPersonas, 'coding','dsh','general-assistant','code-reviewer','writing-polish'])];
  // Keep presentation data out of the plan hash, confirmation and recovery journal.
  const portraits: PersonaPlan['portraits'] = preview ? {} : undefined;
  const items: PersonaPlan['items'] = [];
  const unchanged: PersonaPlan['stock'] = [];
  const hash = createHash('sha256').update(root);
  const linked = new Set<string>();
  let busy: Set<string> | undefined;
  for (const slug of protectedPersonas) {
    const stock = builtinAgentDef(slug)!;
    const original = stock.nameZh || stock.name, originalEn = stock.nameEn || stock.name;
    const a = await getAgent(slug);
    if (!a && !await exists(path.join(root,slug,'config.toml')).catch(() => true)) continue;
    if (!a || a.shareDefaultMemory) linked.add(slug);
    const state = a && await identity(a, stock).catch(() => null);
    hash.update(slug).update(state?.hash ?? 'unknown');
    if (state && !state.custom) {
      unchanged.push({slug,name:original,nameEn:originalEn});
      continue;
    }
    let id = slug + '-personal';
    for (let i = 2; taken.includes(id); i++) id = slug + '-personal-' + i;
    const name = a?.nameZh || a?.name || original;
    const nameEn = a?.nameEn || a?.name || originalEn;
    if (portraits && state && a) {
      const builtin = builtinAgentAvatar(slug);
      const mime = AVATAR_EXT_MIME[path.extname(a.avatar || '').slice(1).toLowerCase()];
      portraits[slug] = {
        currentName: name, currentNameEn: nameEn,
        current: imageUrl(state.displayPortrait, mime), noPortrait: state.noPortrait,
        builtin: imageUrl(builtin?.data, builtin?.mimeType),
      };
    }
    const item: PersonaPlan['items'][number] = {slug, id, name: name === original ? name + '（个人）' : name,
      nameEn: nameEn === originalEn ? nameEn + ' (personal)' : nameEn, original, originalEn, memory:true, skills:true};
    if (!state) item.unverified = true;
    else item.changed = state.changed;
    if (a?.shareDefaultMemory && slug !== 'xyra') item.linked = true;
    try {
      if (!state || !a || a.standInOf) throw new Error('Unknown identity');
      const children = await inspectStandIns(slug);
      const sync = await inspectCloud(slug, !!a.cloudSync);
      const plugins = await pluginPreferences(path.join(root,slug));
      hash.update(JSON.stringify([children,sync,plugins]));
      if (children.length) item.standIns = children.length;
      if (sync.pending) item.cloud = sync.history ? 'history' : 'preference';
      busy ??= await busyPersonaSlugs();
      if (busy.has(slug) || children.some(c => busy!.has(c.slug))) item.blocked = true;
    } catch { item.blocked = true; }
    items.push(item);
  }
  // A deferred copy that reads xyra must get its snapshot before xyra can be reset.
  if (items.some(c => c.blocked && linked.has(c.slug))) {
    const shared = items.find(c => c.slug === 'xyra');
    if (shared) shared.blocked = true;
  }
  if (!items.length) return null;
  hash.update(JSON.stringify(items));
  return { ...(portraits && { portraits }), supportsInPlace:true, items, stock:unchanged, token: hash.digest('hex'), coding: agents.some(a => a.slug === 'coding'), taken: taken.filter(id => !id.includes('-standin-') && /^[a-z0-9-]+$/.test(id)) };
}

async function copyTree(src: string, dest: string, top: (key: string) => boolean) {
  await fs.cp(src, dest, { recursive: true, force: false, errorOnExist: true, filter: async file => {
    if ((await fs.lstat(file)).isSymbolicLink()) throw new Error('Linked agent data');
    return file === src || top(path.relative(src, file).split(path.sep)[0]);
  } });
}


// Only declared, non-secret settings can be shared with a second identity.
// Credentials, opaque plugin files and unrecognized settings stay with the owner.
async function pluginPreferences(backup: string) {
  const entries: Array<[string,string]> = [];
  const dir = path.join(backup,'plugins');
  if (!await exists(dir)) return entries;
  const {getPluginMeta} = await import('../plugins/registry.js');
  for (const name of (await fs.readdir(dir)).sort()) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}\.json$/.test(name)) continue;
    const plugin = getPluginMeta(name.slice(0,-5));
    if (!plugin?.scopes?.includes('agent') || !plugin.settings) continue;
    if (!await exists(path.join(dir,name))) throw new Error('Missing plugin settings');
    const source = JSON.parse(await fs.readFile(path.join(dir,name),'utf8'));
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Invalid plugin preferences');
    const values: Record<string,unknown> = Object.create(null);
    for (const field of plugin.settings.fields) {
      if (!Object.hasOwn(source,field.key) || ('secret' in field && field.secret) || field.type === 'image-list') continue;
      const value = source[field.key];
      const type = field.type === 'toggle' ? 'boolean' : field.type === 'number' ? 'number' : 'string';
      if (typeof value === type) values[field.key] = value;
    }
    if (!Object.keys(values).length) continue;
    entries.push([name,JSON.stringify(values)]);
  }
  return entries;
}

const memoryFiles = new Set(['MEMORY.md','LOG','Library','HUMAN.md','HARNESS.md','.memory-tombstones.json']);


/** Stage both folders on the same volume. The original remains recoverable in
 * a hidden, non-syncing folder. Never replace an existing personal agent. */
async function stage(item: PersonaPlan['items'][number], work: string, children: StandInMove[]) {
  const { slug, id, memory, skills } = item;
  const root = agentsDir();
  const src = path.join(root, slug);
  const dst = path.join(root, id);
  if (!item.inPlace && (await exists(dst) || await exists(dst + '.md'))) throw new Error('Agent in use');
  const a = await getAgent(slug);
  if (!a || a.standInOf) throw new Error('Agent unavailable');
  const backup = path.join(work, slug + '-original');
  const fresh = path.join(work, slug + '-stock');

  const meta = parse(await fs.readFile(path.join(src,'config.toml'),'utf8'));
  // Direct updates publish just the identity files. Never rename the owner's
  // directory or copy a live database, schedule, plugin or stand-in to a new ID.
  const stat = await fs.stat(src,{bigint:true});
  await atomicWriteText(path.join(work,slug+'-identity'),[stat.dev,stat.ino,stat.birthtimeNs].join(':'));
  const portrait = await personaPortrait(a);
  if (a.avatar !== BUILTIN_AVATAR_FILENAME && await exists(path.join(src,'Library',BUILTIN_AVATAR_FILENAME))) {
    throw new Error('Portrait filename occupied');
  }
  if (item.inPlace) {
    await fs.mkdir(backup);
    await fs.mkdir(fresh);
    for (const file of ['config.toml','SOUL.md','.avatar-removed','.builtin-baseline.json']) {
      if (await exists(path.join(src,file))) await copyTree(path.join(src,file),path.join(backup,file),()=>true);
    }
    const lib = path.join(src,'Library');
    await exists(lib);
    if (a.avatar && !portrait?.virtual) {
      const filename = path.basename(a.avatar);
      await copyTree(path.join(lib,filename),path.join(backup,filename),()=>true);
    }
    await stageIdentity(slug,meta,fresh);
    return;
  }
  await copyTree(src, backup, () => true);
  const custom: Record<string,unknown> = { ...meta, name: a.name === a.nameEn ? item.nameEn : item.name, name_zh: item.name, name_en: item.nameEn, created_by:'user' };
  // Keep the original directory (and thus its Super Agent identity) with the
  // personal copy. The stock folder gets only the selected categories.
  // A personal copy has a new slug and cannot resolve the old virtual reference.
  if (portrait?.virtual) {
    const ext = a.avatar === 'avatar.jpg' ? 'jpg' : 'webp';
    await fs.writeFile(path.join(work,`${slug}-personal.${ext}`),portrait.bytes,{flag:'wx'});
    custom.avatar = a.avatar;
  }
  if (a.shareDefaultMemory) custom.share_default_memory = false;
  if (agentSlugLocalOnly(slug)) delete custom.cloud_sync;
  await atomicWriteText(path.join(work,slug+'-personal.toml'), stringify(custom));
  await copyTree(backup, fresh, k => scheduleFile(k) || (memory && memoryFiles.has(k)) || (skills && (k === 'skills' || k === '.disabled-inherited-skills.json')));
  if (skills) for (const [name,raw] of await pluginPreferences(backup)) {
    await fs.mkdir(path.join(fresh,'plugins'),{recursive:true});
    await atomicWriteText(path.join(fresh,'plugins',name),raw);
  }
  const cloud = await inspectCloud(slug, !!a.cloudSync);
  if (cloud.pending !== !!item.cloud) throw new Error('Sync settings changed');
  await stageCloud(work, item, cloud);
  await stageStandIns(work, slug, id, children);
  await stageChannelPins(work, slug, children);
  // Consent to share files and bypass a stand-in belongs to the original body only.
  for (const key of ['cloud_sync','stand_in_off','stand_in_library','stand_in_agent_md']) delete meta[key];
  const lib = path.join(fresh,'Library');
  await fs.mkdir(lib, { recursive:true });
  if (a.avatar) await fs.rm(path.join(lib,path.basename(a.avatar)),{force:true});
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
  await stageIdentity(slug,meta,fresh);
}

async function stageIdentity(slug: string, meta: Record<string,unknown>, fresh: string) {
  const stock = builtinAgentDef(slug)!;
  const lib = path.join(fresh,'Library');
  await fs.mkdir(lib,{recursive:true});
  for (const key of ['name_zh','name_en','name_pref','avatar']) delete meta[key];
  Object.assign(meta,{name:stock.name, name_zh:stock.nameZh || '',name_en:stock.nameEn || stock.name,
    description:stock.description, developer_instructions:stock.systemPrompt, version:stock.version,created_by:stock.createdBy});
  if (stock.avatar) meta.avatar=stock.avatar;
  await atomicWriteText(path.join(fresh,'config.toml'),stringify(meta));
  await atomicWriteText(path.join(fresh,'SOUL.md'),stock.soul || '');
  const entry = (text: string) => ({text,version:stock.version});
  await writeBuiltinBaseline(fresh,{systemPrompt:entry(stock.systemPrompt),soul:entry(stock.soul || ''),description:entry(stock.description || '')});
}

export async function confirmPersonas(token: string, choices: PersonalChoice[]) {
  const root = agentsDir();
  return withKeyLock('personas:' + root, async () => {
    const plan = await personaPlan();
    if (!plan || plan.token !== token || !Array.isArray(choices)) throw new Error('Stale plan');
    const available = plan.items.filter(item => !item.blocked);
    if (choices.length !== available.length || (plan.items.length && !available.length)) throw new Error('Invalid selection');
    const items = available.map(item => {
      const c = choices.find(x => x.slug === item.slug);
      if (c?.inPlace !== undefined && c.inPlace !== true) throw new Error('Invalid mode');
      if (plan.resume && (c?.inPlace !== item.inPlace || c?.id !== item.id || c?.skills !== item.skills || c?.memory !== item.memory)) throw new Error('Invalid migration');
      if (c?.inPlace) {
        if (!plan.supportsInPlace || !validInPlace(c)) throw new Error('Invalid direct update');
        return {...item,id:item.slug,inPlace:true,memory:true,skills:true};
      }
      if (!c || typeof c.id !== 'string' || !validPersonalId(c.id,plan,choices) ||
          typeof c.skills !== 'boolean' || typeof c.memory !== 'boolean') throw new Error('Invalid migration choice');
      return {...item,id:c.id,skills:c.skills,memory:c.memory};
    });
    if (items.some(i=>i.inPlace && i.linked) && items.some(i=>i.slug==='xyra' && !i.memory)) {
      throw new Error('Shared memory is still in use');
    }
    const pending = await pendingPlan();
    let journalFile = pending?.file ?? journalPath(items.some(i => i.inPlace));
    const children: Record<string, StandInMove[]> = pending?.children ?? {};
    if (!pending) for (const item of items) children[item.slug] = await inspectStandIns(item.slug);
    const keys = [...new Set([...items.flatMap(a => [a.slug,a.id]).sort(),
      ...Object.values(children).flat().map(c => c.slug).sort()])];
    const moved:Record<string,string[]> = {};
    const locked = async (i: number): Promise<void> => {
      if (i < keys.length) return withAgentLock(keys[i], () => locked(i+1));
      const moves = [];
      const metaPath = path.join(root,'.meta.json');
      if (await exists(metaPath)) {
        const meta = JSON.parse(await fs.readFile(metaPath,'utf8'));
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('Invalid agent preferences');
      }
      const scopes:Record<string,ReferenceScope> = pending?.scopes ?? {};
      for (const item of items) {
        if (item.inPlace) continue;
        // The default agent stays on the refreshed built-in; only chats, teams and
        // automations follow the personal copy. Users can pick the copy again later.
        // Journals from older engines saved defaultAgent:true; ignore it on resume too.
        const scope = scopes[item.slug] = {...(scopes[item.slug] ?? await captureReferences(item.slug,item.id)), defaultAgent:false};
        moved[item.slug] = scope.sessions;
        moves.push(await prepareReferenceMove(item.slug,item.id,scope));
      }
      if (!plan.resume && items.length) {
        const dir = '.persona-backup-'+randomUUID();
        const work = path.join(root,dir);
        await fs.mkdir(work,{mode:0o700});
        try {
          for (const item of items) await stage(item, work, children[item.slug]);
          if ((await personaPlan())?.token !== token) throw new Error('Changed during migration');
          // Persist the validated choices before the first rename. A restart
          // can complete the same batch, without allocating any more IDs.
          const journal = {dir,scopes,children,plan:{...plan,items,resume:true}};
          const staged = path.join(work,'plan.json');
          await atomicWriteText(staged,JSON.stringify(journal));
          // Older engines would publish the personal config without its photo.
          const files = await fs.readdir(work);
          if (files.some(file => file.endsWith('-personal.jpg'))) journalFile = journalPath(false, 'jpeg');
          else if (files.some(file => file.endsWith('-personal.webp'))) journalFile = journalPath(false, true);
          await fs.link(staged,journalFile);
        } catch (e) {
          await fs.rm(work,{force:true,recursive:true});
          throw e;
        }
      }
      if (items.length) {
        await publishFolders();
        invalidateAgentCache();
        const {invalidateAgentPluginSettings} = await import('../plugins/settingsStore.js');
        invalidateAgentPluginSettings(keys);
        for (const move of moves) if ((await move()).length) throw new Error('Reference migration incomplete');
      }
      // This engine never moves the default, so later choices of the copy are the user's own.
      // Written before the completion record so a crash never makes this batch look legacy.
      await atomicWriteText(path.join(root,'.persona-default-v1'),new Date().toISOString());
      await atomicWriteText(marker(),JSON.stringify({version:2,items:items.map(({slug,id}) => ({slug,id}))}));
      if (items.length) await fs.unlink(journalFile);
    };
    await locked(0);
    return moved;
  });
}
