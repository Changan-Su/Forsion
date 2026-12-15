// Only touch native grid entries and our own plain text blocks. Leave all
// unrelated source bytes, including comments and unrecognised views, intact.
import { randomUUID } from 'node:crypto';
import { parse } from 'yaml';
export type Cell = [number, number, number];
export type Change =
  | { kind: 'add' | 'edit'; id: string; title: string; text: string }
  | { kind: 'move'; id: string; place: Cell }
  | { kind: 'remove'; id: string };
export function parseChange(raw: unknown): Change {
  const { kind, id, title, text, place } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[a-zA-Z][\w-]{0,62}$/.test(id) || id in Object.prototype)
    throw Error('Invalid card id');
  if (kind === 'remove') return { kind, id };
  if (
    kind === 'move' &&
    Array.isArray(place) &&
    place.length === 3 &&
    place.every((p, i) => Number.isInteger(p) && p >= [0, 2, 1][i] && p <= [999, 12, 20][i])
  )
    return { kind, id, place: place as Cell };
  if (
    (kind === 'add' || kind === 'edit') &&
    typeof title === 'string' &&
    title.trim() &&
    title.length <= 70 &&
    !/[\x00-\x1f]/.test(title) &&
    typeof text === 'string' &&
    text.length <= 2600
  )
    return { kind, id, title, text };
  throw Error('Invalid card operation');
}
export type Card = {
  uid: string;
  id: string;
  title: string;
  text: string;
  place: Cell;
  ref?: string;
  fixed?: boolean;
};
const note = (c: Pick<Card, 'title' | 'text' | 'ref'> & { uid?: string }) =>
  [
    '```view',
    'type: home-agent-note',
    'dashVersion: 1',
    'instance: ' + (c.uid ?? randomUUID()),
    'caption: ' + encodeURIComponent(c.title),
    'message: ' + encodeURIComponent(c.text || ' '),
    ...(c.ref ? ['link: ' + c.ref] : []),
    '```',
  ].join('\n');
