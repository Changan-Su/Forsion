import { L } from '../tui/i18n.js';

export const pluginsUnavailable = () => L('插件暂不可用，请稍后重试。', 'Plugins are unavailable. Try again later.');

/** 插件注册表归进程所有。只有先监听的宿主会在首次激活期间接收请求。 */
export let pluginStartup: { status: 'loading' | 'failed'; settled: Promise<void> } | undefined;
const ready = new Set<() => void>();

/** 整批激活失败时，依赖完整注册表的任务留到重扫成功后再启动。 */
export function whenPluginsReady(start: () => void): void {
  if (pluginStartup) ready.add(start);
  else start();
}

export function pluginsReady(): void {
  pluginStartup = undefined;
  for (const start of ready) {
    ready.delete(start);
    try { start(); } catch { console.warn('[tangu] Plugin-dependent background task failed to start'); }
  }
}

export function trackPluginStartup(activation: Promise<void>, shutdown: AbortSignal): void {
  shutdown.addEventListener('abort', () => ready.clear(), { once: true });
  const settled = activation.then(() => {
    if (!shutdown.aborted) pluginsReady();
  }, () => {
    if (pluginStartup) pluginStartup.status = 'failed';
  });
  pluginStartup = { status: 'loading', settled };
}
