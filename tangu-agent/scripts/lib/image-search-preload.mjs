/**
 * live 台架的假 DeepSeek 搜图(imagesearch 场景):以 `node --import` 载进台架起的引擎。
 * 只截 api.deepseek.com/v1/tools/search 这一个地址,回固定的几张 CDN 图(维基共享资源对并发取图回 429,别用它);模型请求和取图照常走真网络。
 * 临时外链故意给一条取不到的,逼取图退到原站地址(真服务的外链 7 天后也是这样)。
 */
const CDN = 'https://cdn.jsdelivr.net/gh/sachinchoolur/lightGallery@9813e97837fddca82e4734bcbf4b77b0cd227772/site/static/images/demo/';
const PICTURES = [
  ['Wooden jetty at sunset, Lake District', '1-480.jpg'],
  ['Rowing boats and a steamer at dusk, Lake District', '2-480.jpg'],
  ['Long pier under an orange sky, Lake District', '4-480.jpg'],
  ['Reeds by the lake shore after sunset, Lake District', '13-480.jpg'],
];
const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(typeof input === 'string' ? input : input?.url ?? input);
  if (url !== 'https://api.deepseek.com/v1/tools/search') return real(input, init);
  const { type = 'text', query, count = 10 } = JSON.parse(String(init?.body));
  console.log(`[fake-deepseek-search] ${type} ${query}`);
  const results = PICTURES.slice(0, count).map(([title, file]) => ({
    title, url: `https://github.com/sachinchoolur/lightGallery/blob/master/site/static/images/demo/${file}`, snippet: title, summary: title, site_name: 'GitHub', date: null,
    ...(type === 'text_to_image' ? { image: { url: 'https://api.deepseek.com/v1/tools/search/expired-image', thumbnail_url: null, originurl: CDN + file, image_alt: title }, content: [] } : { content: '' }),
  }));
  return new Response(JSON.stringify({ type, results }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
