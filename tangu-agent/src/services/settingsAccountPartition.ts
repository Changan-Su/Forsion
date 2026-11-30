import { join } from 'node:path';
import { SETTINGS_ACCOUNT_PARTITION } from '../contracts/forsionAccount.js';
import { humanDir } from '../core/tanguHome.js';

export function settingsAccountDir(key: string): string {
  if (!/^[a-f0-9]{32}$/.test(key)) throw new Error('Invalid settings account key');
  return join(humanDir(), SETTINGS_ACCOUNT_PARTITION, key);
}
