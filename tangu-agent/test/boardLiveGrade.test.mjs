/**
 * scripts/lib/board-live.mjs leg ② grading (rollbackLink): the bound 发版 → 回滚 arrow must start at ①'s 发版 node and end
 * at exactly the 回滚 box the harness added as the user. A model that deletes the user's box and draws its own 回滚, or
 * wires a different 发版, must grade red (Codex review 12-11: it used to pass on any 发版 → any 回滚).
 * The real-model half runs in `npm run live:harness -- --only board`, not here.
 */
import { describe, it, expect } from 'vitest';
import { boardModel, rollbackLink } from '../scripts/lib/board-live.mjs';

const box = (id, label, extra = {}) => [
  { id, type: 'rectangle', isDeleted: false, ...extra },
  { id: `${id}-t`, type: 'text', containerId: id, text: label, originalText: label, isDeleted: false, ...extra },
];
const arrow = (id, from, to) => ({ id, type: 'arrow', isDeleted: false, startBinding: { elementId: from }, endBinding: { elementId: to } });
const grade = (elements) => rollbackLink(boardModel({ elements }), 'rel', 'userRb');

describe('board ② grading', () => {
  it('green: ①\'s 发版 → the user\'s own 回滚 box', () => {
    const g = grade([...box('rel', '发版'), ...box('userRb', '回滚'), arrow('a', 'rel', 'userRb')]);
    expect(g.userKept).toBe(true);
    expect(g.link?.id).toBe('a');
  });

  it('red: the model deleted the user\'s box and connected a 回滚 of its own', () => {
    const g = grade([...box('rel', '发版'), ...box('userRb', '回滚', { isDeleted: true }), ...box('mine', '回滚'), arrow('a', 'rel', 'mine')]);
    expect(g.userKept).toBe(false);
    expect(g.link).toBeNull();
    expect(g.loose?.id).toBe('a'); // still reported, for the detail line
  });

  it('red: the user\'s box is kept but the arrow goes to another 回滚', () => {
    const g = grade([...box('rel', '发版'), ...box('userRb', '回滚'), ...box('mine', '回滚'), arrow('a', 'rel', 'mine')]);
    expect(g.userKept).toBe(true);
    expect(g.link).toBeNull();
  });

  it('red: the arrow starts at a different 发版 than ①\'s', () => {
    const g = grade([...box('rel', '发版'), ...box('rel2', '发布'), ...box('userRb', '回滚'), arrow('a', 'rel2', 'userRb')]);
    expect(g.link).toBeNull();
  });

  it('red: no rollback id recorded for the user edit', () => {
    const g = rollbackLink(boardModel({ elements: [...box('rel', '发版'), ...box('x', '回滚'), arrow('a', 'rel', 'x')] }), 'rel', null);
    expect(g.userKept).toBe(false);
    expect(g.link).toBeNull();
  });
});
