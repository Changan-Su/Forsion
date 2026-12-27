import { harmlessSideEffect } from '../services/runProgress.js';
import type { ToolCapabilities, ToolContext } from './toolTypes.js';

const CLEANUP_MS = 3000;

/** The caller can stop waiting without settling the operation that owns the write lock. */
export function toolWait(ctx: ToolContext, caps: ToolCapabilities = {}) {
  const timeout = caps.defaultTimeoutMs;
  const timed = timeout && timeout > 0 ? new AbortController() : undefined;
  const signal = timed?.signal ?? ctx.signal;
  const readOnly = harmlessSideEffect(caps.sideEffect ?? 'unknown');
  let detached = false;
  const scopedCtx: ToolContext = signal ? { ...ctx, signal } : ctx;
  if (signal) {
    if (ctx.collectImage) scopedCtx.collectImage = img => !detached && ctx.collectImage!(img);
    if (ctx.displayFile) scopedCtx.displayFile = item => { if (!detached) ctx.displayFile!(item); };
    if (ctx.presentDesk) scopedCtx.presentDesk = spec => { if (!detached) ctx.presentDesk!(spec); };
    if (ctx.persistImageFiles) scopedCtx.persistImageFiles = async items => {
      if (detached) signal.throwIfAborted();
      await ctx.persistImageFiles!(items);
    };
    if (ctx.requestClientAction) scopedCtx.requestClientAction = (req, opts) => detached
      ? Promise.resolve({ ok: false, code: 'aborted' }) : ctx.requestClientAction!(req, opts);
  }

  async function wait<T>(work: () => T | Promise<T>): Promise<T> {
    if (!signal) return work();
    ctx.signal?.throwIfAborted();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let stop: () => void;
    try {
      return await new Promise<T>((resolve, reject) => {
        const detach = () => {
          detached = true;
          reject(ctx.signal?.reason ?? signal.reason);
        };
        // A soft deadline always allows cleanup, even for reads. Stop can shorten it.
        const allowCleanup = () => { grace ??= setTimeout(detach, CLEANUP_MS); };
        stop = () => {
          if (readOnly) detach();
          else allowCleanup();
          timed?.abort(ctx.signal?.reason);
        };
        ctx.signal?.addEventListener('abort', stop, { once: true });
        if (timed) deadline = setTimeout(() => { allowCleanup(); timed.abort(); }, timeout);
        // Observe both outcomes even if the caller has already left.
        Promise.resolve(work()).then(resolve, reject);
      });
    } finally {
      clearTimeout(deadline);
      clearTimeout(grace);
      ctx.signal?.removeEventListener('abort', stop!);
    }
  }
  return { scopedCtx, wait, detached: () => detached };
}
