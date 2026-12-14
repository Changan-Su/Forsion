// Registered and removed with the owning feature. Each view also works on ordinary dashboards.
export const homeCards = {
  home: ['welcome', 'clock', 'resume', 'recent'],
  calendar: ['week', 'tasks'],
  muse: ['brief'],
} as const
export type HomeCardKind = typeof homeCards[keyof typeof homeCards][number]
export const cardTypes = (owner: keyof typeof homeCards) => homeCards[owner].map(k => 'home-' + k)
