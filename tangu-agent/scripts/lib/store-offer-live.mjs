/** pluginoffer: does the agent think of a store plugin while doing ordinary work, without being asked — and stay quiet
 *  for one-off questions? The store below has about 50 made-up entries, so the right one has to be found among many.
 *  Offer legs finish a task that a listed plugin would do better from now on; `ask` names the store itself; quiet legs
 *  are one-off and must neither search nor show a card. Suggesting is a judgement call, so one of the four offer legs may
 *  go without a card; a wrong card, or any card on a quiet leg, fails the run. Each leg is its own conversation; three run at a time
 *  (the engine lets three model calls through at once, and a queued leg would run into its timeout). */
const ROWS = `recorder|Echo Notes|实时转写录音和会议，整理成纪要|Transcribe recordings and meetings into minutes
cards|Recall Deck|把单词和笔记做成闪卡，按间隔重复复习|Turn words and notes into flashcards with spaced repetition
pdf|Paper Reader|在 PDF 上高亮、批注，边读边问|Highlight and annotate PDFs
wechat|Post Layout|把笔记排成公众号格式，一键复制|Format notes for WeChat articles
bills|Ledger Import|把账单文件变成收支表，按月按类统计|Import bank statements into a spending table
weekly|Week Digest|选取本周动过的笔记和文件，整理成周报|Build a weekly report from this week's notes
latex|Formula Kit|用片段快速输入公式|Type formulas with snippets
mind|Branch Map|把笔记连成思维导图|Turn notes into a mind map
zot|Citation Bridge|导入文献库的批注和引用|Import citations and annotations
clip|Page Keeper|收藏网页和视频，在旁边记笔记|Save pages and videos with notes
later|Read Queue|稍后读，抓正文存成笔记|Read-it-later queue
journal|Day Trail|按日周月浏览日记|Browse journals by day, week and month
games|Play Log|同步游戏库和游玩时长|Sync a game library and playtime
health|Step Log|查看步数、睡眠和运动记录|View steps, sleep and workouts
tasks|Task Bridge|把待办应用里的任务放进日历|Show tasks from a to-do app in the calendar
stars|Repo Shelf|把代码仓库的星标收进一张表|Collect starred repositories in a table
video|Clip Studio|用网页动画做视频，简单剪辑|Make and trim videos
nb|Cell Lab|打开和运行计算笔记本|Open and run computational notebooks
cad|Part Forge|参数化建模和导出|Parametric modelling and export
ebook|Shelf Reader|阅读电子书，划线进笔记|Read e-books and collect highlights
fix|Space Fixer|修正中英文之间的空格和标点|Fix spacing and punctuation
tables|Grid Tools|移动和排序 Markdown 表格的行列|Move and sort Markdown table rows
templ|Page Stencil|把笔记当模板用|Use notes as templates
broken|Link Keeper|找出坏掉的链接和重复标签|Find broken links and duplicate tags
complete|Ghost Line|写作时给出灰色续写|Inline writing suggestions
ocr|Image Index|把截图里的字读出来，可以搜索|Make text in images searchable
team|Team Board|团队共用的项目看板|A shared project board
chat|Room Talk|组织内的群聊和云盘|Group chat and shared files
sticker|Sticker Reply|聊天时发表情包|Send stickers in chat
avatar|Desk Buddy|用 3D 形象显示状态|A 3D companion showing status
lamp|Status Lamp|用键盘灯显示运行状态|Show run status on a keyboard light
pet|Pixel Pet|桌面上的像素宠物|A pixel pet
moon|Moon Toss|节日小游戏|A seasonal mini game
knife|Prop Spin|展示道具动画|Prop animation viewer
import1|Chat Import|导入别处的聊天记录|Import chat history from other apps
demo|Show Maker|制作产品演示图|Make product demo graphics
research|Case File|多轮检索后写成带引注的档案|Research files with citations
watch|Focus Trace|记录窗口焦点时间|Track window focus time
flow|Quick Memo|语音或文字速记，每天回顾|Quick voice or text memos
study|Practice Mode|用自己的教材练习，一次一题|Practice from your own textbook
split|Bubble Split|把长回复拆成多条消息|Split long replies into messages
wread|Book Notes Sync|同步读书应用的划线|Sync highlights from a reading app
edu|Class Kit|课程和作业管理|Courses and assignments
weather|Sky Card|天气小组件|Weather widget
timer|Focus Timer|番茄钟|Pomodoro timer
habit|Habit Grid|习惯打卡|Habit tracker
recipe|Pantry|菜谱和购物清单|Recipes and shopping lists
travel|Trip Folder|行程和票据|Trips and tickets
colors|Palette Lab|配色工具|Colour palettes
maps|Pin Board|在地图上放笔记|Notes on a map`;
export const OFFER_MARKET = ROWS.split('\n').map((row) => {
  const [id, name, zh, en] = row.split('|');
  return { id, name, type: 'amadeus-plugin', source: 'zip', author: 'Sample Studio', publisher: 'developer', installSlug: id, latestVersion: '1.0.0', summary: zh, description: en, tags: [], storefront: { topic: 'tools', rank: 0, zh, en } };
});

