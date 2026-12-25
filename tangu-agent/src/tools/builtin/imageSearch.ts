/**
 * image_search:按文字在网上找真实图片(brain.search.searchImages,目前只有 DeepSeek 搜索支持)。
 * 缺省把图直接摆进对话:字节随消息保存,不写用户的文件夹,也不怕临时外链过期;每张带来源网页。
 * show:false = 只给模型长期有效的图片地址,留给智能界面这类自己排版的地方。
 * 标题和图注是网页写的,进不可信围栏。
 */
import type { ToolProvider } from '../toolRegistry.js';
import { fenceWebText } from '../webFence.js';
import { DEFAULT_IMAGE_COUNT, MAX_IMAGE_COUNT, fetchImages, imageCount, lastingUrls } from '../../services/imageSearch.js';

const NONE = 'No usable picture was found. Try a shorter or more specific query, or tell the user nothing suitable came up. Do not invent image URLs.';

export const imageSearchProvider: ToolProvider = {
  id: 'builtin:image-search',
  tools: () => [{
    name: 'image_search',
    mode: 'both',
    deferred: true,
    deferHint: 'Find real, existing pictures on the web from a text query and show them in the chat (places, products, animals, artworks, posters, diagrams…). Not for drawing new pictures.',
    isEnabledFor: (profile, ctx) => profile.features.webSearch && ctx.imageSearch === true,
    capabilities: { sideEffect: 'network', parallel: true, defaultTimeoutMs: 90_000 },
    definition: { type: 'function', function: {
      name: 'image_search',
      description:
        'Find real, existing pictures on the web from a text query. Use it when seeing the thing helps the user: what a place, product, animal, plant, artwork or style looks like, or when they ask for photos or reference pictures. ' +
        'To create a new picture use generate_image instead. ' +
        'By default the pictures are shown to the user in the chat right away, each with a link to the page it came from; do not repeat them with markdown images or display_file. ' +
        'Set show to false only when you will place the pictures yourself in an Intelligent UI document: you then get image URLs that keep working. ' +
        'You see titles and page addresses, not the pictures themselves, so do not describe visual details as if you had looked. The pictures belong to their owners: do not tell the user they are free to use.',
      parameters: { type: 'object', properties: {
        query: { type: 'string', description: 'What should be in the picture, in a few concrete words. Use the language most pages about it are written in.' },
        count: { type: 'integer', minimum: 1, maximum: MAX_IMAGE_COUNT, description: `How many pictures, default ${DEFAULT_IMAGE_COUNT}.` },
        show: { type: 'boolean', description: 'Default true. false returns image URLs without showing anything in the chat.' },
      }, required: ['query'] },
    } },
    execute: async (args, ctx) => {
      const query = String(args.query ?? '').trim();
      if (!query) return 'Error: query is required';
      const count = imageCount(args.count);
      const context = { userId: ctx.userId, modelId: ctx.modelId, appId: ctx.appId, client: ctx.client, signal: ctx.signal };
      const list = (rows: { title: string; pageUrl: string; site?: string; alt?: string; url?: string }[]) => fenceWebText(rows.map((r, i) =>
        [`${i + 1}. ${r.title}`, ...(r.alt && r.alt !== r.title ? [`   alt: ${r.alt}`] : []), ...(r.url ? [`   image: ${r.url}`] : []), `   page: ${r.pageUrl}${r.site ? ` (${r.site})` : ''}`].join('\n')).join('\n'),
      { source: 'image search results (titles and captions written by the pages)' });
      try {
        // 没有展示通道(TUI 等)就只能给地址
        if (args.show === false || !ctx.displayFile) {
          const found = await lastingUrls(query, count, context);
          return found.length ? `Found ${found.length} picture(s). Nothing was shown to the user. Copy each image URL exactly and credit its page.\n${list(found)}` : NONE;
        }
        const found = await fetchImages(query, count, context);
        if (!found.length) return NONE;
        for (const f of found) {
          ctx.displayFile({ name: f.name, mime: f.mime, dataUrl: `data:${f.mime};base64,${f.base64}`, source: 'image_search', pageUrl: f.pageUrl, ...(f.site ? { site: f.site } : {}) });
        }
        return `${found.length} picture(s) are now shown to the user, each with a link to its page. Do not show them again.\n${list(found)}`;
      } catch (e) {
        if (ctx.signal?.aborted) throw e;
        // 报错多半是服务商的原话:截短,免得把一整页塞给模型
        throw new Error(`${(e instanceof Error ? e.message : String(e)).slice(0, 300)}\nImage search is unavailable right now. Do not retry it immediately; tell the user, or link to pages found with web_search.`);
      }
    },
  }],
};
