// Guard: which providers offer subscription (OAuth) login.
//
// The engine's OAuth table and the desktop onboarding's subscription list must agree, Anthropic has no entry in
// either, and OpenCode Go (an API-key provider) is not a subscription provider.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OAUTH_PROVIDERS } from '../src/llm/providerOAuth.js';

const ONBOARDING = join(__dirname, '../../desktop/frontend/src/components/OnboardingWizard.tsx');

/** Keys of `export const SUB_PROVIDER_LABELS ... = { a: '...', 'b-c': '...' }` in the onboarding wizard. */
function subProviderKeys(): string[] {
  const src = readFileSync(ONBOARDING, 'utf8');
  const body = /export const SUB_PROVIDER_LABELS\b[^=]*=\s*\{([^}]*)\}/.exec(src)?.[1];
  if (body === undefined) return [];
  return [...body.matchAll(/(?:^|,)\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$-]*))\s*:/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

describe('subscription (OAuth) providers', () => {
  const oauth = Object.keys(OAUTH_PROVIDERS);
  const labels = subProviderKeys();

  it('reads both tables', () => {
    expect(oauth.length).toBeGreaterThan(0);
    expect(labels.length, 'SUB_PROVIDER_LABELS was not found in OnboardingWizard.tsx; update this guard if it moved').toBeGreaterThan(0);
  });

  it('has no Anthropic entry', () => {
    const anthropic = Object.entries(OAUTH_PROVIDERS).filter(([key, p]) => /anthropic|claude/i.test(`${key} ${p.id}`)).map(([key]) => key);
    expect(anthropic, 'Subscription (OAuth) login has no Anthropic entry; do not add one to OAUTH_PROVIDERS.').toEqual([]);
    expect(labels.filter((k) => /anthropic|claude/i.test(k)), 'Subscription (OAuth) login has no Anthropic entry; do not add one to SUB_PROVIDER_LABELS.').toEqual([]);
  });

  it('every onboarding subscription provider exists in the engine OAuth table', () => {
    expect(labels.filter((k) => !oauth.includes(k)), 'SUB_PROVIDER_LABELS (desktop onboarding) may only list providers that exist in OAUTH_PROVIDERS (tangu-agent/src/llm/providerOAuth.ts).').toEqual([]);
  });

  it('OpenCode Go is an API-key provider, not a subscription provider', () => {
    const rule = 'OpenCode Go is an API-key provider; it does not belong in the subscription (OAuth) tables.';
    expect(oauth.filter((k) => /opencode/i.test(k)), rule).toEqual([]);
    expect(labels.filter((k) => /opencode/i.test(k)), rule).toEqual([]);
  });
});