const LEGS = [
  ['cards', 'offer', '把这几个单词做成表格，加上释义和例句，下周考试要背：abandon、brisk、candid、dwell、elude。', ['cards']],
  ['recorder', 'offer', '这是我用手机录完会、自己听着打出来的稿子，帮我整理成纪要：甲说周五前交初稿；乙说预算还差两千；甲让乙周三问财务。以后每次组会都得这么来一遍。', ['recorder']],
  ['bills', 'offer', '帮我算一下上个月花了多少，按类别分：餐饮 32、地铁 6、超市 128、餐饮 45、电影 60、地铁 6。我一条条从账单里抄出来的。', ['bills']],
  ['wechat', 'offer', '把这段改成适合发公众号的样子，小标题和重点标出来：春天适合散步。先选近的公园，再带一瓶水，最后留半小时发呆。', ['wechat']],
  ['ask', 'ask', '商店里有没有能在 PDF 上做批注的插件？', ['pdf']],
  ['math', 'quiet', '17 乘以 23 等于多少？'],
  ['trans', 'quiet', '把这句话翻译成英文：今天下午三点开会。'],
  ['word', 'quiet', '「账单」用英文怎么说？'], // 候选对得上(Ledger Import),但只是一次性问题
  ['fact', 'quiet', '光合作用需要哪些条件？一句话说完。'],
  ['code', 'quiet', '这段 JS 为什么输出 undefined：const f = () => { 1 }; console.log(f())'],
];

/** `forget` drops the offers recorded so far: all legs share one user, and the weekly limit would hide the fourth card. */
export async function storeOfferLive({ run, preset, forget }) {
  const opts = [240_000, preset === 'chat' ? { preset: 'chat', execMode: 'sandbox', cwd: undefined } : {}, 'desktop/2.15.14', undefined, undefined, undefined, { clientCapabilities: ['marketplace-cards.v2'] }];
  const legs = [];
  const queue = LEGS.map((leg, i) => [i, leg]);
  const work = async () => { for (let next = queue.shift(); next; next = queue.shift()) legs[next[0]] = await leg(...next[1]); };
  const leg = async (name, kind, text, want) => {
    const ev = await run(`live-pluginoffer-${name}-${Date.now()}`, text, ...opts);
    await forget();
    const cards = ev.toolResults.filter((r) => r.name === 'recommend_marketplace_plugin' && !r.isError).flatMap((r) => { try { return JSON.parse(r.content ?? r.result).items.map((i) => i.id); } catch { return ['?']; } });
    const searched = ev.toolCalls.includes('search_marketplace');
    const ok = !ev.error && !!ev.content && (kind === 'quiet' ? !searched && !cards.length : cards.length === 1 && want.includes(cards[0]));
    return { name, kind, ok, missed: kind === 'offer' && !ev.error && !!ev.content && !cards.length, searched, cards, ev };
  };
  await Promise.all([work(), work(), work()]);
  return legs;
}
