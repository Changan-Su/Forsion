/** Search hits identify a repository and a skill. Only a resolved store card has an install ID. */
export interface SkillsShHit { repo: string; skill: string; installs: number }

export function skillsShRef(input: unknown): { repo: string; skill: string } | null {
  if (typeof input !== 'string') return null;
  const match = /^skills\.sh\/([a-z0-9][a-z0-9-]{0,38}\/[\w.-]{1,100})\/([a-z0-9][a-z0-9-]{0,63})$/i.exec(input);
  if (!match || ['.', '..'].includes(match[1].split('/')[1])) return null;
  return { repo: match[1].toLowerCase(), skill: match[2].toLowerCase() };
}
export function skillsShHits(input: unknown): SkillsShHit[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 100).flatMap(row => {
    const ref = skillsShRef('skills.sh/' + row?.repo + '/' + row?.skill);
    return ref && Number.isSafeInteger(row.installs) && row.installs >= 0 ? [{ ...ref, installs: row.installs }] : [];
  });
}
