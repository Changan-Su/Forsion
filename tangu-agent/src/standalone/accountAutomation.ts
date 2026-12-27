// The same trigger store, evaluator and execution ledger as a local engine.
// Notifications are local. A model step requires an independent, freshly authorized account clock.
import type { RequestHandler, Router } from 'express';
import { hasScheduleGrant } from './modelTickets.js';
import { requireAccountId } from '../core/accountScope.js';
import { evaluateTriggers, loadTriggers, markTriggersFired, nextRunAt, removeTrigger, triggerEpoch, triggerRev, upsertTrigger, validateTriggerInput, type MuseTrigger, type ValidatedTrigger } from '../services/museTriggers.js';
import { executionReply, listExecutions, runActions } from '../services/automation.js';

const requestKey = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{32,36}$/.test(id);
const conditions = new Set(['manual', 'at', 'daily_at', 'every']);
const safe = (t: Pick<ValidatedTrigger, 'cond' | 'actions' | 'agentSlug' | 'observe'>) =>
  conditions.has(t.cond.type) && !t.agentSlug && !t.observe && !!t.actions?.length &&
  t.actions.every((a, i) => a.type === 'notify' || (a.type === 'agent_run' && i === t.actions!.length - 1));
const paid = (t: Pick<ValidatedTrigger, 'actions'>) => t.actions?.some(a => a.type === 'agent_run') === true;
const row = (t: MuseTrigger) => {
  const { scheduleStamp: _, creationKey: _key, ...info } = t;
  return { ...info, rev: triggerRev(t), nextRunAt: nextRunAt(t) };
};

export function registerAccountAutomation(router: Router, guard: RequestHandler) {
  const busy = new Set<string>();
  const handle = (fn: RequestHandler): RequestHandler => async (req, res, next) => {
    const id = requireAccountId('automation');
    if (busy.has(id)) return void res.status(409).json({ detail: 'Automation busy' });
    busy.add(id);
    try { await fn(req, res, next); } catch { if (!res.headersSent) res.status(503).json({ detail: 'Automation unavailable' }); }
    finally { busy.delete(id); }
  };
  const rules = '/agent/special/muse/triggers';
  const base = '/agent/special/automation';
  router.get(rules, handle(async (_req, res) => {
    res.json({ triggers: (await loadTriggers()).filter(safe).map(row) });
  }));
  router.post(rules, guard, handle(async (req, res) => {
    const body = req.body;
    if (!body || !conditions.has(body.cond_type) || !Array.isArray(body.actions) ||
        !body.actions.length || body.actions.some((a: any) => a?.type !== 'notify' && a?.type !== 'agent_run') ||
        body.agent_slug || body.observe || body.only || (body.id !== undefined && !/^[\w-]{1,100}$/.test(String(body.id)))) {
      res.status(400).json({ detail: 'Unsupported account action' }); return;
    }
    if (body.cond_type !== 'manual' && !/^[0-9a-f]{64}$/.test(body.scheduleStamp)) { res.sendStatus(403); return; }
    const v = validateTriggerInput(body);
    if (!v.ok || !safe(v.value)) { res.status(400).json({ detail: v.ok ? 'Unsupported rule' : v.error }); return; }
    if (paid(v.value) && (body.paid !== true || !/^[0-9a-f]{64}$/.test(body.scheduleStamp))) {
      res.sendStatus(403); return;
    }
    if (body.id && !(await loadTriggers()).some(t => t.id === body.id && safe(t))) { res.sendStatus(404); return; }
    const create = paid(v.value) && !body.id;
    if (create && !requestKey(body.requestId)) { res.sendStatus(400); return; }
    const result = await upsertTrigger(v.value, body.id, {
      actor: 'user', expectedRev: body.expectedRev, scheduleStamp: body.scheduleStamp,
      ...(create && { originRunId: 'account-create:' + body.requestId }),
    });
    if (!result.ok) { res.status(result.conflict ? 409 : 400).json({ detail: result.error }); return; }
    res.json({ trigger: row(result.trigger), created: result.created });
  }));
  router.post(rules + '/:id/remove', handle(async (req, res) => {
    const id = String(req.params.id);
    if (!(await loadTriggers()).some(t => t.id === id && safe(t)) || !await removeTrigger(id)) { res.sendStatus(404); return; }
    res.json({ ok: true });
  }));
  router.post(base + '/triggers/:id/fire', guard, handle(async (req, res) => {
    const t = (await loadTriggers()).find(t => t.id === req.params.id && safe(t));
    if (!t) { res.sendStatus(404); return; }
    const origin = req.body?.origin === 'button' ? 'button' : 'manual';
    if (origin === 'button' && (!t.enabled || t.cond.type !== 'manual')) { res.sendStatus(403); return; }
    if (paid(t)) {
      if (!requestKey(req.body?.requestId)) { res.sendStatus(400); return; }
      if (!t.scheduleStamp) { res.sendStatus(403); return; }
      if (!hasScheduleGrant(t.scheduleStamp)) {
        res.status(428).json({ stamp: t.scheduleStamp, rev: triggerRev(t) }); return;
      }
      if (req.body?.expectedRev !== triggerRev(t)) { res.sendStatus(409); return; }
    }
    const r = await runActions(t, origin, undefined, null, paid(t) ? req.body.requestId : undefined);
    const queued = r.status === 'done' && r.steps.some(step => !!step.executionRunId);
    res.json({ ...r, ...(queued && { status: 'queued' }), ok: r.status === 'done' });
  }));
  router.get(base + '/executions/:executionId/runs/:runId', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const reply = await executionReply(req.query.triggerId, req.params.executionId, req.params.runId);
      if (!reply) { res.sendStatus(404); return; }
      res.json(reply);
    } catch { res.sendStatus(503); }
  });
  router.get(base + '/executions', async (req, res) => {
    try { res.json({ executions: await listExecutions(typeof req.query.triggerId === 'string' ? req.query.triggerId : undefined, Number(req.query.limit) || 50) }); }
    catch { res.sendStatus(503); }
  });
  router.post(base + '/kick', guard, handle(async (req, res) => {
    const stamp = req.body?.stamp;
    if (typeof stamp !== 'string' || !/^[a-f0-9]{64}$/.test(stamp)) { res.sendStatus(403); return; }
    const eligible = (t: MuseTrigger) => safe(t) && t.enabled && t.cond.type !== 'manual' && t.scheduleStamp === stamp;
    const selected = (await loadTriggers()).filter(eligible);
    if (selected.some(paid) && !hasScheduleGrant(stamp)) { res.sendStatus(403); return; }
    const due = await evaluateTriggers(selected);
    let failed = false;
    for (const t of due.slice(0, 5)) {
      const r = await runActions(t, 'auto', undefined, null);
      if (r.status !== 'done') { failed = true; continue; }
      await markTriggersFired([t.id], new Date(), undefined, new Map([[t.id, triggerEpoch(t)]]));
    }
    const active = due.length ? (await loadTriggers()).filter(eligible) : selected;
    const next = active.map(t => nextRunAt(t)).filter((n): n is string => !!n).sort()[0];
    res.status(failed ? 503 : 200).json({ ok: !failed, idle: !active.length, next });
  }));
}
