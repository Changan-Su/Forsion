import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parse } from 'smol-toml';
import { agentsDir, teamsDir } from '../core/tanguHome.js';
import { getRawSection } from '../core/config.js';
import { codingHistory } from '../services/codingUsageSql.js';
import { readBuiltinBaseline } from './builtinBaseline.js';

async function optional<T>(read: () => Promise<T>, missing: T): Promise<T> {
  try { return await read(); } catch (e: any) {
    if (e.code === 'ENOENT') return missing;
    throw e;
  }
}

/** Hide only a pristine, unused scaffold. No deletion, sync mutation or
 * permanent negative decision. A restored reference makes it visible again. */
export async function keepLocalCoding(stockConfig: string, stockSoul: string): Promise<boolean> {
  const root = agentsDir();
  const dir = path.join(root, 'coding');
  try {
    const raw = await fs.readFile(path.join(dir, 'config.toml'), 'utf8');
    const meta = parse(raw);
    if (typeof meta.created_at !== 'string' || raw !== stockConfig) return true;
    if (await fs.readFile(path.join(dir, 'SOUL.md'), 'utf8') !== stockSoul) return true;
    if ((await readBuiltinBaseline(dir)).state === 'unknown') return true;
    for (const entry of await fs.readdir(dir)) {
      if (entry === 'Library' && !(await fs.readdir(path.join(dir, entry))).length) continue;
      if (!['config.toml', 'SOUL.md', '.builtin-baseline.json'].includes(entry)) return true;
    }
    for (const file of [path.join(root, '.meta.json'), path.join(root, 'muse', 'triggers.json')]) {
      const data = await optional(() => fs.readFile(file, 'utf8'), null);
      if (data !== null && JSON.stringify(JSON.parse(data)).includes('"coding"')) return true;
    }
    for (const entry of await optional(() => fs.readdir(teamsDir(), { withFileTypes: true }), [])) {
      if (!entry.isDirectory()) continue;
      const team = parse(await fs.readFile(path.join(teamsDir(), entry.name, 'config.toml'), 'utf8'));
      if (JSON.stringify(team).includes('"coding"')) return true;
    }
    if (Object.values(getRawSection('channels') || {}).some((ch:any) => ch?.agentSlug === 'coding')) return true;
    return await codingHistory();
  } catch {
    return true;
  }
}
