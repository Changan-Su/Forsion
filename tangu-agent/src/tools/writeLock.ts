// 宿主写盘的全局串行锁。**可重入**。
//
// 为什么单开一个叶子模块(零 import):
//   - `services/checkpoints.ts` 的恢复要和写类工具**同一把锁**(不然回退能和别人在飞的 run 交叠)。
//     它去 import `tools/hostExec.ts` 只为拿一把锁,会把整张工具表拽进 service 层。
//   - 锁本身没有任何依赖,放叶子模块两边都单向依赖它,不成环。
//
// 为什么必须可重入(codex 2026-08-17 评审 P1):快照要和写在**同一个临界区**里 ——
// `registry.executeTool` 在锁里做「拍 pre-image → 执行工具 → 取写后指纹」,而工具自己
// (`hostExec` 的 write_file/edit_file、`applyPatch`)内部本来就各自 `withWriteLock`。
// 不可重入的话内层等外层放锁、外层等内层跑完 = **死锁**。
//
// 拿 AsyncLocalStorage 判「我是不是已经在锁里」:它跨 await 传递,而写路径全是 async。

import { AsyncLocalStorage } from 'node:async_hooks';

const held = new AsyncLocalStorage<true>();

let locked = false;
const waiters = new Set<() => void>();

/** Only queued writers can withdraw. The current owner releases after all its work settles. */
export async function withWriteLock<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (held.getStore()) return fn();
  await new Promise<void>((resolve, reject) => {
    if (!locked) { locked = true; resolve(); return; }
    const cancel = () => {
      waiters.delete(enter);
      reject(signal!.reason);
    };
    const enter = () => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    };
    waiters.add(enter);
    signal?.addEventListener('abort', cancel, { once: true });
  });
  try {
    signal?.throwIfAborted();
    return await held.run(true, fn);
  } finally {
    const next = waiters.values().next().value;
    if (next) { waiters.delete(next); next(); }
    else locked = false;
  }
}

/** 当前异步上下文是否已持有写锁(只为断言/单测;业务代码别拿它做分支)。 */
export function holdingWriteLock(): boolean {
  return held.getStore() === true;
}
