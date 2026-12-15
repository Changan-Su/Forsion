import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { agentsDir } from '../core/tanguHome.js';
import { readBuiltinCurrent, readBuiltinBaseline, isStockText, type BuiltinTextField } from './builtinBaseline.js';
import { builtinAgentAvatar } from './builtinAvatars.js';
import type { IdentityField } from '../contracts/personaMigration.js';
import type { NormalAgentDef } from './agentRegistry.js';

const norm = (s = '') => s.trim().replace(/\r\n/g, '\n');


export async function exists(file: string): Promise<boolean> {
  try {
    if ((await fs.lstat(file)).isSymbolicLink()) throw new Error('Linked agent data');
    return true;
  } catch (e: any) { if (e.code === 'ENOENT') return false; throw e; }
}

export async function identity(a: NormalAgentDef, stock: NormalAgentDef) {
  const dir = path.join(agentsDir(), a.slug);
  await exists(dir);
  const current = await readBuiltinCurrent(dir);
  if (current.state !== 'ok' || current.current.soul === null) throw new Error('Incomplete agent');
  const photo = builtinAgentAvatar(a.slug)?.data;
  const removed = await exists(path.join(dir, '.avatar-removed'));
  if (a.avatar && !/^(Library\/)?avatar\.(jpg|jpeg|png|webp|gif)$/i.test(a.avatar)) throw new Error('Unexpected portrait path');
  const bytes = a.avatar ? await fs.readFile(path.join(dir, 'Library', path.basename(a.avatar))) : undefined;
  const named = ![stock.name,stock.nameZh,stock.nameEn].includes(a.name) ||
    (a.nameZh || '') !== (stock.nameZh || '') || (a.nameEn || '') !== (stock.nameEn || '');
  const base = await readBuiltinBaseline(dir);
  if (base.state === 'unknown') throw new Error('Unknown baseline');
  const edited = (field: BuiltinTextField) => {
    const value = current.current[field]!;
    if (norm(value) === norm(stock[field]) || isStockText(a.slug, field, value)) return false;
    return base.state !== 'ok' || !base.baseline[field] || norm(base.baseline[field]?.text) !== norm(value);
  };
  const changed: IdentityField[] = [];
  if (named) changed.push('name');
  if (removed || (bytes && !photo?.equals(bytes))) changed.push('avatar');
  for (const field of ['description','systemPrompt','soul'] as const) {
    if (edited(field)) changed.push(field);
  }
  const hash = createHash('sha256').update(current.raw).update(current.current.soul).update(bytes || '').update(String(removed)).digest('hex');
  return { named, custom: changed.length > 0, changed, hash };
}
