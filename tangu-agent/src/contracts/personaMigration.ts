export const protectedPersonas = ['xyra', 'aria', 'recita', 'muse'] as const
export const protectedPersona = (slug: string) => protectedPersonas.some(id => id === slug)
export interface PersonalChoice { inPlace?: boolean; slug: string; id: string; memory: boolean; skills: boolean }
export type IdentityField = 'name' | 'avatar' | 'description' | 'systemPrompt' | 'soul'
export interface PersonaPlan {
  /** Local preview only. Omitted by older engines and interrupted migrations. */
  portraits?: Record<string, { current?: string; builtin?: string; noPortrait?: boolean; currentName: string; currentNameEn: string }>
  supportsInPlace?: boolean
  resume?: boolean
  token: string
  coding: boolean
  taken: string[]
  stock?: {slug: string; name: string; nameEn: string}[]
  items: Array<PersonalChoice & { blocked?: boolean; unverified?: boolean; changed?: IdentityField[]; linked?: boolean; cloud?: 'history' | 'preference'; standIns?: number; name: string; original: string; nameEn: string; originalEn: string }>
}
export function validPersonalId(id: string, plan: PersonaPlan, choices: PersonalChoice[]) {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) && !id.includes('-standin-') && !/^historian-/.test(id) && !(id in Object.prototype) && !plan.taken.includes(id)
    && choices.filter(c => c.id === id).length === 1
}

export function validInPlace(c: PersonalChoice) {
  return c.inPlace === true && c.id === c.slug && c.memory === true && c.skills === true
}
