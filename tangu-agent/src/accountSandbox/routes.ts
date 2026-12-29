/**
 * What the page needs to know about the account's sandbox. For an account without one these answer exactly like a route
 * that does not exist here.
 *   GET  /agent/account-sandbox       its state
 *   POST /agent/account-sandbox/open  start it in the background (the page opened a conversation)
 */
import type { Router } from 'express';
import type { AccountSandboxes } from './sandboxes.js';

export function registerAccountSandboxRoutes(router: Router, sandboxes: AccountSandboxes, notAvailable: object): void {
  router.get('/agent/account-sandbox', (req, res) => {
    sandboxes.view((req as any).accountId).then((view) => { if (view) res.json(view); else res.status(403).json(notAvailable); },
      () => res.status(503).json({ code: 'SANDBOX_UNKNOWN', detail: 'The state of the sandbox could not be checked' }));
  });
  router.post('/agent/account-sandbox/open', (req, res) => {
    const account = (req as any).accountId as string;
    sandboxes.enrolled(account).then((yes) => {
      if (!yes) return void res.status(403).json(notAvailable);
      if (sandboxes.openAhead(account)) res.status(202).json({ ok: true });
      else res.status(409).json({ code: 'SANDBOX_LATER', detail: 'A task that began before is still running. The sandbox starts after it' });
    }, () => res.status(503).json({ code: 'SANDBOX_UNKNOWN', detail: 'The state of the sandbox could not be checked' }));
  });
}
