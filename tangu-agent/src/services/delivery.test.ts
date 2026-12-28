import { expect, it } from 'vitest';
import { DeliveryTracker } from './delivery.js';
import { TaskProgressGuard } from './taskProgressGuard.js';

const write = { callId: 'write', sha256: 'a'.repeat(64) };
const display = { callId: 'display', sha256: write.sha256 };

it('keeps requested captures unverified across steers even with a displayed file', () => {
  const tracker = new DeliveryTracker('run');
  tracker.request('如何截图？不要生成文件');
  expect(tracker.finish('a', 'normal', 'session', Infinity)).toBeUndefined();
  tracker.request('请给我客户端截图，生成报告');
  tracker.fileWritten('/out/report.md', write);
  tracker.display('first', 0, false, '/out/report.md', display);
  tracker.request('先给我现稿');
  const d = tracker.finish('last', 'normal', 'session', Infinity)!;
  expect(d).toMatchObject({ finalMessageId: 'last', evidence: [{ messageId: 'first' }],
    items: [{ missingCode: 'capture_unverified', evidenceIds: [] }, { missingCode: 'contents_unverified', evidenceIds: ['0'] }] });
  expect(d.limit).toBeUndefined();
  tracker.request('send me a file', true);
  expect(tracker.finish('next', 'iteration_limit', 'agent', 4)).toMatchObject({
    limit: { source: 'agent', turns: 4 }, items: [{ missingCode: 'file_missing' }], evidence: [],
  });
});
it('changes the next safe turn for wrap-up and resume only', () => {
  expect(new TaskProgressGuard('先给我现稿').notice).toContain('Stop optional expansion');
  expect(new TaskProgressGuard('continue').notice).toContain('Preserve user edits');
  expect(new TaskProgressGuard('explain this').notice).toBeUndefined();
});

it('nudges only after an actual write and never calls it verified', () => {
  const guard = new TaskProgressGuard('请生成一份报告');
  const call = { id: 'w', type: 'function' as const, function: { name: 'write_file', arguments: '{}' } };
  guard.record([call], [{ tool_call_id: 'w', isError: true }]);
  expect(guard.notice).toBeUndefined();
  guard.record([call], [{ tool_call_id: 'w', isError: false }]);
  expect(guard.notice).toContain('Reopen');
});

it('compares overlapping finish gates once without giving unrelated reads credit', () => {
  const t = new DeliveryTracker('run');
  t.request('Save the report as a file');
  t.review.result({ name: 'list_dir', isError: false }, 'read');
  const input = { checks: { audit: true, visual: true }, reply: "I've saved the file." };
  const review = t.review.assess(input);
  expect(review).toMatchObject({ decision: 'no_evidence', candidates: ['audit', 'visual'], wouldNudge: true });
  t.request('到哪了？');
  expect(t.review.assess(input)).toMatchObject({ decision: 'duplicate', wouldNudge: false, revision: review.revision });
  t.request('只给我草稿');
  expect(t.review.assess(input)).toMatchObject({ decision: 'blocked', waitReason: 'draft', wouldNudge: false, items: review.items });
  t.request('继续');
  expect(t.review.assess(input)).toMatchObject({ decision: 'check_prior_effects', wouldNudge: false });
  t.request('What is a report?', true);
  expect(t.review.assess({ checks: {}, reply: 'Done.' })).toMatchObject({ decision: 'none', items: [] });
});

it('keeps waiting, missing checklist data and rejected captures separate from completion', () => {
  const tracker = new DeliveryTracker('run');
  tracker.request('请给我一张客户端截图');
  const review = tracker.review;
  const input = { checks: { audit: true }, reply: '等你确认后我再继续。' };
  expect(review.assess(input)).toMatchObject({ decision: 'blocked', waitReason: 'waiting', wouldNudge: false });
  expect(review.assess({ ...input, pending: true })).toMatchObject({ waitReason: 'approval' });
  review.record('denied');
  expect(review.assess({ ...input, reply: 'Done.' })).toMatchObject({ waitReason: 'denied', gap: 'capture_unverified' });
  tracker.request('先别改了，只给方案');
  expect(review.assess(input)).toMatchObject({ waitReason: 'pause' });
  tracker.request('Hello', true);
  expect(review.assess({ checks: {}, auditUnknown: true, reply: '' })).toMatchObject({ decision: 'unknown', wouldNudge: false });
});

