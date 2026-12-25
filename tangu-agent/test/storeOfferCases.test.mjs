/** The live scenario's cases without a model: every offer leg must at least have the right plugin among its candidates,
 *  or a missing card would say nothing about the model. */
import { expect, it, vi } from 'vitest';
import { LEGS, OFFER_MARKET } from '../scripts/lib/store-offer-live.mjs';
vi.mock('../src/seams/runtime.js', () => ({ deps: () => ({ brain: { marketplace: { list: async () => OFFER_MARKET } } }) }));
vi.mock('../src/services/storeOffers.js', () => ({ offersPaused: async () => null, offeredBefore: async () => false }));
vi.mock('../src/plugins/installedStoreEntries.js', () => ({ installedStoreSlugs: () => new Set() }));
vi.mock('../src/services/storeSettings.js', () => ({ storeSuggestionsOn: () => true }));
const { storeOfferHint } = await import('../src/services/storeMatch.js');

const candidates = async (message) => [...(await storeOfferHint({ userId: 'u', sessionId: 's', message, client: 'desktop/2.15.14' })).matchAll(/^- (\S+) \|/gm)].map((m) => m[1]);
it.each(LEGS.filter(([, kind]) => kind === 'offer'))('%s: the right plugin is a candidate', async (_name, _kind, text, want) => {
  expect((await candidates(text)).some((id) => want.includes(id))).toBe(true);
});
it.each(LEGS.filter(([, kind]) => kind === 'quiet').map(([name, , text]) => [name, text]))('%s: a one-off question brings at most one candidate', async (_name, text) => {
  expect((await candidates(text)).length).toBeLessThanOrEqual(1);
});
