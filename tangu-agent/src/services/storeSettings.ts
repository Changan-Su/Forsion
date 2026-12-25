/** The one switch for plugin suggestions (config.json `store.suggest`, on unless the user turned it off). Off means none
 *  in a conversation, none from Muse, no "For you" in the store, and the weekly list is neither made nor sent. */
import { configExists, loadRawConfig, updateSection } from '../core/config.js';

/** A config file that cannot be read counts as off: making the list sends information out. */
export function storeSuggestionsOn(): boolean {
  if (!configExists()) return true;
  const config = loadRawConfig();
  if (!config) return false;
  if (config.store === undefined) return true;
  return !!config.store && typeof config.store === 'object' && config.store.suggest !== false;
}

export function setStoreSuggestions(on: boolean): void {
  updateSection('store', (cur) => ({ ...(cur && typeof cur === 'object' ? cur : {}), suggest: on }));
}
