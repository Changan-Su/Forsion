/** Avatar edits that are the first operation in a fresh installation must wait for the built-in agent scaffold. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const hung = (): Promise<'hung'> => new Promise((r) => setTimeout(() => r('hung'), 3000));

let home = '';
let prevHome: string | undefined;
beforeEach(() => {
  prevHome = process.env.TANGU_HOME;
  home = mkdtempSync(path.join(tmpdir(), 'tangu-avatar-first-'));
  process.env.TANGU_HOME = home;
  vi.resetModules();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  if (prevHome === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
});

describe('头像操作 · 进程首次访问就改默认 agent 的头像', () => {
  it('saves a custom avatar on first use', async () => {
    const reg = await import('../src/agents/agentRegistry.js');
    const { DEFAULT_AGENT_SLUG } = await import('../src/core/tanguHome.js');
    const { builtinAgentAvatar } = await import('../src/agents/builtinAvatars.js');
    expect(builtinAgentAvatar(DEFAULT_AGENT_SLUG)).toBeTruthy();
    const r = await Promise.race([reg.saveAgentAvatar(DEFAULT_AGENT_SLUG, PNG, 'image/png'), hung()]);
    expect(r).toBe('avatar.png');
    expect((await reg.getAgent(DEFAULT_AGENT_SLUG))?.avatar).toBe('avatar.png');
  });

  it('removes the default avatar on first use', async () => {
    const reg = await import('../src/agents/agentRegistry.js');
    const { DEFAULT_AGENT_SLUG } = await import('../src/core/tanguHome.js');
    const r = await Promise.race([reg.deleteAgentAvatar(DEFAULT_AGENT_SLUG), hung()]);
    expect(r).toBe(true);
    expect((await reg.getAgent(DEFAULT_AGENT_SLUG))?.avatar).toBeFalsy();
  });
});
