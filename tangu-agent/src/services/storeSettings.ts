/** The one switch for plugin suggestions (config.json `store.suggest`, on unless the user turned it off). Off means none
 *  in a conversation, none from Muse, no "For you" in the store, and the weekly list is neither made nor sent. */
import { statSync } from 'node:fs';
import { loadRawConfig, updateSection } from '../core/config.js';
import { configFile } from '../core/tanguHome.js';

/** A config file that cannot be read counts as off: making the list sends information out. */
export function storeSuggestionsOn(): boolean {
  try { statSync(configFile()); } catch (e: any) { return e?.code === 'ENOENT'; } // no file yet: never turned off
  const config = loadRawConfig();
  if (!config) return false;
  if (config.store === undefined) return true;
  return !!config.store && typeof config.store === 'object' && [undefined, true].includes(config.store.suggest);
}

export function setStoreSuggestions(on: boolean): void {
  updateSection('store', (cur) => ({ ...(cur && typeof cur === 'object' ? cur : {}), suggest: on }));
}
