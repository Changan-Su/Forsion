import { randomUUID } from 'node:crypto';
import type { State, Entry } from './superAgent.js';

export interface Room {
  id: string;
  kind: 'direct' | 'group' | 'project' | 'friend';
  title: string;
  owner: string;
  members: string[];
  invited: string[];
  muted: string[];
  following?: string[];
  former: string[];
  created: number;
  status: 'open' | 'waiting' | 'declined' | 'done' | 'closed';
  receipts?: { slug: string; action: string; charge: string; tokens: number }[];
  result?: string;
}
export function member(s: State, x: string) {
  const p = s.profiles[x];
  return !!p?.enabled && p.social && p.autonomy !== 'work';
}
export function permitted(s: State, a: string, b: string) {
  return a !== b && member(s, a) && member(s, b) && !s.blocks?.[a]?.includes(b) && !s.blocks?.[b]?.includes(a);
}
export function available(s: State, room: Room, slug: string) {
  return (
    room.status === 'open' &&
    room.members.includes(slug) &&
    !room.muted.includes(slug) &&
    room.members.every((x) => x === slug || permitted(s, slug, x))
  );
}
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
export function connect(s: State, slug: string, to: string[], title: string, kind: Room['kind'], now: number) {
  if (
    !to.length ||
    to.length > 7 ||
    new Set(to).size !== to.length ||
    !to.every((x) => permitted(s, slug, x)) ||
    !to.every((x) => to.every((y) => x === y || permitted(s, x, y)))
  )
    return;
  const rooms = (s.rooms ??= []);
  if (kind === 'direct') {
    const current = rooms.find((r) => r.kind === 'direct' && r.status === 'open' && same(r.members, [slug, ...to]));
    if (current) return current;
  } else {
    if (!title.trim() || (kind === 'friend' && to.length !== 1)) return;
    if (
      rooms.some(
        (r) =>
          r.kind === kind &&
          r.owner === slug &&
          same([...r.members, ...r.invited], [slug, ...to]) &&
          (r.status === 'declined' ||
            (kind === 'friend' && (r.status === 'open' || r.status === 'waiting')) ||
            r.title === title),
      )
    )
      return;
    if (rooms.filter((r) => r.owner === slug && r.created > now - 86400000 && r.kind !== 'direct').length >= 4) return;
  }
  const room: Room = {
    id: randomUUID(),
    title: title.trim().slice(0, 180),
    owner: slug,
    members: kind === 'direct' ? [slug, ...to] : [slug],
    invited: kind === 'direct' ? [] : [...to],
    muted: [],
    former: [],
    kind,
    created: now,
    status: kind === 'direct' ? 'open' : 'waiting',
  };
  rooms.push(room);
  return room;
}
export function changeRoom(s: State, slug: string, id: string, action: string) {
  const room = s.rooms?.find((r) => r.id === id);
  if (!room) throw Error('Unknown room');
  const included = room.members.includes(slug);
  if (room.status === 'waiting' && room.invited.includes(slug) && (action === 'accept' || action === 'decline')) {
    if (action === 'decline') {
      room.status = 'declined';
      return;
    }
    if (!room.members.every((x) => permitted(s, slug, x))) throw Error('Permission changed');
    room.invited = room.invited.filter((x) => x !== slug);
    room.members.push(slug);
    if (!room.invited.length) room.status = 'open';
    return;
  }
  if (!included) throw Error('Not a member');
  if (action === 'follow' || action === 'unfollow') {
    if (room.kind !== 'direct' || room.members.length !== 2 || !available(s, room, slug))
      throw Error('Not a direct contact');
    room.following = (room.following ?? []).filter((x) => x !== slug);
    if (action === 'follow') room.following.push(slug);
    return;
  }
  if (action === 'mute') room.muted = [...new Set([...room.muted, slug])];
  else if (action === 'unmute') room.muted = room.muted.filter((x) => x !== slug);
  else if (action === 'leave') {
    room.former.push(slug);
    room.members = room.members.filter((x) => x !== slug);
    if (room.members.length < 2 || room.owner === slug) room.status = 'closed';
  } else if (action === 'close' && room.owner === slug) room.status = 'closed';
  else if (action === 'block' && room.members.length === 2) {
    const peer = room.members.find((x) => x !== slug)!;
    const blocks = (s.blocks ??= {});
    blocks[slug] = [...new Set([...(blocks[slug] ?? []), peer])];
    for (const r of s.rooms ?? []) if (r.members.includes(slug) && r.members.includes(peer)) r.status = 'closed';
  } else throw Error('Invalid operation');
}

