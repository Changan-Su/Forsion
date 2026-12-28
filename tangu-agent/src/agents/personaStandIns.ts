import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { parse, stringify } from 'smol-toml';
import { agentsDir } from '../core/tanguHome.js';
import { isStandInSlugShape, validAgentSyncSlug } from '../contracts/agentSyncRules.js';
import { atomicWriteText } from './builtinBaseline.js';
import { exists } from './personaIdentity.js';

export interface StandInMove { slug: string; hash: string }
const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');
const config = (slug: string) => join(agentsDir(), slug, 'config.toml');

async function readBinding(slug: string) {
  if (!validAgentSyncSlug(slug) || !isStandInSlugShape(slug) ||
      !await exists(join(agentsDir(), slug)) || !await exists(config(slug))) throw new Error('Invalid stand-in');
  const raw = await fs.readFile(config(slug), 'utf8');
  return {raw, meta:parse(raw), hash:digest(raw)};
}

// Registry enumeration skips unreadable directories. Do not silently orphan
// a damaged child of the body we are about to replace.
export async function inspectStandIns(body: string): Promise<StandInMove[]> {
  const result: StandInMove[] = [];
  const seen = new Set<string>();
  for (const slug of (await fs.readdir(agentsDir())).sort()) {
    if (!validAgentSyncSlug(slug) || !isStandInSlugShape(slug)) continue;
    const binding = await readBinding(slug).catch(e => {
      if (slug.startsWith(body+'-standin-') || slug.startsWith(body+'-') && /^[a-f0-9]{6}-standin-/.test(slug.slice(body.length+1))) throw e;
      return null;
    });
    if (!binding) continue;
    const owner = binding.meta.stand_in_of;
    if (typeof owner === 'string' && owner.trim() === body && owner !== body) throw new Error('Malformed owner');
    if (owner !== body) continue;
    const {stand_in_channel:channel, stand_in_peer:peer} = binding.meta;
    if (typeof channel !== 'string' || !channel.trim() || channel.trim() !== channel ||
        (peer !== undefined && (typeof peer !== 'string' || !/^[a-f0-9]{8}$/.test(peer)))) throw new Error('Invalid stand-in channel');
    const key = JSON.stringify([channel,peer]);
    if (seen.has(key)) throw new Error('Ambiguous stand-in');
    seen.add(key);
    result.push({slug,hash:binding.hash});
  }
  return result;
}

// Only the parent pointer changes. Private files, peer keys, history and
// directory identity stay in place. The backup contains the original config.
export async function stageStandIns(work: string, body: string, id: string, children: StandInMove[]) {
  for (const child of children) {
    const {raw,meta,hash} = await readBinding(child.slug);
    if (hash !== child.hash || meta.stand_in_of !== body) throw new Error('Changed stand-in');
    await atomicWriteText(join(work,child.slug+'-before.toml'), raw);
    await atomicWriteText(join(work,child.slug+'-after.toml'), stringify({...meta, stand_in_of:id}));
  }
}

export async function publishStandIns(work: string, body: string, id: string, children: StandInMove[]) {
  for (const child of children) {
    const {meta,hash} = await readBinding(child.slug);
    const staged = join(work,child.slug+'-after.toml');
    if (!await exists(staged)) {
      if (meta.stand_in_of !== id) throw new Error('Missing stand-in binding');
      continue;
    }
    if (hash !== child.hash || meta.stand_in_of !== body) throw new Error('Changed stand-in');
    await fs.rename(staged, config(child.slug));
  }
}

// Some plugin drivers send their old default on every message. Remember *only*
// the existing bindings that used this body (or one of its stand-ins). Never
// redirect the built-in globally or claim a later conversation on the channel.
export async function stageChannelPins(work: string, body: string, children: StandInMove[]) {
  const {query} = await import('../core/db.js');
  const rows = await query<Array<{id:string;session_id:string;agent_config:unknown}>>(
    'SELECT b.id, b.session_id, s.agent_config FROM tangu_wechat_bindings b JOIN chat_sessions s ON s.id = b.session_id AND s.user_id = b.user_id WHERE b.is_active = TRUE');
  const owners = new Set([body,...children.map(c=>c.slug)]);
  const keys = [];
  for (const row of rows) {
    const cfg = typeof row.agent_config === 'string' ? JSON.parse(row.agent_config) : row.agent_config;
    if (owners.has(cfg?.agentSlug)) keys.push(digest(JSON.stringify([row.id,row.session_id])));
  }
  if (keys.length) await atomicWriteText(join(work,body+'-pins.json'),JSON.stringify({body,keys}));
}

export async function isLegacyChannelPin(owner: string, pin: string, binding: {id:string;session_id:string}) {
  if (!validAgentSyncSlug(owner) || !await exists(join(agentsDir(),owner))) return false;
  const file = join(agentsDir(),owner,'.persona-pins.json');
  if (!await exists(file)) return false;
  const data = JSON.parse(await fs.readFile(file,'utf8'));
  return data.body === pin && Array.isArray(data.keys) && data.keys.includes(digest(JSON.stringify([binding.id,binding.session_id])));
}