export function initialGrid() {
  const root = {
    type: 'stack',
    children: [{ type: 'row', id: 'row_1', columns: [{ id: 'col_1', width: 1, children: [{ ref: 'brief' }] }] }],
  };
  return [
    '---',
    'amadeus_page: pg_' + randomUUID().replaceAll('-', ''),
    'amadeus_schema: amadeus.page/3',
    'amadeus_layout: ' + JSON.stringify(root),
    'dashboard3:',
    '  brief: [ 0, 12, 3 ]',
    '---',
    '',
    '<!-- a brief -->',
    '',
    note({ title: 'Brief', text: '' }),
    '',
  ].join('\n');
}
export function grid(source: string) {
  const pageId = /^amadeus_page: ([\w-]+)$/m.exec(source)![1];
  const end = source.indexOf('\n---\n', 4);
  let header = source.slice(0, end);
  let body = source.slice(end + 5);
  const layout = header.split('\n')[3];
  const root = JSON.parse(layout.slice(16));
  const entries: { ref: string }[][] = root.children.flatMap((r: { columns: { children: { ref: string }[] }[] }) =>
    r.columns.map((c) => c.children),
  );
  const extra = parse(header.split('\n').slice(4).join('\n'), { maxAliasCount: 0 });
  const sizes = extra.dashboard3;
  const cards: Card[] = [];
  const originals = new Map<string, string>();
  const ids = entries.flat().map((i) => i.ref);
  const markers = [...body.matchAll(/^<!-- a ([\w-]+) -->$/gm)];
  if (markers.length !== ids.length || markers.some((m, i) => m[1] !== ids[i]))
    throw Error('Unsupported block markers');
  markers.forEach((m, i) => {
    const id = m[1];
    const block = body.slice(m.index! + m[0].length, markers[i + 1]?.index).trim();
    const match =
      /^```view\ntype: home-agent-note\ndashVersion: 1\ninstance: ([a-f0-9-]{36})\ncaption: ([^\n]+)\nmessage: ([^\n]+)\n(?:link: ([\w-]+)\n)?```$/.exec(
        block,
      );
    if (!match || !sizes[id]) return;
    const c = {
      id,
      place: sizes[id] as Cell,
      uid: match[1],
      title: decodeURIComponent(match[2]),
      text: decodeURIComponent(match[3]),
      ref: match[4],
      fixed: !!extra.dashboard3x?.[id],
    };
    if (block !== note(c)) throw Error('Malformed note');
    cards.push(c);
    originals.set(id, block);
  });
  function apply(op: Change, ref?: string, restore?: Cell, uid?: string) {
    const ordered = ids
      .slice()
      .sort(
        (a, b) =>
          (sizes[a]?.[0] ?? Infinity) - (sizes[b]?.[0] ?? Infinity) ||
          (Number(a) || 0) - (Number(b) || 0) ||
          a.localeCompare(b),
      );
    const adjust = (order: string[]) => {
      // Restrict changes to the exact, top-level dashboard3 mapping.
      const lines = header.split('\n');
      const start = lines.indexOf('dashboard3:');
      if (start < 0) throw Error('Unsupported layout');
      for (let i = start + 1; i < lines.length && /^\s/.test(lines[i]); i++) {
        const match = /^  ([\w-]+): \[ (.+) \]$/.exec(lines[i]);
        if (!match || !sizes[match[1]]) continue;
        const id = match[1];
        if (match[2] !== sizes[id].join(', ')) throw Error('Noncanonical layout');
        const index = order.indexOf(id);
        if (index < 0 && id === op.id && op.kind === 'remove') lines.splice(i--, 1);
        else if (index >= 0) {
          const [, w, h] = id === op.id && op.kind === 'move' ? op.place : sizes[id];
          lines[i] = '  ' + id + ': [ ' + [index, w, h].join(', ') + ' ]';
        }
      }
      header = lines.join('\n');
      const cells = parse(lines.slice(4).join('\n'), { maxAliasCount: 0 }).dashboard3;
      if (
        order.some((k, i) => cells[k]?.[0] !== i) ||
        (op.kind === 'remove' && cells[op.id]) ||
        (op.kind === 'move' && (cells[op.id][1] !== op.place[1] || cells[op.id][2] !== op.place[2]))
      )
        throw Error('Unknown layout');
    };
    const card = cards.find((c) => c.id === op.id);
    const token = '<!-- a ' + op.id + ' -->\n\n';
    if (op.kind === 'add') {
      if (
        !entries.length ||
        ids.includes(op.id) ||
        op.id in sizes ||
        !/^dashboard3:$/m.test(header) ||
        ids.length >= 150
      )
        throw Error('Invalid insertion');
      const cell = restore || [Math.max(-1, ...Object.values(sizes).map((v) => (v as number[])[0])) + 1, 6, 2];
      sizes[op.id] = cell;
      ordered.splice(cell[0], 0, op.id);
      entries[0].push({ ref: op.id });
      const last = entries.slice(1).flat()[0];
      const at = last ? body.indexOf('<!-- a ' + last.ref + ' -->') : -1;
      const item = token + note({ ...op, ref, uid }) + '\n';
      if (last && at < 1) throw Error('Unsupported layout');
      body = last ? body.slice(0, at) + item + '\n' + body.slice(at) : body + '\n' + item;
      header = header.replace(/^dashboard3:$/m, 'dashboard3:\n  ' + op.id + ': [ ' + cell.join(', ') + ' ]');
      adjust(ordered);
    } else {
      if (!card) throw Error('Missing card');
      const old = token + originals.get(op.id) + '\n';
      if (!body.includes(old)) throw Error('Non-canonical card');
      if (op.kind === 'edit') body = body.replace(old, () => token + note({ ...op, ref, uid: card.uid }) + '\n');
      else {
        if (card.fixed) throw Error('Fixed placement');
        ordered.splice(ordered.indexOf(op.id), 1);
        if (op.kind === 'move') ordered.splice(op.place[0], 0, op.id);
        adjust(ordered);
        if (op.kind === 'remove') {
          const col = entries.find((col) => col.some((i) => i.ref === op.id))!;
          if (col.length === 1) throw Error('Last card');
          col.splice(
            col.findIndex((i) => i.ref === op.id),
            1,
          );
          if (!body.includes('\n' + old)) throw Error('Invalid spacing');
          body = body.replace('\n' + old, '');
        }
      }
    }
    return header.replace(layout, () => 'amadeus_layout: ' + JSON.stringify(root)) + '\n---\n' + body;
  }
  return { pageId, cards, ids, apply };
}
