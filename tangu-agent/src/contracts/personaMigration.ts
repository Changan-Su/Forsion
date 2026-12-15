export const protectedPersonas = ['xyra', 'aria', 'recita', 'muse'] as const
export const protectedPersona = (slug: string) => protectedPersonas.some(id => id === slug)
export interface PersonalChoice { slug: string; id: string; memory: boolean; skills: boolean }
export interface PersonaPlan {
  resume?: boolean
  token: string
  coding: boolean
  taken: string[]
  stock?: {slug: string; name: string; nameEn: string}[]
  items: Array<PersonalChoice & { blocked?: boolean; cloud?: 'history' | 'preference'; standIns?: number; name: string; original: string; nameEn: string; originalEn: string }>
}
export function validPersonalId(id: string, plan: PersonaPlan, choices: PersonalChoice[]) {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) && !id.includes('-standin-') && !/^historian-/.test(id) && !(id in Object.prototype) && !plan.taken.includes(id)
    && choices.filter(c => c.id === id).length === 1
}
