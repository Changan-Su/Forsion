/**
 * Times each engine boot phase so a slow start names the step that caused it.
 * `summary()` is printed once on ready; the desktop keeps it in the engine log (Settings → view backend log).
 */
export interface BootTimer {
  enter(phase: string): void;
  /** Total since process start, then every phase of at least `minMs`, slowest first. Ends the last phase. */
  summary(minMs?: number): string;
}

export function createBootTimer(now: () => number = () => performance.now()): BootTimer {
  const spans: Array<{ phase: string; ms: number }> = [];
  let current = 'load'; // module loading, before main() runs
  let since = 0; // performance.now() counts from process start
  const close = (): number => {
    const t = now();
    spans.push({ phase: current, ms: t - since });
    since = t;
    return t;
  };
  return {
    enter(phase) {
      close();
      current = phase;
    },
    summary(minMs = 20) {
      const total = close();
      current = 'done';
      const slow = spans.filter((s) => s.ms >= minMs).sort((a, b) => b.ms - a.ms);
      return `${Math.round(total)}ms${slow.length ? `: ${slow.map((s) => `${s.phase} ${Math.round(s.ms)}`).join(', ')}` : ''}`;
    },
  };
}
