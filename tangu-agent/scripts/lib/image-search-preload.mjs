/**
 * live 台架的假 DeepSeek 搜图(imagesearch 场景):以 `node --import` 载进台架起的引擎。
 * 只截 api.deepseek.com/v1/tools/search 这一个地址,回固定的几张维基共享资源图(用 thumb.wikimedia.org;upload.wikimedia.org 对并发取图回 429);模型请求和取图照常走真网络。
 * 临时外链故意给一条取不到的,逼取图退到原站地址(真服务的外链 7 天后也是这样)。
 */
const THUMB = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/';
const PICTURES = [
  ['Curious red panda in Langtang National Park', '1/12', 'Curious_Red_Panda_in_Langtang_National_Park.jpg'],
  ['Red panda siblings in Langtang National Park', 'c/ca', 'Curious_Red_Panda_Siblings_in_Langtang_National_Park.jpg'],
  ['Red panda on a branch', '5/53', 'Chinese_Red_Panda_523440542.jpg'],
  ['Three red pandas play-fighting', 'b/ba', '3_red_pandas_play-fighting.jpg'],
  ['Red panda', 'a/ad', 'Red_Panda7.jpg'],
];
const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(typeof input === 'string' ? input : input?.url ?? input);
  if (url !== 'https://api.deepseek.com/v1/tools/search') return real(input, init);
  const { type = 'text', query, count = 10 } = JSON.parse(String(init?.body));
  console.log(`[fake-deepseek-search] ${type} ${query}`);
  const results = PICTURES.slice(0, count).map(([title, dir, file]) => ({
    title, url: `https://commons.wikimedia.org/wiki/File:${file}`, snippet: title, summary: title, site_name: 'Wikimedia Commons', date: null,
    ...(type === 'text_to_image' ? { image: { url: 'https://api.deepseek.com/v1/tools/search/expired-image', thumbnail_url: null, originurl: `${THUMB}${dir}/${file}/960px-${file}`, image_alt: title }, content: [] } : { content: '' }),
  }));
  return new Response(JSON.stringify({ type, results }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
