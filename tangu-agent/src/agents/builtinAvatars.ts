import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { BUILTIN_AVATARS as AVATARS } from '../contracts/builtinAvatarData.js';

// Only byte-for-byte matches for the shipped JPEGs are eligible for a display upgrade.
const LEGACY_JPEG_HASHES: Readonly<Record<string, string>> = {
  xyra: '39d70c4badf117527a43a9395aa28dd1af9a096e40aad9a37562c66b6d233985',
  aria: '05f056b57202505129c4a1f93ec0f40b4fbfa2a9feb8df97c7fb3f63e72f48b8',
  recita: 'ecc5cf8e4aded662c84f4dc32783f441b7f9bfe77b469b8997384b9d7e7b61b3',
};

export const BUILTIN_AVATAR_FILENAME = 'builtin-avatar.webp';

export function hasBuiltinAgentAvatar(slug: string): boolean {
  return Object.hasOwn(AVATARS, slug);
}

export function builtinAgentAvatar(slug: string): { data: Buffer; mimeType: string } | null {
  if (!hasBuiltinAgentAvatar(slug)) return null;
  return { data: Buffer.from(AVATARS[slug], 'base64'), mimeType: 'image/webp' };
}

export function isLegacyBuiltinAvatar(slug: string, bytes: Buffer): boolean {
  const hash = LEGACY_JPEG_HASHES[slug];
  return typeof hash === 'string' && createHash('sha256').update(bytes).digest('hex') === hash;
}

// Some cloud presets shipped only an avatar.jpg reference. Recover the exact
// original even offline, including when a copy needs its own file.
export async function legacyAgentAvatar(slug: string) {
  if (!Object.hasOwn(LEGACY_JPEG_HASHES, slug)) return null;
  const data = await readFile(new URL(`./legacyPortraits/${slug}.jpg`, import.meta.url));
  if (!isLegacyBuiltinAvatar(slug, data)) throw new Error('Invalid legacy portrait');
  return { data, mimeType: 'image/jpeg' };
}

/** Health check only: is this any shipped portrait, current or legacy? */
export function stockAvatarKind(bytes: Buffer): 'current' | 'legacy' | null {
  if (Object.values(AVATARS).some((b64) => Buffer.from(b64, 'base64').equals(bytes))) return 'current';
  const hash = createHash('sha256').update(bytes).digest('hex');
  return Object.values(LEGACY_JPEG_HASHES).includes(hash) ? 'legacy' : null;
}

// An explicit upload of the original stock image is also an avatar choice.
// Both extensions mean JPEG, but only the old seed wrote avatar.jpg.
export function uploadedAvatarName(slug: string, extension: string, bytes: Buffer): string {
  return extension === 'jpg' && isLegacyBuiltinAvatar(slug, bytes) ? 'avatar.jpeg' : `avatar.${extension}`;
}