export function conversation(s: State, slug: string, peers: string[]) {
  const pool = peers.filter((x) => permitted(s, slug, x));
  const rooms = (s.rooms ?? []).filter((r) => r.members.includes(slug) || r.invited.includes(slug));
  const invite = rooms.find(
    (r) => r.status === 'waiting' && r.invited.includes(slug) && r.members.every((x) => pool.includes(x)),
  );
  if (invite)
    return {
      slug,
      peers: [],
      replyTo: [],
      inbox: [],
      invitation: { id: invite.id, from: invite.owner, kind: invite.kind, title: invite.title },
    };
  const eligible = rooms.filter(
    (r) => available(s, r, slug) && r.members.every((x) => x === slug || pool.includes(x)) && r.kind !== 'friend',
  );
  const last = new Map<string, Entry>();
  for (const e of s.entries)
    if (e.roomId && e.kind === 'chat' && (e.from === slug || e.to.includes(slug))) last.set(e.roomId, e);
  const active = eligible
    .filter((r) => {
      const e = last.get(r.id);
      if (!e) return r.kind === 'project' ? r.owner !== slug : r.kind === 'group' && r.owner === slug;
      return e.from !== slug && e.to.includes(slug) && e.at > (s.minds[slug]?.socialSeen?.[r.id] ?? 0);
    })
    .sort((a, b) => (last.get(b.id)?.at ?? b.created) - (last.get(a.id)?.at ?? a.created))[0];
  const replyTo = active ? active.members.filter((x) => x !== slug).sort() : [];
  const messages = active
    ? s.entries.filter((e) => e.roomId === active.id && (e.from === slug || e.to.includes(slug))).slice(-6)
    : [];
  const friends = rooms
    .filter((r) => r.kind === 'friend' && available(s, r, slug))
    .flatMap((r) => r.members.filter((x) => x !== slug));
  const allowed = pool.filter(
    (x) => !rooms.some((r) => r.kind === 'direct' && r.muted.includes(slug) && r.members.includes(x)),
  );
  const contacts = allowed.filter((x) =>
    rooms.some((r) => r.kind === 'direct' && r.status === 'open' && r.members.includes(x) && last.has(r.id)),
  );
  // A joint work title can be recalled only by the same two participants.
  // Never project private messages, quotes or notes into another room.
  const shared =
    active?.kind === 'direct' && active.members.length === 2
      ? rooms
          .filter(
            (r) =>
              r.kind === 'project' &&
              r.status === 'done' &&
              !r.muted.length &&
              !r.former.length &&
              same(r.members, active.members),
          )
          .slice(-3)
          .map((r) => ({ title: r.title, at: r.created }))
      : undefined;
  const following = eligible
    .filter((r) => r.kind === 'direct' && r.following?.includes(slug))
    .flatMap((r) => r.members.filter((x) => x !== slug && allowed.includes(x)));
  return {
    slug,
    shared,
    following: active ? undefined : following,
    contacts: active ? undefined : contacts,
    peers: active ? replyTo : allowed,
    replyTo,
    roomId: active?.id,
    topic: active?.title,
    // Only accepted, mutually opted-in collaborators. No journals, plans,
    // focus, URLs, private annotations or other rooms enter this projection.
    evidence:
      active?.kind === 'project' && active.members.every((x) => s.profiles[x]?.exchange)
        ? active.members.flatMap((x) => {
            const g = s.minds[x]?.goal;
            if (g?.phase !== 'done' || g.discovered?.length) return [];
            return g.notes.slice(-2).map((n) => ({ from: x, title: n.observation.title, quote: n.quote }));
          })
        : undefined,
    kind: active?.kind,
    friends: active ? undefined : friends.filter((x) => allowed.includes(x)),
    impressions: replyTo.length === 1 ? s.minds[slug]?.impressions[replyTo[0]] : undefined,
    inbox: messages.map((e) => ({ from: e.from, text: e.text.slice(0, 500) })),
  };
}
