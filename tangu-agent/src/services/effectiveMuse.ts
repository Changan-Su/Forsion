import { overlayMuseControl } from './museControl.js';
import { loadSpecialAgentsConfig, type MuseConfig } from './specialAgentsConfig.js';

/** The settings Muse actually runs on: the user's own with the admin-managed ones laid over them.
 *  For deciding when and how to run. Never write it back; edits and diffs start from loadSpecialAgentsConfig(). */
export function effectiveMuseConfig(): MuseConfig {
  return overlayMuseControl(loadSpecialAgentsConfig().muse);
}
