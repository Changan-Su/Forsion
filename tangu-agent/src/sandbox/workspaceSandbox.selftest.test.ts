/** A sandbox program that starts commands without confining them (darwin and linux argument forms alike): nothing may run with it. */
import { afterAll, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'tangu-wsself-')));
const executable = path.join(base, 'fake-sandbox');
vi.mock('./hostSandbox.js', () => ({ hostSandboxBackend: () => ({ available: true, executable }) }));
vi.stubEnv('TANGU_HOME', path.join(base, 'engine'));
const { openWorkspaceSandbox, workspaceShellCapability } = await import('./workspaceSandbox.js');
afterAll(() => { vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

it.runIf(process.platform !== 'win32')('opens no sandbox until the self-test has shown that it confines', { timeout: 60_000 }, async () => {
  const root = path.join(base, 'engine', 'workspaces', 'one', 'copy');
  mkdirSync(root, { recursive: true });
  const mark = path.join(base, 'started');
  writeFileSync(executable, `#!/bin/sh\necho x > '${mark}'\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n`, { mode: 0o755 });
  // Opened first, without anyone having asked for the capability.
  await expect(openWorkspaceSandbox({ root })).rejects.toThrow('does not keep files outside');
  expect(existsSync(mark)).toBe(true);
  expect(await workspaceShellCapability()).toMatchObject({ shell: false });
  await expect(openWorkspaceSandbox({ root })).rejects.toThrow('unavailable');
});
