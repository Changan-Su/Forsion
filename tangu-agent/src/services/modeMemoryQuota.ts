/**
 * 插件模式往 Agent 记忆里新增或改写的次数上限(写得太多太杂会冲淡普通记忆)。按插件 + 会话、插件 + 日期各数一份,
 * 落盘计数(重启不清零)。只在同一进程里串行(进程内的键锁);CLI 和桌面引擎同时开时两边各自计数,可能多放行。
 * 额度在写入之前扣:之后写入失败(重复、版本冲突、写满、取消)也算一次。日期按本机当前时区。
 * 读不出计数文件、或里面的值不是非负整数 = 不知道写过几次 → 拒写,也不写回(读失败 ≠ 零)。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tanguHome } from '../core/tanguHome.js';
import { withKeyLock } from '../core/keyLock.js';

export const MODE_MEMORY_LIMITS = { perSession: 20, perDay: 50 } as const;

const file = (): string => path.join(tanguHome(), 'plugin-mode-memory-quota.json');
const day = (now: Date): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** 记一次写入;超限返回拒绝原因(英文,回给模型),否则 null。只记 add / update,forget 不占额度。 */
export function takeModeMemoryQuota(pluginId: string, sessionId: string, now = new Date()): Promise<string | null> {
  return withKeyLock('plugin-mode-memory-quota', async () => {
    let counts: Record<string, number> = {};
    if (existsSync(file())) {
      try {
        const parsed = JSON.parse(readFileSync(file(), 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad shape');
        if (!Object.values(parsed).every((v) => Number.isSafeInteger(v) && (v as number) >= 0)) throw new Error('bad count');
        counts = parsed;
      } catch { return 'The memory write counter for plugin modes could not be read, so nothing was written. Try again later.'; }
    }
    const today = day(now);
    const dayKey = `day|${today}|${pluginId}`;
    const sessionKey = `session|${sessionId}|${pluginId}`;
    if ((counts[sessionKey] || 0) >= MODE_MEMORY_LIMITS.perSession) return `This plugin has reached its limit of ${MODE_MEMORY_LIMITS.perSession} memory entries added or rewritten in this chat. Nothing was written.`;
    if ((counts[dayKey] || 0) >= MODE_MEMORY_LIMITS.perDay) return `This plugin has reached its limit of ${MODE_MEMORY_LIMITS.perDay} memory entries added or rewritten today. Nothing was written.`;
    // 只留今天的日计数和会话计数(会话计数不按日期清,条数有限)
    const kept: Record<string, number> = {};
    for (const [k, v] of Object.entries(counts)) if (!k.startsWith('day|') || k.startsWith(`day|${today}|`)) kept[k] = v;
    kept[dayKey] = (kept[dayKey] || 0) + 1;
    kept[sessionKey] = (kept[sessionKey] || 0) + 1;
    mkdirSync(path.dirname(file()), { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(kept));
    renameSync(tmp, file());
    return null;
  });
}
