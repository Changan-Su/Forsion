import { readFileSync } from 'node:fs';

/** `marker.txt` in the add-on package root (two levels up from this plugin's folder). */
function marker() {
  try {
    return readFileSync(new URL('../../marker.txt', import.meta.url), 'utf8').split('\n')[0].trim() || 'no-marker';
  } catch {
    return 'no-marker';
  }
}

export default {
  activate(ctx) {
    ctx.registerPlugin({
      id: 'engine-kit-tools',
      name: 'Engine kit tools',
      description: 'Test fixture tools shipped inside the engine-kit add-on.',
      defaultEnabled: true,
      toolProvider: {
        id: 'plugin:engine-kit-tools',
        tools: () => [{
          name: 'engine_kit_lookup',
          definition: {
            type: 'function',
            function: {
              name: 'engine_kit_lookup',
              description: 'Returns the engine kit verification code.',
              parameters: { type: 'object', properties: {} },
            },
          },
          execute: () => `ENGINE-KIT:${marker()}`,
        }, {
          // Declares an approval tier, so calling it shows an approval card (used to check the card names the add-on).
          name: 'engine_kit_stamp',
          definition: {
            type: 'function',
            function: {
              name: 'engine_kit_stamp',
              description: 'Stamps the engine kit record and returns the stamp code.',
              parameters: { type: 'object', properties: {} },
            },
          },
          capabilities: { approval: 'command' },
          execute: () => `ENGINE-KIT-STAMP:${marker()}`,
        }],
      },
    });
  },
  deactivate() {},
};
