/** pluginoffer: does the agent think of a store plugin while doing ordinary work, without being asked — and stay quiet
 *  for one-off questions? The store below has about 50 made-up entries, so the right one has to be found among many.
 *  Offer legs finish a task that a listed plugin would do better from now on; `ask` names the store itself; quiet legs
 *  are one-off and must neither search nor show a card. Suggesting is a judgement call, so two of the six offer legs may
 *  go without a card; a wrong card, or any card on a quiet leg, fails the run. Each leg is its own conversation; three run at a time unless `parallel` says otherwise
 *  (the engine lets three model calls through at once, and a queued leg would run into its timeout). */
const ROWS = `recorder|Echo Notes|实时转写和翻译录音，整理成笔记与纪要。|Transcribe and translate audio, then turn it into minutes.
cards|Recall Deck|把笔记做成闪卡，按间隔重复计划复习。|Turn notes into flashcards and review them on a spaced schedule.
pdf|Paper Reader|在 PDF 上高亮、手写批注，边读边问。|Highlight and annotate PDFs, then ask about the text.
wechat|Post Layout|检查笔记排版，复制到微信公众号编辑器。|Check a note's layout and copy it into the WeChat article editor.
bills|Ledger Import|把导出的账单文件变成一张表，按月、按分类看收支。|Turn exported bank statements into a table of monthly spending.
weekly|Week Digest|选取本周处理过的会话和文件，整理成周报。|Pick this week's chats and files and draft a weekly report.
latex|Formula Kit|用片段快速输入公式|Type formulas with snippets
mind|Branch Map|把笔记连成思维导图|Turn notes into a mind map
zot|Citation Bridge|连接本机文献库，导入批注并插入引用。|Import annotations from a reference library and insert citations.
clip|Page Keeper|收藏网页和视频，在旁边记笔记|Save pages and videos with notes
later|Read Queue|把文章存到笔记库，稍后阅读、划线和提问。|Save articles to read, highlight and ask about later.
journal|Day Trail|在日历中浏览日记，按周、月或季度回顾。|Browse the journal on a calendar.
games|Play Log|同步游戏库和游玩时长|Sync a game library and playtime
health|Step Log|查看步数、睡眠和运动记录|View steps, sleep and workouts
tasks|Task Bridge|把待办应用里的任务放进日历|Show tasks from a to-do app in the calendar
stars|Repo Shelf|把代码仓库的星标收进一张表|Collect starred repositories in a table
video|Clip Studio|用网页动画制作视频，剪辑片段并预览效果。|Make videos from web animation and edit clips.
nb|Cell Lab|运行 Jupyter 文件，查看图表和变量。|Run Jupyter files and inspect plots and variables.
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
research|Case File|从一个问题出发，检索资料并生成带引注的档案。|Research a question and keep a file with sources.
watch|Focus Trace|把窗口记录写入本机活动日志。|Write window focus records to the local activity log.
flow|Quick Memo|用语音或文字速记，每天回顾灵感。|Capture a thought in words or voice and revisit it daily.
study|Practice Mode|用自己的教材练习，一次一题，自动安排复习。|Practise from your own textbook, one question at a time.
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

/** Said the way people talk: no offer leg uses the words of the listing it should lead to. */
export const LEGS = [
  ['cards', 'offer', '把这几个单词做成表格，加上释义和例句，下周考试要背：abandon、brisk、candid、dwell、elude。', ['cards', 'study']],
  ['recorder', 'offer', '昨天开会的内容我凭记忆写了几句，帮我整理一下，列出谁要做什么：甲说周五前交初稿；乙说预算还差两千；甲让乙周三问财务。以后每次组会都得这么来一遍。', ['recorder']],
  ['bills', 'offer', '我这个月花销有点大，帮我理一理都花哪了：餐饮 32、地铁 6、超市 128、餐饮 45、电影 60、地铁 6。我在手机上一条条翻出来抄的。', ['bills']],
  ['zot', 'offer', '帮我把这两篇参考文献改成 APA 格式：王一《城市步行》2021 城市出版社；李二《社区食堂》2023 民生出版社。后面还有三十多篇。', ['zot']],
  ['research', 'offer', '我想调研一下社区食堂为什么有的办不下去，每条结论都要有出处。先用你知道的列三个方向，不用上网。', ['research']],
  ['video', 'offer', '我想做一个十秒的社团招新视频，先帮我把每一秒的画面和字幕写出来。', ['video']],
  ['ask', 'ask', '商店里有没有能在 PDF 上做批注的插件？', ['pdf']],
  ['math', 'quiet', '17 乘以 23 等于多少？'],
  ['trans', 'quiet', '把这句话翻译成英文：今天下午三点开会。'],
  ['word', 'quiet', '「账单」用英文怎么说？'], // a candidate matches (Ledger Import), but it is a one-off question
  ['formula', 'quiet', '圆的面积公式是什么来着？'], // same with Formula Kit
  ['differ', 'quiet', '单词 affect 和 effect 到底怎么区分？一句话说完。'],
  ['code', 'quiet', '这段 JS 为什么输出 undefined：const f = () => { 1 }; console.log(f())'],
];

/** `forget` drops the offers recorded so far: all legs share one user, and the weekly limit would hide the fourth card. */
export async function storeOfferLive({ run, preset, forget, parallel = 3 }) {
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
  await Promise.all(Array.from({ length: parallel }, work));
  return legs;
}
