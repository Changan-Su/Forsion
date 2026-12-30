import { describe, expect, it } from 'vitest';
import { createBootTimer } from './bootTimer.js';

describe('createBootTimer', () => {
  it('reports the total since process start and the slow phases, slowest first', () => {
    let t = 0;
    const timer = createBootTimer(() => t);
    t = 900; timer.enter('sqlite');
    t = 905; timer.enter('mcp(notion)');
    t = 2905; timer.enter('listen');
    t = 2930;
    expect(timer.summary()).toBe('2930ms: mcp(notion) 2000, load 900, listen 25');
  });

  it('leaves out the list when every phase was quick', () => {
    let t = 0;
    const timer = createBootTimer(() => t);
    t = 5;
    expect(timer.summary()).toBe('5ms');
  });
});
