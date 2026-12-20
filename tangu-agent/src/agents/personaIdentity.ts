import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { agentsDir } from '../core/tanguHome.js';
import { readBuiltinCurrent, readBuiltinBaseline, isStockText, type BuiltinTextField } from './builtinBaseline.js';
import { BUILTIN_AVATAR_FILENAME, builtinAgentAvatar, isLegacyBuiltinAvatar, legacyAgentAvatar } from './builtinAvatars.js';
import type { IdentityField } from '../contracts/personaMigration.js';
import type { NormalAgentDef } from './agentRegistry.js';

const norm = (s = '') => s.trim().replace(/\r\n/g, '\n');

function hasPresetName(a: NormalAgentDef, stock: NormalAgentDef) {
  return [stock.name, stock.nameZh, stock.nameEn].includes(a.name) &&
    (a.nameZh || '') === (stock.nameZh || '') && (a.nameEn || '') === (stock.nameEn || '');
}

// Older automatic updates changed the texts without saving a new avatar
// reference. Match the running preset exactly for those installations.
export function hasCurrentPersona(a: NormalAgentDef, stock: NormalAgentDef) {
  return hasPresetName(a, stock) && norm(a.description) === norm(stock.description) &&
    norm(a.systemPrompt) === norm(stock.systemPrompt) && norm(a.soul) === norm(stock.soul);
}

export async function exists(file: string): Promise<boolean> {
  try {
    if ((await fs.lstat(file)).isSymbolicLink()) throw new Error('Linked agent data');
    return true;
  } catch (e: any) { if (e.code === 'ENOENT') return false; throw e; }
}

// Virtual references have no file. Never treat an unreadable custom
// portrait as the default, even if there is artwork for the same slug.
export async function personaPortrait(a: NormalAgentDef) {
  if (!a.avatar) return;
  if (a.avatar !== BUILTIN_AVATAR_FILENAME && !/^(Library\/)?avatar\.(jpg|jpeg|png|webp|gif)$/i.test(a.avatar)) throw new Error('Unexpected portrait path');
  const filename = path.basename(a.avatar);
  const lib = path.join(agentsDir(), a.slug, 'Library');
  await exists(lib);
  const file = path.join(lib, filename);
  if (await exists(file)) return { bytes: await fs.readFile(file), virtual: false };
  const stock = a.avatar === BUILTIN_AVATAR_FILENAME ? builtinAgentAvatar(a.slug)
    : a.avatar === 'avatar.jpg' ? await legacyAgentAvatar(a.slug) : null;
  if (stock) return { bytes: stock.data, virtual: true };
  throw new Error('Missing portrait');
}

export async function identity(a: NormalAgentDef, stock: NormalAgentDef) {
  const dir = path.join(agentsDir(), a.slug);
  await exists(dir);
  const current = await readBuiltinCurrent(dir);
  if (current.state !== 'ok' || current.current.soul === null) throw new Error('Incomplete agent');
  const photo = builtinAgentAvatar(a.slug)?.data;
  const removed = await exists(path.join(dir, '.avatar-removed'));
  const portrait = await personaPortrait(a);
  const bytes = portrait?.bytes;
  const legacy = a.avatar === 'avatar.jpg' && bytes && isLegacyBuiltinAvatar(a.slug, bytes);
  const named = !hasPresetName(a, stock);
  const base = await readBuiltinBaseline(dir);
  if (base.state === 'unknown') throw new Error('Unknown baseline');
  const edited = (field: BuiltinTextField) => {
    const value = current.current[field]!;
    if (norm(value) === norm(stock[field]) || isStockText(a.slug, field, value)) return false;
    return base.state !== 'ok' || !base.baseline[field] || norm(base.baseline[field]?.text) !== norm(value);
  };
  const changed: IdentityField[] = [];
  if (named) changed.push('name');
  if (removed || (bytes && !legacy && !photo?.equals(bytes))) changed.push('avatar');
  for (const field of ['description','systemPrompt','soul'] as const) {
    if (edited(field)) changed.push(field);
  }
  const hash = createHash('sha256').update(current.raw).update(current.current.soul).update(bytes || '').update(String(removed)).digest('hex');
  // The review and the personal copy both use the previous identity's image.
  return { named, custom: changed.length > 0, changed, hash,
    displayPortrait: removed ? undefined : bytes, noPortrait: removed || !a.avatar };
}
