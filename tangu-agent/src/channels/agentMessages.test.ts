import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configFile } from '../core/tanguHome.js';
import { agentMessagesChannelEnabled, readAgentMessagesConfig, saveAgentMessagesSettings } from './config.js';
import { answerPresence, registerPresenceSink, requestPresence } from '../services/presenceQuery.js';
import { mayMessageChannel, inboxSendProvider } from '../tools/builtin/inboxSend.js';
import { bindWorkspaceRun } from '../workspace/runs.js';
import './hub.js'; // fills in the channel list the tool asks for

vi.mock('../services/agentLoop.js', () => ({}));
vi.mock('../seams/runtime.js', () => ({ deps: () => ({ profile: { appId: 'test', capabilities: { hostExec: true } }, host: {} }) }));

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-messages-')); vi.stubEnv('TANGU_HOME', dir); });
afterEach(() => { bindWorkspaceRun('workspace-run', null); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe('agent message settings', () => {
  it('is disabled by default and leaves an unreadable config untouched', () => {
    writeFileSync(configFile(), JSON.stringify({ channels: {} }));
    expect(readAgentMessagesConfig()).toEqual({ enabled: false, channels: {} });
    writeFileSync(configFile(), '{');
    expect(() => readAgentMessagesConfig()).toThrow();
    expect(readFileSync(configFile(), 'utf8')).toBe('{');
  });
  it('keeps QQ off while an omitted channel remains enabled', () => {
    writeFileSync(configFile(), JSON.stringify({ agentMessages: { enabled: true, channels: { telegram: true } } }));
    const cfg = readAgentMessagesConfig();
    expect(agentMessagesChannelEnabled(cfg, 'telegram')).toBe(true);
    expect(agentMessagesChannelEnabled(cfg, 'wechat')).toBe(true);
    expect(agentMessagesChannelEnabled(cfg, 'qq')).toBe(false);
  });
  it('merges a valid patch without dropping unrelated config', () => {
    writeFileSync(configFile(), JSON.stringify({ other: 1, agentMessages: { enabled: false, channels: { qq: false } } }));
    saveAgentMessagesSettings({ enabled: true, channels: { telegram: true } });
    expect(JSON.parse(readFileSync(configFile(), 'utf8'))).toEqual({ other: 1, agentMessages: { enabled: true, channels: { qq: false, telegram: true } } });
  });
});

describe('presence query', () => {
  it('accepts only the current id and times out to unknown', async () => {
    const seen: any[] = [];
    const off = registerPresenceSink(frame => seen.push(frame));
    try {
      const answer = requestPresence(20);
      expect(seen).toHaveLength(1);
      expect(answerPresence('wrong', true)).toBe(false);
      expect(answerPresence(seen[0].id, false)).toBe(true);
      await expect(answer).resolves.toBe(false);
      await expect(requestPresence(1)).resolves.toBeNull();
    } finally { off(); }
  });
});

describe('inbox tool surface', () => {
  const base = { userId: 'u', sessionId: 's', appId: 'a', runOrigin: 'local' as const };

  it.each([
    { muse: true },
    { subAgentDepth: 1 },
    { runOrigin: 'channel' as const },
    { standIn: { slug: 'copy' } },
  ])('hides agent channel arguments for restricted contexts %j', extra => {
    expect(mayMessageChannel({ ...base, ...extra } as any)).toBe(false);
  });

  it('hides agent channel arguments in a workspace task run', () => {
    bindWorkspaceRun('workspace-run', { domain: { taskId: 'task', role: 'work', folder: 'Work', root: '/tmp/work', git: false, shell: false, online: false }, handle: {} });
    expect(mayMessageChannel({ ...base, runId: 'workspace-run' } as any)).toBe(false);
  });

  it('keeps the original definition when the switch has no enabled channel, then adds both arguments from config', () => {
    writeFileSync(configFile(), JSON.stringify({ channels: { wechat: { enabled: false }, telegram: { enabled: false }, qq: { enabled: false } }, agentMessages: { enabled: true } }));
    const original = inboxSendProvider.tools()[0].definition;
    const hidden = inboxSendProvider.tools()[0].definitionFor!({ ...base } as any);
    expect(JSON.stringify(hidden)).toBe(JSON.stringify(original));

    writeFileSync(configFile(), JSON.stringify({ channels: { wechat: { enabled: false }, telegram: { enabled: true }, qq: { enabled: false } }, agentMessages: { enabled: true, channels: { telegram: true } } }));
    const shown = inboxSendProvider.tools()[0].definitionFor!({ ...base } as any) as any;
    expect(shown.function.parameters.properties.channel.enum).toEqual(['telegram', 'none']);
    expect(shown.function.parameters.required).toEqual(['title', 'channel']);
    expect(shown.function.parameters.properties).toHaveProperty('user_asked');
  });
});
