/** A login keychain for a fake HOME (macOS; a no-op elsewhere).
 *
 *  A program started under a fake HOME finds no login keychain there. Chrome and Electron then ask macOS to create one, which
 *  opens an authorization dialog on the developer's screen and holds the program up until somebody answers it. */
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const security = async (args, env) => (await run('/usr/bin/security', args, { env, timeout: 10_000 })).stdout.trim();

/** Creates the keychain, unlocked, and makes it the default under `home`. Throws, so that nothing is started, when `home` does not
 *  resolve to it or when the developer's own default or search list changed. */
export async function throwawayKeychain(home) {
  if (process.platform !== 'darwin') return;
  const own = () => Promise.all([security(['default-keychain'], process.env), security(['list-keychains'], process.env)]).then((r) => r.join('\n'));
  const env = { PATH: '/usr/bin:/bin', HOME: home };
  const before = await own();
  mkdirSync(join(home, 'Library', 'Keychains'), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'Library', 'Preferences'), { recursive: true, mode: 0o700 });
  const name = join(home, 'Library', 'Keychains', 'harness.keychain');
  const file = `${name}-db`; // `security` adds the suffix. A keychain named "login" does not unlock with the password given here.
  await security(['create-keychain', '-p', 'harness', name], env);
  await security(['default-keychain', '-d', 'user', '-s', file], env);
  await security(['list-keychains', '-d', 'user', '-s', file], env);
  await security(['unlock-keychain', '-p', 'harness', file], env);
  await security(['set-keychain-settings', file], env); // no auto-lock
  const resolved = (await security(['default-keychain'], env)).replace(/^"|"$/g, '');
  if (!resolved.endsWith(file)) throw new Error(`throwaway keychain: ${home} resolves to ${resolved || 'no keychain'}`);
  if (await own() !== before) throw new Error("throwaway keychain: the developer's own keychain settings changed");
}
