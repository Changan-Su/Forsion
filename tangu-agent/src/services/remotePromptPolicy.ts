import { deps } from '../seams/runtime.js';
import { UNREADABLE, modeEntryDenied, storedConfigForAdmission } from './pluginModes.js';

/** The shared admission check for a prompt answered from outside the running computer. */
export async function remoteModeDenied(run: { session_id?: unknown }): Promise<string | null> {
  return modeEntryDenied(
    await deps().state.getAgentConfig(String(run.session_id)).then(storedConfigForAdmission, () => UNREADABLE),
    'remote',
  );
}
