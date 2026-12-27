/**
 * Asks the desktop app whether the user has left the computer. The question goes out on the approvals stream, the answer comes back to
 * POST /agent/channels/presence. Nobody connected, or no answer in time, is null: unknown, which callers treat as "at the computer".
 */
import { randomUUID } from 'node:crypto';

type Sink = (frame: { type: 'presenceQuery'; id: string }) => void;
const sinks = new Set<Sink>();
const waiting = new Map<string, (away: boolean | null) => void>();

export function registerPresenceSink(sink: Sink): () => void {
  sinks.add(sink);
  return () => { sinks.delete(sink); };
}

export function requestPresence(timeoutMs = 3000): Promise<boolean | null> {
  if (!sinks.size) return Promise.resolve(null);
  return new Promise(resolve => {
    const id = randomUUID();
    const done = (away: boolean | null) => { clearTimeout(timer); waiting.delete(id); resolve(away); };
    const timer = setTimeout(() => done(null), timeoutMs);
    waiting.set(id, done);
    for (const sink of sinks) sink({ type: 'presenceQuery', id });
  });
}

/** false = nothing is waiting for this answer. */
export function answerPresence(id: unknown, away: unknown): boolean {
  const done = typeof id === 'string' && typeof away === 'boolean' ? waiting.get(id) : undefined;
  done?.(away as boolean);
  return !!done;
}
