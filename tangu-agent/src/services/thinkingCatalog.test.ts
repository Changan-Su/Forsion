import { describe, expect, it } from 'vitest';
import { applyThinking, resolveModelCapability, supportedThinkingLevels } from '../llm/modelCapabilities.js';
import { thinkingCatalog } from './modelCatalog.js';

describe('thinking controls in the model catalog', () => {
  it.each([
    ['gpt-5.5', 'api.openai.com', ['off', 'low', 'medium', 'high', 'xhigh']],
    ['gpt-6.3-astra', 'api.openai.com', ['low', 'medium', 'high', 'xhigh', 'max']],
    ['gpt-6-luna', 'api.openai.com', ['off', 'low', 'medium', 'high', 'xhigh', 'max']],
    ['glm-5.2', 'open.bigmodel.cn', ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']],
    ['glm-4-flash', 'open.bigmodel.cn', ['off', 'medium']],
  ] as const)('%s retains the original contract and only groups equal payloads', (modelId, host, expected) => {
    const cap = resolveModelCapability({ modelId, baseUrl: 'https://' + host });
    const { thinkingLevels, thinkingAliases, thinkingControl } = thinkingCatalog(cap);
    expect(thinkingLevels).toEqual(supportedThinkingLevels(cap));
    expect(thinkingLevels!.filter(l => !thinkingAliases?.[l])).toEqual(expected);
    if (modelId === 'glm-4-flash') expect(thinkingControl).toBe('toggle');
    for (const l of thinkingLevels!) {
      const a = {}, b = {};
      applyThinking(a, l, cap);
      applyThinking(b, thinkingAliases?.[l] ?? l, cap);
      expect(a).toEqual(b);
    }
  });
  it('preserves prompt, plugin and budget differences and hides fixed controls', () => {
    for (const cap of [resolveModelCapability({ modelId: 'unknown' }),
      resolveModelCapability({ thinkingLevels: ['minimal', 'low'] }),
      resolveModelCapability({ modelId: 'gemini-2.5-flash', baseUrl: 'https://generativelanguage.googleapis.com' })]) {
      expect(thinkingCatalog(cap)).toEqual({ thinkingLevels: supportedThinkingLevels(cap) });
    }
    expect(thinkingCatalog(resolveModelCapability({ modelId: 'glm-4.7', baseUrl: 'https://open.bigmodel.cn' })).thinkingControl).toBe('fixed');
  });
});