it('never promotes an act receipt to capture or final business evidence', () => {
  for (const outcome of ['not_sent', 'partial', 'sent_unverified', 'unknown', 'confirmed']) {
    const tracker = new DeliveryTracker('run');
    tracker.request('Take a screenshot.');
    const result = { name: 'act_ui', isError: false, metadata: { computerUse: { version: 1, outcome } } };
    tracker.review.result({ ...result, resolvedToolOrigin: { source: 'plugin', pluginId: 'computer-use' } }, 'browser');
    const input = { checks: { audit: true }, reply: 'Done.' };
    expect(tracker.review.assess(input)).toMatchObject({
      effects: [outcome], wouldNudge: false, gap: 'capture_unverified',
      decision: ['not_sent', 'confirmed'].includes(outcome) ? 'check_evidence' : 'check_prior_effects',
    });
    tracker.request('Take a screenshot.', true);
    tracker.review.result({ ...result, resolvedToolOrigin: { source: 'plugin', pluginId: 'other' } }, 'browser');
    expect(tracker.review.assess(input)).toMatchObject({ effects: ['unknown'], decision: 'check_prior_effects' });
  }
});

it('does not clear uncertainty on a later read, retry receipt or successful action', () => {
  const tracker = new DeliveryTracker('run');
  tracker.request('Send it');
  const input = { checks: { action: true }, reply: 'Done.' };
  expect(tracker.review.assess({ ...input, source: 'recovery' })).toMatchObject({ decision: 'check_prior_effects' });
  tracker.review.result({ name: 'run_bash', metadata: { shellTimedOut: true }, isError: true }, 'system');
  tracker.review.result({ name: 'read_file', isError: false }, 'read');
  tracker.review.record('confirmed');
  expect(tracker.review.assess({ ...input, source: 'retry' })).toMatchObject({
    decision: 'check_prior_effects', wouldNudge: false, effects: ['unknown', 'confirmed'],
  });
});

it('does not attach an earlier capture preview or duplicate event to a later file request', () => {
  const t = new DeliveryTracker('run');
  t.request('Take a screenshot');
  t.display('first', 0);
  t.display('first', 0);
  t.request('Create a report');
  const first = t.finish('last', 'normal', 'session', 1)!;
  expect(first.items[1].missingCode).toBe('file_missing');
  t.fileWritten('report.md', write);
  t.display('last', 0, false, 'report.md', display);
  expect(first.evidence).toHaveLength(1);
  expect(t.finish('last', 'normal', 'session', 1)!.items[1].evidenceIds).toEqual(['1']);
});

it('does not mistake parked, mismatched, partial or ambiguous results for draft writes', () => {
  const g = new TaskProgressGuard('Create a report');
  const call = { id: 'w', type: 'function' as const, function: { name: 'write_file', arguments: '{}' } };
  const ok = { tool_call_id: 'w', isError: false };
  for (const rows of [[{ ...ok, parked: true }], [{ ...ok, name: 'read_file' }], [{ ...ok, metadata: { partial: true } }], [ok, ok]]) {
    g.record([call], rows);
    expect(g.notice).toBeUndefined();
  }
  g.record([call], [ok]);
  expect(g.notice).toContain('Reopen');
  g.record([call], [ok]);
  expect(g.notice).toBeUndefined();
});

