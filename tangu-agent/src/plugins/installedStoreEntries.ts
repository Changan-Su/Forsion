/** 这台机器上装了哪些商店插件(目录名和包 manifest id 都算;和桌面 marketService.installedMarketItem 比 installSlug 是同一条规则)。
 *  读不出来 → null:当不知道,不当一个都没装。云端 / 只认单一目录的形态也是 null。 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { pluginsDir } from '../core/tanguHome.js';
import { bundleDirs, bundleEffectiveId } from './bundles.js';

export function installedStoreSlugs(): Set<string> | null {
  if (process.env.TANGU_PLUGINS === 'off' || process.env.TANGU_PLUGINS_DIR) return null;
  try {
    const slugs = new Set<string>();
    for (const dir of bundleDirs()) {
      slugs.add(path.basename(dir));
      const id = bundleEffectiveId(dir);
      if (id) slugs.add(id);
    }
    try {
      for (const name of readdirSync(pluginsDir())) if (!name.startsWith('.')) slugs.add(name);
    } catch (e: any) { if (e?.code !== 'ENOENT') throw e; }
    return slugs;
  } catch { return null; }
}
