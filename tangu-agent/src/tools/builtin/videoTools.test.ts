import { afterEach, expect, it, vi } from 'vitest';
import { createHttpBrain } from '../../adapters/standalone/httpBrain.js';
import { videosBrain } from '../../services/videoTickets.js';
import type { ToolContext } from '../toolTypes.js';
import { videoProvider } from './videoTools.js';

vi.mock('./videoCards.js', () => ({ cardsAvailable: () => true }));
vi.mock('../../services/videoTickets.js', async (original) => ({
  ...await original<typeof import('../../services/videoTickets.js')>(),
  videosBrain: vi.fn(), listTickets: async () => [],
}));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('caches a legacy server’s 404 as an empty catalog, but retries a failed read', async () => {
  const request = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', request);
  const videos = createHttpBrain({ cloudUrl: 'https://example.invalid', token: 't' }).videos!;
  await expect(videos.models()).rejects.toThrow('offline');
  const empty = { models: [], defaultModelId: null };
  await expect(videos.models()).resolves.toEqual(empty);
  await expect(videos.models()).resolves.toEqual(empty);
  expect(request).toHaveBeenCalledTimes(2);
});

it('warns against drawing a first frame when there is no video model to pick', async () => {
  const models = vi.fn().mockResolvedValue({ models: [], defaultModelId: null });
  vi.mocked(videosBrain).mockReturnValue({ models } as unknown as ReturnType<typeof videosBrain>);
  const tool = videoProvider.tools()[0];
  expect(tool.definition.function.description).toContain('If no video model is available, do not draw a first frame.');
  const error = await tool.execute({ prompt: 'the sea' }, { sessionId: 'chat', userId: 'local' } as ToolContext);
  expect(error).toContain('No video model is available');
  expect(error).not.toContain('Draw the opening picture');
  expect(models).toHaveBeenCalledOnce();
});
