/** accountReadAllowed:浏览器壳发 GET 之前问的那一句,和引擎 / 宿主用同一份规则。 */
import { describe, expect, it } from 'vitest';
import { accountReadAllowed } from './accountRoutes.js';

describe('accountReadAllowed', () => {
  it('allows the account routes and refuses the ones a multi-account engine refuses by design', () => {
    for (const p of ['/health', '/agent/sessions?archived=false&app_id=tangu', '/agent/agents', '/agent/models?app_id=tangu',
      '/agent/skills', '/agent/inbox/unread-count', '/agent/inbox?limit=20', '/agent/inbox?limit=20&locale=en', '/agent/special/muse/triggers', '/agent/workspace/list?sessionId=x']) {
      expect(accountReadAllowed(p), p).toBe(true);
    }
    for (const p of ['/agent/commands', '/agent/processes', '/agent/plugins', '/agent/projects', '/agent/engines', '/agent/special/config',
      '/agent/agents-meta', '/agent/teams', '/agent/agents/xyra/avatar', '/agent/agents/xyra/human', '/agent/agents/xyra/memory/x']) {
      expect(accountReadAllowed(p), p).toBe(false);
    }
  });
});
