// Local delivery has its own receipt space. Human inbox queries and channel
// forwarders must never see these rows, including on an older desktop.
import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { agentsDir } from '../core/tanguHome.js';
import { isValidSlug, listAgents } from '../agents/agentRegistry.js';
import { deps } from '../seams/runtime.js';
import { query } from '../core/db.js';
import { isMultiAccount } from '../core/accountScope.js';

const hash = (parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function scopeFor(user: string) {
  if (!user || !deps().profile.capabilities.hostExec || isMultiAccount()) throw Error('unavailable');
  return hash([user, deps().brain.amadeus?.accountNamespace?.() ?? '']);
}
type Box = { key: string; slug: string };
export async function mailboxKey(user: string, slug: string) {
  if (!isValidSlug(slug)) return;
  const scope = scopeFor(user);
  const stat = await lstat(join(agentsDir(), slug), { bigint: true });
  if (stat.isDirectory()) return hash([scope, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]);
}
export async function localMail(user: string) {
  const scope = scopeFor(user);
  const boxes: Box[] = [];
  for (const def of await listAgents()) {
    const { slug } = def;
    if (def.standInOf || def.engine || !isValidSlug(slug)) continue;
    // Same identity boundary as Super Agent. Survive a directory rename but
    // never transfer receipts when a different agent takes over its slug.
    const key = await mailboxKey(user, slug);
    if (key) boxes.push({ slug, key });
  }
  const check = () => { if (scopeFor(user) !== scope) throw Error('changed'); };
  const box = (key: string) => {
    check();
    const match = boxes.find(b => b.key === key);
    if (!match) throw Error('missing');
    return match;
  };
  check();
  return {
    boxes,
    async directory() {
      const counts = await query<{recipient: string; n: string | number}[]>(
        'SELECT recipient, COUNT(*) AS n FROM agent_mail WHERE owner_key=? AND read_at IS NULL AND archived_at IS NULL GROUP BY recipient', [scope]);
      check();
      return boxes.map(b => ({ ...b, unread: Number(counts.find(c => c.recipient === b.key)?.n ?? 0) }));
    },
    async send(recipient: string, sender: string, title: string, body: string, nonce: string) {
      box(recipient);
      if (typeof title !== 'string' || !title.trim() || title.length > 200 || typeof body !== 'string' ||
          body.length > 4000 || typeof nonce !== 'string' || !nonce || nonce.length > 256) throw Error('invalid');
      const id = hash([scope, recipient, sender, nonce]).slice(0, 32);
      const args = [scope, recipient, id];
      const [old] = await query<any[]>('SELECT title, body FROM agent_mail WHERE owner_key=? AND recipient=? AND id=?', args);
      if (!old) {
        const [count] = await query<any[]>('SELECT COUNT(*) AS n FROM agent_mail WHERE owner_key=? AND sender=? AND sent_at>=?',
          [scope, sender, new Date(Date.now() - 3600000).toISOString()]);
        if (Number(count.n) >= 20) throw Error('limit');
        check();
        await query(`INSERT INTO agent_mail (owner_key,recipient,id,sender,title,body,sent_at)
          VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, [...args, sender, title.trim(), body, new Date().toISOString()]);
      }
      const [row] = await query<any[]>('SELECT title, body FROM agent_mail WHERE owner_key=? AND recipient=? AND id=?', args);
      check();
      if (row?.title !== title.trim() || row.body !== body) throw Error('changed');
      return { id };
    },
    async list(key: string, archived: boolean, offset = 0) {
      box(key);
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error('invalid');
      const rows = await query<any[]>(`SELECT id,sender,title,sent_at,read_at,archived_at FROM agent_mail
        WHERE owner_key=? AND recipient=? AND archived_at IS ${archived ? 'NOT NULL' : 'NULL'}
        ORDER BY sent_at DESC, id DESC LIMIT 50 OFFSET ?`, [scope, key, offset]);
      check();
      return rows;
    },
    async read(key: string, id: string) {
      box(key);
      const [row] = await query<any[]>('SELECT id,sender,title,body,sent_at,read_at,archived_at FROM agent_mail WHERE owner_key=? AND recipient=? AND id=?',
        [scope, key, id]);
      check();
      if (!row) throw Error('missing');
      return row;
    },
    async receipt(key: string, id: string, op: 'ack' | 'archive' | 'restore') {
      box(key);
      const column = op === 'ack' ? 'read_at' : 'archived_at';
      await query(`UPDATE agent_mail SET ${column}=? WHERE owner_key=? AND recipient=? AND id=?`,
        [op === 'restore' ? null : new Date().toISOString(), scope, key, id]);
      check();
    },
  };
}