it('reads recovery flags only from the immediately preceding segment, never its text', () => {
  const tracker = new DeliveryTracker('run');
  tracker.request('continue');
  const review = tracker.review;
  const row = (tool_results: unknown) => ({ id: 'a', role: 'assistant', tool_results });
  const user = { id: 'u', role: 'user' };
  const check = (data: unknown) => {
    review.recover([row(data), user], 'u');
    return review.assess({ checks: { audit: true }, reply: 'Done.' });
  };
  expect(check([{ inflight: { state: 'pending', sideEffect: 'write' } }])).toMatchObject({ previous: 'not_started', wouldNudge: false });
  expect(check([{ inflight: { state: 'started', sideEffect: 'read' } }]).previous).toBe('read_only');
  expect(check([{ inflight: { state: 'started', sideEffect: 'write' } }, { isError: false }]).previous).toBe('unknown');
  expect(check(JSON.stringify([{ isError: false, content: 'All delivered' }])).previous).toBe('verify');
  expect(check('bad json').previous).toBe('unknown');
  review.recover([row([{ isError: false }]), { ...user, id: 'other' }, user], 'u');
  expect(review.assess({ checks: {}, reply: '' }).previous).toBe('unknown');
});

it('records generated previews separately from the requested report and never sends text to diagnostics', async () => {
  const diagnostics = (await import('node:diagnostics_channel')).channel('tangu.delivery.review');
  const events: unknown[] = [];
  const collect = (e: unknown) => { events.push(e); };
  diagnostics.subscribe(collect);
  try {
    const tracker = new DeliveryTracker('run');
    tracker.request('Create a report on private-subject and attach a screenshot');
    tracker.display('a', 0, true);
    tracker.review.observe('run', 1, { checks: { audit: true }, reply: "I've saved private-subject." });
    expect(events).toMatchObject([{ runId: 'run', iteration: 1, items: [
      { remaining: 'capture_unverified', evidenceRefs: [] }, { remaining: 'file_missing', evidenceRefs: [] },
    ] }]);
    expect(JSON.stringify(events)).not.toContain('private-subject');
    expect(tracker.finish('a', 'normal', 'session', 4)!.items[1].missingCode).toBe('file_missing');
  } finally { diagnostics.unsubscribe(collect); }
});

it('removes only the cancelled capture from the live requirements and review', () => {
  for (const steer of ['不要截图了，只要报告', '截图不用了', '取消截图', 'No screenshots please', "Don't take a screenshot"]) {
    const t = new DeliveryTracker('run');
    t.request('Please take a screenshot and create a report');
    t.request(steer);
    expect(t.requiresCapture, steer).toBe(false);
    expect(t.finish('a', 'normal', 'session', 1)?.items.map(i => i.id)).toEqual(['file']);
    expect(t.review.assess({ checks: {}, reply: '' }).items.map(i => i.kind)).toEqual(['file']);
    t.request('请再给我截图');
    expect(t.requiresCapture).toBe(true);
  }
  const t = new DeliveryTracker('run');
  t.request('请截图');
  t.request('不用截图了');
  expect(t.finish('a', 'normal', 'session', 1)).toBeUndefined();
  t.request('请截图');
  t.request('不要取消截图');
  expect(t.requiresCapture).toBe(true);
});

it('never gives an unlinked source file credit for the requested report', () => {
  const t = new DeliveryTracker('run');
  t.request('Create a report');
  t.fileWritten('/out/report.md', write);
  t.display('source', 0, false, '/inputs/report.md');
  t.display('source', 1, false);
  t.display('source', 2, true, '/out/report.md');
  expect(t.finish('a', 'normal', 'session', 1)?.items[0]).toMatchObject({ missingCode: 'file_missing', evidenceIds: [] });
  expect(t.review.assess({ checks: {}, reply: '' }).items[0].remaining).toBe('file_missing');
  t.display('output', 0, false, '/out/report.md', display);
  expect(t.finish('a', 'normal', 'session', 1)?.items[0]).toMatchObject({ missingCode: 'contents_unverified', evidenceIds: ['3'] });
  t.request('Create another report');
  t.display('old', 0, false, '/out/report.md', display);
  expect(t.finish('b', 'normal', 'session', 1)?.items[0].missingCode).toBe('file_missing');
});
